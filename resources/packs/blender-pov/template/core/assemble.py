"""Master scene assembler: links publish/<AREA>.blend collections with automatic greybox fallbacks.
Broken or unpublished areas NEVER block rendering; they fall back to grey boxes and print `!!`.

Usage (via queue):
  .\\venv\\Scripts\\python.exe tools\\q.py gpu -- blender -b -Y --factory-startup --python core\\assemble.py -- \\
      --frames 1,120,240 --scale 50 --spp 32 --out stills\\greybox

Options:
  --only A,B            link only these areas
  --skip A,B            skip these areas
  --with AREA=path      override publish/<AREA>.blend with a work file
  --frames 1,60,180     comma-separated frames to render
  --spp N               override sample count
  --scale PCT           resolution percentage (default 50)
  --q draft|still|final quality preset from core/settings.py
  --cam x,y,z,yaw,pitch[,hfov]  free inspection camera (repeatable)
  --ev N                manual exposure override for --cam
  --exr                 write scene-linear half-float EXR (add --layers for denoiser passes)
  --camera path.json    alternate camera.json path
  --noblur              disable motion blur
  --clay                clay material override (fast geometry/motion check)
  --nogrey              disable greybox placeholders for missing areas
  --save out.blend      save assembled .blend and exit without rendering
  --out dir             output folder for stills
"""
from __future__ import annotations

import json
import math
import os
import sys
import time
from pathlib import Path

import bpy
from mathutils import Quaternion

if sys.platform == "win32":
    import ctypes
    ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x4000)

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import check  # noqa: E402
import ground  # noqa: E402
import layout as L  # noqa: E402
import settings  # noqa: E402
import visibility  # noqa: E402

_CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8")) if (ROOT / "config.json").is_file() else {}
AREAS: list[str] = list(_CFG.get("scene_areas", ["ENV", "LIGHT"]))

av = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []


def opt(name: str, default=None):
    flag = "--" + name
    return av[av.index(flag) + 1] if flag in av else default


def opts(name: str) -> list[str]:
    flag = "--" + name
    return [av[i + 1] for i, x in enumerate(av) if x == flag and i + 1 < len(av)]


PROBLEMS: list[str] = []


def problem(msg: str) -> None:
    PROBLEMS.append(msg)
    print("!!", msg, flush=True)


def _greybox(sc, have: list[str]) -> None:
    """Per-area fallback placeholders: each area's greybox disappears as soon as its own publish/<AREA>.blend lands."""
    have_set = set(have)

    def mat(name: str, col: tuple[float, float, float]):
        key = f"gb_{name}_{int(col[0]*255):02x}{int(col[1]*255):02x}{int(col[2]*255):02x}"
        m = bpy.data.materials.get(key)
        if m is None:
            m = bpy.data.materials.new(key)
            if not m.use_nodes:
                m.use_nodes = True
            m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*col, 1.0)
        return m

    def box(area_tag: str, name: str, x0, x1, y0, y1, z0, z1, col):
        if area_tag in have_set:
            return
        x0, x1 = sorted((x0, x1))
        y0, y1 = sorted((y0, y1))
        z0, z1 = sorted((z0, z1))
        verts = [(x, y, z) for z in (z0, z1) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
        faces = [
            (0, 3, 2, 1), (4, 5, 6, 7),
            (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
        ]
        me = bpy.data.meshes.new("gb_" + name)
        me.from_pydata(verts, [], faces)
        me.materials.append(mat(area_tag, col))
        sc.collection.objects.link(bpy.data.objects.new("gb_" + name, me))

    R, D, WL, WR = L.ROOM, L.DOOR, L.WIN_LEFT, L.WIN_RIGHT
    wall_c = (0.74, 0.72, 0.68)
    t = 0.14
    box("SHELL", "floor", R["x0"], R["x1"], R["y0"], 0.0, -0.10, 0.0, (0.34, 0.22, 0.14))
    box("SHELL", "ceil", R["x0"], R["x1"], R["y0"], 0.0, R["ceil"], R["ceil"] + 0.10, wall_c)
    box("SHELL", "wall_l", R["x0"] - t, R["x0"], R["y0"], 0.0, 0.0, R["ceil"], wall_c)
    box("SHELL", "wall_r", R["x1"], R["x1"] + t, R["y0"], 0.0, 0.0, R["ceil"], wall_c)
    box("SHELL", "wall_far", R["x0"], R["x1"], R["y0"] - t, R["y0"], 0.0, R["ceil"], wall_c)

    xs = [
        R["x0"],
        WL["x"] - WL["w"] / 2, WL["x"] + WL["w"] / 2,
        D["x"] - D["w"] / 2, D["x"] + D["w"] / 2,
        WR["x"] - WR["w"] / 2, WR["x"] + WR["w"] / 2,
        R["x1"],
    ]
    for i in (0, 2, 4, 6):
        box("SHELL", f"back_{i}", xs[i], xs[i + 1], -0.16, 0.0, 0.0, R["ceil"], wall_c)
    for wspec, idx in ((WL, 1), (WR, 5)):
        box("SHELL", f"sill_{idx}", xs[idx], xs[idx + 1], -0.16, 0.0, 0.0, wspec["z0"], wall_c)
        box("SHELL", f"head_{idx}", xs[idx], xs[idx + 1], -0.16, 0.0, wspec["z1"], R["ceil"], wall_c)
    box("SHELL", "door_head", xs[3], xs[4], -0.16, 0.0, D["h"], R["ceil"], wall_c)

    # Open back door leaf placeholder (swung inward at +X hinge)
    box("DOOR", "door_leaf_open", D["hinge_x"] - 0.05, D["hinge_x"], -D["w"] - 0.08, -0.08, 0.01, D["h"] - 0.02, (0.45, 0.32, 0.22))

    # Living room placeholders
    C, TB, RG = L.ARMCHAIR, L.COFFEE_TABLE, L.RUG
    box("LIVING", "rug", RG["x"] - RG["w"] / 2, RG["x"] + RG["w"] / 2, RG["y"] - RG["d"] / 2, RG["y"] + RG["d"] / 2, 0.0, RG["z"], (0.38, 0.20, 0.16))
    box("LIVING", "chair_seat", C["x"] - 0.40, C["x"] + 0.40, C["y"] - 0.40, C["y"] + 0.40, 0.08, C["seat_z"], (0.24, 0.28, 0.32))
    box("LIVING", "chair_back", C["x"] - 0.40, C["x"] + 0.40, C["y"] - 0.56, C["y"] - 0.40, 0.08, 0.98, (0.24, 0.28, 0.32))
    box("LIVING", "table", TB["x"] - TB["r"], TB["x"] + TB["r"], TB["y"] - TB["r"], TB["y"] + TB["r"], 0.36, TB["z"], (0.32, 0.20, 0.12))
    box("LIVING", "sofa", L.SOFA["x"] - 0.45, L.SOFA["x"] + 0.45, L.SOFA["y"] - 1.05, L.SOFA["y"] + 1.05, 0.05, 0.80, (0.38, 0.36, 0.33))

    # Exterior facade, roof & patio placeholders
    P, E = L.PATIO, L.HOUSE_EXT
    box("EXTERIOR", "patio", P["x0"], P["x1"], P["y0"], P["y1"], -0.32, P["z"], (0.50, 0.48, 0.45))
    box("EXTERIOR", "roof", E["x0"] - 0.4, E["x1"] + 0.4, -6.5, E["eave_over"], E["eave_z"], E["eave_z"] + 0.20, (0.20, 0.18, 0.17))
    box("EXTERIOR", "ext_wing_l", E["x0"], R["x0"] - t, -0.22, 0.0, -0.30, E["eave_z"], (0.64, 0.62, 0.58))
    box("EXTERIOR", "ext_wing_r", R["x1"] + t, E["x1"], -0.22, 0.0, -0.30, E["eave_z"], (0.64, 0.62, 0.58))

    # Lawn placeholder
    if "LAWN" not in have_set:
        n = 48
        g = lambda i, a, b: a + (b - a) * i / n
        vs = [(g(i, -12, 12), g(j, P["y1"], 24), ground.z(g(i, -12, 12), g(j, P["y1"], 24))) for j in range(n + 1) for i in range(n + 1)]
        fs = [(j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i) for j in range(n) for i in range(n)]
        me = bpy.data.meshes.new("gb_lawn")
        me.from_pydata(vs, [], fs)
        me.materials.append(mat("LAWN", (0.10, 0.18, 0.05)))
        sc.collection.objects.link(bpy.data.objects.new("gb_lawn", me))

    # Trees & Yard placeholders
    F = L.FENCE
    fc = (0.32, 0.24, 0.17)
    box("TREES_YARD", "fence_l", F["left_x"] - 0.06, F["left_x"], 0.0, F["rear_y"], -0.25, F["h"] - 0.20, fc)
    box("TREES_YARD", "fence_r", F["right_x"], F["right_x"] + 0.06, 0.0, F["rear_y"], -0.25, F["h"] - 0.20, fc)
    box("TREES_YARD", "fence_b", F["left_x"], F["right_x"], F["rear_y"], F["rear_y"] + 0.06, -0.25, F["h"] - 0.20, fc)
    if "TREES_YARD" not in have_set:
        ht = L.HERO_TREE
        box("TREES_YARD", "trunk", ht["x"] - 0.18, ht["x"] + 0.18, ht["y"] - 0.18, ht["y"] + 0.18, -0.20, ht["h"] * 0.55, (0.20, 0.14, 0.10))
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=2.6, location=(ht["x"], ht["y"], ht["h"] - 2.4))
        bpy.context.object.name = "gb_hero_crown"
        bpy.context.object.data.materials.append(mat("TREES_leaf", (0.09, 0.19, 0.05)))


def _inspect_area(area: str, objs) -> None:
    for o in [x for x in objs if x]:
        if o.type == "CAMERA":
            problem(f"{area}: stray camera {o.name} (ignored)")
        elif o.type == "LIGHT" and o.data.type == "SUN" and area != "LIGHT":
            o.hide_render = True
            problem(f"{area}: SUN light {o.name} disabled (only LIGHT owns sun)")
        elif o.type == "LIGHT" and area != "LIGHT" and o.data.energy > 200:
            problem(f"{area}: strong lamp {o.name} ({o.data.energy:.0f} W) — confirm with LIGHT")
        elif o.type == "MESH" and area not in ("HORIZON", "LIGHT", "LIFE") and max(o.dimensions) > 80:
            problem(f"{area}: {o.name} is {max(o.dimensions):.0f} m wide — wrong units?")
        elif o.type == "MESH" and any(not math.isfinite(x) for row in o.matrix_world for x in row):
            o.hide_render = True
            problem(f"{area}: {o.name} has NaN/Inf transform — disabled")


def _write_keys(id_, data_path: str, frames: list[int], cols: list[tuple[float, ...]]) -> None:
    """Bulk-write linear keyframes compatible with both Blender 4.x and Blender 5.x slotted actions."""
    ad = id_.animation_data or id_.animation_data_create()
    if not ad.action:
        act = bpy.data.actions.new(id_.name + "_action")
        ad.action = act
    else:
        act = ad.action

    # Blender 4.4+ / 5.x layered slotted actions
    if hasattr(act, "slots") and hasattr(act, "layers"):
        if not ad.action_slot:
            slot = act.slots.new(id_.id_type, id_.name)
            ad.action_slot = slot
        else:
            slot = ad.action_slot
        layer = act.layers[0] if len(act.layers) else act.layers.new("Layer")
        strip = layer.strips[0] if len(layer.strips) else layer.strips.new(type="KEYFRAME")
        bag = strip.channelbag(slot, ensure=True)
        fc_container = bag.fcurves
    else:
        fc_container = act.fcurves

    n = len(frames)
    for idx, vals in enumerate(cols):
        fc = fc_container.new(data_path, index=idx)
        fc.keyframe_points.add(n)
        flat = [v for pair in zip(frames, vals) for v in pair]
        fc.keyframe_points.foreach_set("co", flat)
        fc.keyframe_points.foreach_set("interpolation", [1] * n)
        fc.update()


def _setup_eye(sc):
    cam_file = ROOT / opt("camera", "core/camera.json")
    if not cam_file.is_file():
        raise FileNotFoundError(f"Camera path missing: {cam_file}. Run `core/camera_v0.py` first.")
    rows = json.loads(cam_file.read_text(encoding="utf-8"))["data"]
    cam = bpy.data.cameras.new("EYE")
    obj = bpy.data.objects.new("EYE", cam)
    sc.collection.objects.link(obj)
    sc.camera = obj

    cam.clip_start = 0.02
    cam.clip_end = 3000.0
    cam.sensor_width = 36.0
    obj.rotation_mode = "QUATERNION"

    fr = list(range(1, len(rows) + 1))
    cols = list(zip(*rows))
    _write_keys(obj, "location", fr, cols[:3])
    _write_keys(obj, "rotation_quaternion", fr, cols[3:7])
    _write_keys(cam, "lens", fr, [tuple(18.0 / math.tan(math.radians(a) * 0.5) for a in cols[7])])
    _write_keys(cam, "dof.focus_distance", fr, [cols[8]])

    eye_file = ROOT / "core" / "eye.json"
    pupil_mm = [4.5] * len(rows)
    if eye_file.is_file():
        try:
            ej = json.loads(eye_file.read_text(encoding="utf-8"))
            if len(ej.get("pupil_mm", [])) == len(rows):
                pupil_mm = ej["pupil_mm"]
            if len(ej.get("ev", [])) == len(rows):
                for r, ev in zip(rows, ej["ev"]):
                    r[9] = ev
        except Exception as exc:
            problem(f"VISION eye.json ignored: {exc}")

    cam.dof.use_dof = True
    cam.dof.aperture_blades = 0
    _write_keys(
        cam,
        "dof.aperture_fstop",
        fr,
        [tuple(18.0 / math.tan(math.radians(a) * 0.5) / max(1.0, p) for a, p in zip(cols[7], pupil_mm))],
    )
    return rows


def build(areas: list[str] | None = None, grey: bool = True):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    only = (opt("only") or "").split(",") if opt("only") else AREAS
    skip = set((opt("skip") or "").split(",")) if opt("skip") else set()
    over = dict(x.split("=", 1) for x in opts("with"))

    have: list[str] = []
    timings: list[str] = []
    for area in (areas or only):
        if area in skip:
            continue
        raw_p = over.get(area)
        p = Path(raw_p) if raw_p else (ROOT / "publish" / f"{area}.blend")
        if not p.is_absolute():
            p = ROOT / p
        if not p.is_file():
            if area in over:
                problem(f"{area}: override file does not exist ({p})")
            continue
        t0 = time.time()
        try:
            col, world, _ = check.link(area, str(p))
            if not len(col.all_objects):
                raise ValueError("collection is empty")
            _inspect_area(area, list(col.all_objects))
            sc.collection.children.link(col)
            col.hide_render = False
            have.append(area)
            if area == "LIGHT":
                if world:
                    sc.world = world
                else:
                    problem("LIGHT: no World found in LIGHT.blend")
        except Exception as exc:
            problem(f"{area}: NOT USED (falling back to greybox): {exc}")
        timings.append(f"{area} {time.time() - t0:.1f}s")

    # Auto-heal wrong relative depth for textures under assets/ while warning loudly
    missing: dict[str, list[str]] = {}
    healed: dict[str, list[str]] = {}
    for im in bpy.data.images:
        if not (im.library and im.source in ("FILE", "SEQUENCE", "MOVIE") and im.users and not im.packed_file):
            continue
        abs_p = bpy.path.abspath(im.filepath, library=im.library)
        if os.path.isfile(abs_p):
            continue
        lib_name = os.path.basename(im.library.filepath)
        norm = im.filepath.replace("\\", "/")
        alt = str(ROOT / "assets" / norm.split("assets/", 1)[1]) if "assets/" in norm else ""
        if alt and os.path.isfile(alt):
            im.filepath = alt
            healed.setdefault(lib_name, []).append(norm)
        else:
            missing.setdefault(lib_name, []).append(im.filepath)
    for k, v in healed.items():
        problem(f"{k}: {len(v)} texture path(s) repaired temporarily (e.g. {v[0]}). Save relative to publish/.")
    for k, v in missing.items():
        problem(f"{k}: {len(v)} MISSING textures (will render pink): {v[:4]}")

    grey_areas = [a for a in AREAS if a not in have]
    print(f"ASSEMBLED: {' '.join(have) or '(none)'} | grey: {' '.join(grey_areas) or '(none)'} | link: {', '.join(timings)}", flush=True)

    if grey and "--nogrey" not in av:
        _greybox(sc, have)

    if "LIGHT" not in have or not sc.world:
        w = bpy.data.worlds.new("gb_world")
        sc.world = w
        if not w.use_nodes:
            w.use_nodes = True
        bg = w.node_tree.nodes.get("Background") or w.node_tree.nodes.new("ShaderNodeBackground")
        bg.inputs[0].default_value = (0.45, 0.62, 0.96, 1.0)
        bg.inputs[1].default_value = 5.0
        sun = bpy.data.lights.new("gb_sun", "SUN")
        sun.energy = 55.0
        sun.angle = 0.0093
        sun.color = (1.0, 0.88, 0.72)
        so = bpy.data.objects.new("gb_sun", sun)
        sc.collection.objects.link(so)
        so.rotation_euler = (
            math.radians(-(90.0 - L.SUN["elevation_deg"])),
            0.0,
            math.radians(L.SUN["azimuth_deg_left_of_Y"]),
        )

    cam_rows = _setup_eye(sc)
    sc.frame_start = 1
    sc.frame_end = len(cam_rows)
    sc.render.fps = L.FPS
    sc.render.resolution_x, sc.render.resolution_y = L.RES
    try:
        sc.view_settings.view_transform = "AgX"
        sc.view_settings.look = "None"
    except Exception:
        pass
    settings.apply(sc)
    vis_n = visibility.apply(sc)
    if vis_n:
        print(f"VISIBILITY: applied hide_render rules to {vis_n} collection(s)", flush=True)
    sc["have"] = " ".join(have)
    return sc, cam_rows


def fingerprint() -> dict[str, list[int]]:
    """File size & mtime manifest of everything the scene depends on (for freeze.py)."""
    ps = {str(ROOT / "core" / n) for n in ("camera.json", "eye.json", "settings.py", "assemble.py", "layout.py")}
    ps |= {bpy.path.abspath(lib.filepath) for lib in bpy.data.libraries}
    ps |= {
        bpy.path.abspath(im.filepath, library=im.library)
        for im in bpy.data.images
        if im.source in ("FILE", "SEQUENCE", "MOVIE", "TILED") and im.filepath and not im.packed_file and im.users
    }
    out = {}
    for p in sorted(os.path.normpath(x) for x in ps):
        if os.path.isfile(p):
            rel = os.path.relpath(p, str(ROOT)).replace(os.sep, "/")
            out[rel] = [os.path.getsize(p), int(os.path.getmtime(p))]
    return out


def _apply_free_cam(sc, vals: list[float]) -> None:
    e = sc.camera
    e.animation_data_clear()
    e.data.animation_data_clear()
    e.location = vals[:3]
    e.data.angle = math.radians(vals[5] if len(vals) > 5 else L.EYE["hfov_deg"])
    e.data.dof.use_dof = False
    e.rotation_quaternion = Quaternion((0, 0, 1), math.radians(vals[3])) @ Quaternion((1, 0, 0), math.radians(90.0 + vals[4]))


def main() -> int:
    t0 = time.time()
    sc, cam_rows = build()
    settings.gpu(sc)
    settings.apply(sc, opt("q", "draft"), int(opt("spp", 0)) or None, "--noblur" not in av)
    sc.render.resolution_percentage = int(opt("scale", 50))
    print(f"Scene assembled in {time.time() - t0:.1f}s", flush=True)

    if "--clay" in av:
        m = bpy.data.materials.new("clay")
        m.use_nodes = True
        bpy.context.view_layer.material_override = m

    save_target = opt("save")
    if save_target:
        dst = ROOT / save_target
        dst.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(dst))
        print(f"Saved assembled scene to {dst}")
        return 0

    out_dir = ROOT / opt("out", "stills/tmp")
    out_dir.mkdir(parents=True, exist_ok=True)
    use_exr = "--exr" in av
    ext = ".exr" if use_exr else ".jpg"
    if use_exr:
        settings.exr(sc, "--layers" in av)
    else:
        sc.render.image_settings.file_format = "JPEG"
        sc.render.image_settings.quality = 92

    frame_list = [int(x) for x in opt("frames", "1").split(",") if x.strip()]
    cam_specs = opts("cam") or [None]
    bad = 0
    for fc in cam_specs:
        for fr in frame_list:
            fr_clamped = max(1, min(len(cam_rows), fr))
            sc.frame_set(fr_clamped)
            sc.view_settings.exposure = cam_rows[fr_clamped - 1][9]
            name = f"f{fr_clamped:04d}"
            if fc:
                vals = [float(x) for x in fc.split(",")]
                _apply_free_cam(sc, vals)
                name = "cam_" + fc.replace(",", "_") + f"_f{fr_clamped:04d}"
                sc.view_settings.exposure = float(opt("ev", -2.5 if vals[1] > 0 else 0.2))
            sc.render.filepath = str(out_dir / (name + ext))
            ts = time.time()
            try:
                bpy.ops.render.render(write_still=True)
                print(f"STILL {sc.render.filepath} ({time.time() - ts:.1f}s)", flush=True)
            except RuntimeError as exc:
                bad += 1
                problem(f"frame {fr_clamped} failed: {str(exc).strip()[:300]}")

    if PROBLEMS:
        print(f"\n{len(PROBLEMS)} PROBLEMS:")
        for p in PROBLEMS:
            print("  !!", p)
    sys.stdout.flush()
    return 1 if bad else 0


if __name__ == "__main__":
    os._exit(main())
