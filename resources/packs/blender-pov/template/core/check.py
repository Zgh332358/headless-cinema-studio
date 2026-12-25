"""Fast zero-GPU validator for a single publish/<AREA>.blend file.
Links the file identically to core/assemble.py and evaluates it with a dummy RenderEngine (`ASM_PROBE`)
to obtain the exact geometry, instances, bounds, and timing that Cycles will receive.

Usage:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python core\\check.py -- ENV
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python core\\check.py -- ENV work\\ENV\\test.blend --frames 1,180,360

Exit code: 0 if OK/WARN, 1 if any FAIL. Report is also saved to board/check/<AREA>.txt.
"""
from __future__ import annotations

import collections
import json
import math
import os
import struct
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector

if sys.platform == "win32":
    import ctypes
    ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x4000)

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import layout as L  # noqa: E402

_CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8")) if (ROOT / "config.json").is_file() else {}
INF = 900.0
WHERE: dict[str, tuple[float, ...]] = {
    k: tuple(float(v) for v in vals)
    for k, vals in _CFG.get("area_bounds", {}).items()
}
BUDGET: dict[str, dict[str, float]] = _CFG.get("area_budgets", {})


def _img_size(path: str):
    try:
        with open(path, "rb") as f:
            b = f.read(65536)
        if b[:8] == b"\x89PNG\r\n\x1a\n":
            w, h, d, c = struct.unpack(">IIBB", b[16:26])
            return w, h, 1 if c == 0 else 4, 2 if d == 16 else 1
        if b[:2] == b"\xff\xd8":
            with open(path, "rb") as f:
                b = f.read()
            i = 2
            while i < len(b) - 9:
                if b[i] != 0xFF:
                    i += 1
                    continue
                m = b[i + 1]
                if m == 0xFF:
                    i += 1
                    continue
                if 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC):
                    h, w, n = struct.unpack(">HHB", b[i + 5 : i + 10])
                    return w, h, 1 if n == 1 else 4, 1
                i += 2 if 0xD0 <= m <= 0xD9 else 2 + struct.unpack(">H", b[i + 2 : i + 4])[0]
        if b[:4] == b"\x76\x2f\x31\x01":
            idx = b.index(b"dataWindow\0box2i\0") + 21
            x0, y0, x1, y1 = struct.unpack("<4i", b[idx : idx + 16])
            return x1 - x0 + 1, y1 - y0 + 1, 4, 2
    except Exception:
        pass
    return None


class Report:
    def __init__(self):
        self.f: list[str] = []
        self.w: list[str] = []
        self.i: list[str] = []

    def fail(self, msg: str):
        self.f.append(msg)

    def warn(self, msg: str):
        self.w.append(msg)

    def info(self, msg: str):
        self.i.append(msg)


def _short(names, n: int = 5) -> str:
    items = list(names)
    return ", ".join(items[:n]) + (f" ... ({len(items)} total)" if len(items) > n else "")


def _sane_blend(path: str) -> str | None:
    if not os.path.exists(path):
        return "file does not exist"
    if os.path.getsize(path) < 200:
        return "file is empty or truncated"
    with open(path, "rb") as f:
        h = f.read(12)
    if h[:7] != b"BLENDER" and h[:4] != b"\x28\xb5\x2f\xfd" and h[:2] != b"\x1f\x8b":
        return "not a valid .blend file"
    return None


def _reachable_trees(id_):
    out, todo = [], [t for t in (getattr(id_, "node_tree", None),) if t]
    while todo:
        t = todo.pop()
        if t in out:
            continue
        out.append(t)
        todo += [n.node_tree for n in t.nodes if getattr(n, "node_tree", None)]
    return out


def _budget_for(area: str) -> tuple[float, float, float, float]:
    b = BUDGET.get(area, {})
    return (
        float(b.get("max_unique_tri_m", 4.0)),
        float(b.get("max_instances_k", 200.0)),
        float(b.get("max_texture_mb", 900.0)),
        float(b.get("max_file_mb", 400.0)),
    )


def _static_checks(area: str, r: Report) -> None:
    lib = lambda x: getattr(x, "library", None) is not None
    obs = [o for o in bpy.data.objects if lib(o)]
    cams = [o.name for o in obs if o.type == "CAMERA"]
    lights = [o for o in obs if o.type == "LIGHT"]

    if cams:
        r.warn(f"stray camera(s) in collection: {_short(cams)}. Remove; only assemble.py owns EYE.")
    if lights and area != "LIGHT":
        suns = [o.name for o in lights if o.data.type == "SUN"]
        if suns:
            r.fail(f"SUN light outside LIGHT: {_short(suns)}")
        r.warn("lights present: " + _short(f"{o.name} ({o.data.type} {o.data.energy:.0f}W)" for o in lights))

    bad_prefix = collections.Counter()
    for kind in ("objects", "meshes", "materials", "images", "node_groups", "curves"):
        for x in getattr(bpy.data, kind, ()):
            if lib(x) and not x.name.startswith(area) and not (kind == "images" and x.source in ("VIEWER", "GENERATED")):
                bad_prefix[kind] += 1
    if bad_prefix:
        r.info("datablocks missing " + area + "_ prefix: " + ", ".join(f"{v} {k}" for k, v in bad_prefix.items()))

    if len(bpy.data.libraries) > 1:
        r.warn(f"nested linked libraries detected: {_short(x.filepath for x in bpy.data.libraries[1:])}. Make local before publish.")

    # Textures check
    _, _, max_tex_mb, _ = _budget_for(area)
    mem_mb = 0.0
    largest: list[tuple[float, str]] = []
    missing: list[str] = []
    n_img = 0
    root_norm = os.path.normcase(os.path.normpath(str(ROOT)))
    for im in bpy.data.images:
        if not lib(im) or im.source in ("VIEWER", "GENERATED") or im.users == 0:
            continue
        n_img += 1
        abs_p = os.path.normpath(bpy.path.abspath(im.filepath, library=im.library))
        if im.packed_file:
            r.warn(f"packed image inside .blend: {im.name}. Keep textures external under assets/ with relative paths.")
            sz = tuple(im.size) + (4, 1)
        else:
            if im.source == "TILED":
                abs_p = abs_p.replace("<UDIM>", "1001")
            if not os.path.isfile(abs_p):
                missing.append(f"{im.name} -> {im.filepath}")
                continue
            if not os.path.normcase(abs_p).startswith(root_norm):
                r.fail(f"image outside project root: {im.name} -> {abs_p}")
            elif not im.filepath.startswith("//"):
                r.warn(f"absolute image path: {im.name}. Save with relative_remap=True.")
            sz = _img_size(abs_p) or (tuple(im.size) + (4, 1))
        mb = sz[0] * sz[1] * sz[2] * sz[3] / 2**20
        mem_mb += mb
        largest.append((mb, f"{im.name} {sz[0]}x{sz[1]}"))
    if missing:
        r.fail(f"MISSING TEXTURES (pink render): {_short(missing, 8)}")
    largest.sort(reverse=True)
    (r.warn if mem_mb > max_tex_mb else r.info)(
        f"textures: {n_img} images, ~{mem_mb:.0f} MB uncompressed (target {max_tex_mb:.0f} MB). Largest: "
        + _short((f"{name} {mb:.0f}MB" for mb, name in largest), 4)
    )

    # Shaders check
    osl, noimg, bad_srgb, slow, vol = [], [], set(), [], []
    for m in bpy.data.materials:
        if not lib(m) or not m.users:
            continue
        for t in _reachable_trees(m):
            for nd in t.nodes:
                k = nd.bl_idname
                if k == "ShaderNodeScript":
                    osl.append(m.name)
                if k in ("ShaderNodeAmbientOcclusion", "ShaderNodeBevel"):
                    slow.append(f"{m.name} ({nd.bl_label})")
                if k in ("ShaderNodeVolumePrincipled", "ShaderNodeVolumeScatter", "ShaderNodeVolumeAbsorption") and any(o.is_linked for o in nd.outputs):
                    vol.append(m.name)
                if k == "ShaderNodeTexImage":
                    if nd.image is None:
                        noimg.append(m.name)
                    elif nd.image.colorspace_settings.name.lower().startswith("srgb"):
                        for o in nd.outputs:
                            for lk in o.links:
                                to_id = lk.to_node.bl_idname
                                if to_id in ("ShaderNodeNormalMap", "ShaderNodeBump", "ShaderNodeDisplacement") or (
                                    to_id == "ShaderNodeBsdfPrincipled" and lk.to_socket.name in ("Roughness", "Metallic", "Normal")
                                ):
                                    bad_srgb.add(nd.image.name)
    if osl:
        r.fail(f"OSL script nodes incompatible with OptiX GPU: {_short(set(osl))}")
    if noimg:
        r.fail(f"image texture node missing image: {_short(set(noimg))}")
    if bad_srgb:
        r.warn(f"data texture read as sRGB (set Non-Color): {_short(sorted(bad_srgb))}")
    if slow:
        r.warn(f"expensive AO/Bevel shader nodes: {_short(set(slow))}")
    if vol:
        r.warn(f"volume shaders present (noisy/slow): {_short(set(vol))}")

    # Live sims & scripted drivers check
    bad_drv, broken_drv = [], []
    for kind in ("objects", "meshes", "materials", "node_groups", "shape_keys", "lights", "curves", "armatures", "worlds", "collections"):
        for x in getattr(bpy.data, kind, ()):
            if not lib(x):
                continue
            holders = [x]
            if getattr(x, "node_tree", None) and not isinstance(x, bpy.types.NodeTree):
                holders.append(x.node_tree)
            for h in holders:
                ad = getattr(h, "animation_data", None)
                if not ad:
                    continue
                for d in ad.drivers:
                    tag = f"{x.name}:{d.data_path}"
                    if d.driver.type == "SCRIPTED" and not d.driver.is_simple_expression:
                        bad_drv.append(tag)
                    if not d.driver.is_valid:
                        broken_drv.append(tag)
    if bad_drv:
        r.fail(f"Python-scripted drivers (files open with -Y): {_short(bad_drv)}. Bake to keyframes.")
    if broken_drv:
        r.fail(f"invalid/broken drivers: {_short(broken_drv)}")

    sims = [
        f"{o.name} ({m.type})"
        for o in obs
        for m in o.modifiers
        if m.type in ("CLOTH", "SOFT_BODY", "FLUID", "DYNAMIC_PAINT")
    ]
    sims += [f"{o.name} (rigid body)" for o in obs if o.rigid_body]
    if sims:
        r.fail(f"unbaked live physics simulations: {_short(sims)}. Bake to keyframes/shape keys.")

    zones = [t.name for t in bpy.data.node_groups if any(n.bl_idname == "GeometryNodeSimulationInput" for n in t.nodes)]
    if zones:
        r.fail(f"Geometry Nodes simulation zone found: {_short(zones)}. Single-frame renders will break.")


_RES: dict = {}


class Probe(bpy.types.RenderEngine):
    """Zero-pixel RenderEngine that inspects the exact Cycles evaluated depsgraph."""

    bl_idname = "ASM_PROBE"
    bl_label = "ASM Probe"

    def render(self, dg):
        fr = dg.scene_eval.frame_current
        geo: dict = {}
        inst = collections.Counter()
        rng = [1e9, -1e9] * 3
        out, huge, tiny, nan = [], [], [], []
        n = 0
        W = _RES["where"]

        for item in dg.object_instances:
            ob = item.object
            if ob.type not in ("MESH", "CURVES", "CURVE", "SURFACE", "FONT", "POINTCLOUD", "VOLUME", "META") or not item.show_self:
                continue
            d = ob.data
            ptr = d.as_pointer()
            inst[ptr] += 1
            n += 1
            if ptr not in geo:
                if ob.type == "MESH":
                    tris = max(0, len(d.loops) - 2 * len(d.polygons))
                    kind = "tri"
                elif ob.type == "CURVES":
                    tris = len(d.points)
                    kind = "hair"
                else:
                    try:
                        me = ob.to_mesh()
                        tris = max(0, len(me.loops) - 2 * len(me.polygons))
                        ob.to_mesh_clear()
                    except Exception:
                        tris = 0
                    kind = "tri"
                if tris == 0:
                    geo[ptr] = (0, "none", ob.name, None)
                    inst[ptr] -= 1
                    n -= 1
                    continue
                geo[ptr] = (tris, kind, ob.name, [tuple(c) for c in ob.bound_box])
            elif geo[ptr][0] == 0:
                inst[ptr] -= 1
                n -= 1
                continue

            if inst[ptr] <= 40 or n % 7 == 0:
                M = item.matrix_world
                bb = geo[ptr][3]
                nm = (item.parent.name + " > " if item.is_instance and item.parent else "") + ob.name
                corners = [M @ Vector(c) for c in ((bb[0], bb[6]) if inst[ptr] > 40 else bb)]
                lo = [min(c[a] for c in corners) for a in range(3)]
                hi = [max(c[a] for c in corners) for a in range(3)]
                if not all(math.isfinite(x) for x in lo + hi):
                    nan.append(nm)
                    continue
                for a in range(3):
                    rng[2 * a] = min(rng[2 * a], lo[a])
                    rng[2 * a + 1] = max(rng[2 * a + 1], hi[a])
                if W and any(lo[a] < W[2 * a] or hi[a] > W[2 * a + 1] for a in range(3)):
                    out.append((nm, [round(x, 2) for x in lo + hi]))
                sz = max(hi[a] - lo[a] for a in range(3))
                if sz > (4000 if W[1] >= 500 else 600 if W[1] >= 100 else 60):
                    huge.append(f"{nm} ({sz:.0f}m)")
                if sz < 5e-4:
                    tiny.append(f"{nm} ({sz * 1000:.2f}mm)")

        _RES[fr] = dict(geo=geo, inst=inst, n=n, rng=rng, out=out, huge=huge, tiny=tiny, nan=nan)
        rr = self.begin_result(0, 0, self.resolution_x, self.resolution_y)
        self.end_result(rr)


def link(area: str, path: str):
    err = _sane_blend(path)
    if err:
        raise ValueError(err)
    try:
        with bpy.data.libraries.load(path, link=True) as (src, dst):
            names = list(src.collections)
            worlds = list(src.worlds)
            if area not in names:
                raise ValueError(f"no collection named {area!r}; found: {_short(names) or 'none'}")
            dst.collections = [area]
            dst.worlds = worlds[:1] if area == "LIGHT" else []
    except (OSError, RuntimeError) as exc:
        raise ValueError(f"Blender failed to load library: {exc}")
    col = dst.collections[0]
    if col is None:
        raise ValueError(f"collection {area!r} linked empty")
    return col, (dst.worlds[0] if dst.worlds else None), names


def main() -> int:
    av = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if not av:
        print("Usage: check.py -- <AREA> [optional_path.blend] [--frames 1,180,360]", file=sys.stderr)
        return 2

    area = av[0]
    custom_path = av[1] if len(av) > 1 and not av[1].startswith("--") else None
    path = os.path.abspath(str(ROOT / custom_path)) if custom_path else str(ROOT / "publish" / f"{area}.blend")
    default_frames = [1, max(1, L.FRAMES // 2), max(1, L.FRAMES - 10)]
    frames = [int(x) for x in av[av.index("--frames") + 1].split(",")] if "--frames" in av else default_frames

    t0 = time.time()
    r = Report()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene

    try:
        col, world, names = link(area, path)
    except ValueError as exc:
        r.fail(str(exc))
        col = None

    max_tri_m, max_inst_k, _, max_file_mb = _budget_for(area)

    if col:
        sc.collection.children.link(col)
        if area == "LIGHT" and not world:
            r.fail("LIGHT.blend must also include its World datablock")
        if not col.all_objects:
            r.fail("collection contains 0 objects")
        _static_checks(area, r)
        _RES["where"] = WHERE.get(area, (-INF, INF) * 3)

        bpy.utils.register_class(Probe)
        sc.render.engine = "ASM_PROBE"
        sc.render.use_persistent_data = True
        sc.render.resolution_x = sc.render.resolution_y = 16
        sc.render.fps = L.FPS
        sc.frame_end = L.FRAMES
        cam = bpy.data.objects.new("probe_cam", bpy.data.cameras.new("probe_cam"))
        sc.collection.objects.link(cam)
        sc.camera = cam

        ts = []
        for fr in frames:
            t1 = time.time()
            sc.frame_set(fr)
            bpy.ops.render.render()
            ts.append(time.time() - t1)

        q = _RES.get(frames[0])
        if not q:
            r.fail("depsgraph evaluation failed")
        else:
            tri = sum(v[0] for v in q["geo"].values() if v[1] == "tri")
            hair = sum(v[0] for v in q["geo"].values() if v[1] == "hair")
            seen_tri = sum(v[0] * q["inst"][k] for k, v in q["geo"].items())
            heaviest = sorted(((v[0], q["inst"][k], v[2]) for k, v in q["geo"].items() if v[0]), reverse=True)
            vis = sum(1 for v in q["geo"].values() if v[0])

            (r.warn if (tri + hair) > max_tri_m * 1e6 else r.info)(
                f"unique geo: {tri / 1e6:.2f}M tris" + (f" + {hair / 1e6:.2f}M hair" if hair else "")
                + f" across {vis} meshes (budget {max_tri_m}M). Top: "
                + _short((f"{nm} {tc / 1e3:.0f}k x{ic}" for tc, ic, nm in heaviest), 5)
            )
            (r.warn if q["n"] > max_inst_k * 1e3 else r.info)(
                f"instances: {q['n']} (budget {max_inst_k:.0f}k), {seen_tri / 1e6:.1f}M rendered tris"
            )
            est_vram = (tri * 130 + hair * 60 + q["n"] * 420) / 2**20
            r.info(
                f"est geo VRAM: ~{est_vram:.0f} MB | bounds X[{q['rng'][0]:.2f},{q['rng'][1]:.2f}] "
                f"Y[{q['rng'][2]:.2f},{q['rng'][3]:.2f}] Z[{q['rng'][4]:.2f},{q['rng'][5]:.2f}]"
            )

            nan = {x for f in frames if f in _RES for x in _RES[f]["nan"]}
            out = {x[0]: x[1] for f in frames if f in _RES for x in _RES[f]["out"]}
            huge = {x for f in frames if f in _RES for x in _RES[f]["huge"]}
            if nan:
                r.fail(f"NaN/Inf transforms: {_short(nan)}")
            if huge:
                r.warn(f"huge objects (unit mismatch?): {_short(huge)}")
            if out:
                r.warn("outside area_bounds: " + _short((f"{k} {v}" for k, v in out.items()), 6))

        later = min(ts[1:]) if len(ts) > 1 else ts[0]
        (r.warn if later > 2.5 else r.info)(f"depsgraph eval: first {ts[0]:.2f}s, subsequent {later:.2f}s/frame")

    mb = os.path.getsize(path) / 2**20 if os.path.exists(path) else 0.0
    (r.warn if mb > max_file_mb else r.info)(f"blend file size: {mb:.1f} MB (budget {max_file_mb:.0f} MB)")

    verdict = "FAIL" if r.f else ("WARN" if r.w else "OK")
    rel_display = os.path.relpath(path, str(ROOT)) if os.path.exists(path) else path
    head = f"CHECK {area}  {rel_display}  {time.strftime('%H:%M')}  ->  {verdict}  ({time.time() - t0:.1f}s)"
    lines = [head] + ["  FAIL " + x for x in r.f] + ["  WARN " + x for x in r.w] + ["  info " + x for x in r.i]
    txt = "\n".join(lines)
    print(txt, flush=True)

    if custom_path is None:
        out_dir = ROOT / "board" / "check"
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / f"{area}.txt").write_text(txt, encoding="utf-8")

    sys.stdout.flush()
    return 1 if r.f else 0


if __name__ == "__main__":
    os._exit(main())
