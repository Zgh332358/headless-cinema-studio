"""Build script for publish/LIVING.blend (Collection: LIVING, prefix: LIVING_).

Builds:
  - Localized (link=False, zero nested libraries) Poly Haven 2K models:
      ArmChair_01, sofa_02, coffee_table_round_01, potted_plant_01,
      brass_vase_01, modern_ceiling_lamp_01 (unlit, mounted to ceiling z=2.60).
  - Medallion Rug at layout.RUG (met_rug_447487.jpg + rough_linen normal/rough).
  - Coffee table props resting at exact tabletop Z: brass_vase_01, coaster + ceramic
    coffee mug, and 2 stacked hardcover books.
  - Coir Doormat at layout.MAT_IN.
  - Framed CC0 Art: cma_1984.59.jpg on far wall (y=-5.36, x=-1.75, z=1.50) and
    cma_1972.47.jpg on left wall (x=-3.56, y=-2.70, z=1.52).
  - Semi-translucent pleated linen curtains & rod flanking WIN_LEFT.
  - Light grime dressing via tools/grime_lib.py on furniture & wood/ceramic materials.

Usage:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python work\\LIVING\\build.py
"""
from __future__ import annotations

import math
import os
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "core"))
sys.path.insert(0, str(ROOT / "tools"))

import grime_lib  # noqa: E402
import layout as L  # noqa: E402

PREFIX = "LIVING_"
OUT_BLEND = ROOT / "publish" / "LIVING.blend"

# Exact on-disk mapping for Poly Haven image names/paths
_PH_ASSET_DIRS = {
    "Armchair_01": "ph/ArmChair_01/textures",
    "sofa_02": "ph/sofa_02/textures",
    "coffee_table_round_01": "ph/coffee_table_round_01/textures",
    "potted_plant_01": "ph/potted_plant_01/textures",
    "brass_vase_01": "ph/brass_vase_01/textures",
    "modern_ceiling_lamp_01": "ph/modern_ceiling_lamp_01/textures",
}


def _rel_asset(rel: str) -> str:
    abs_p = ROOT / "assets" / rel
    if not abs_p.is_file():
        raise FileNotFoundError(f"Missing texture asset: {abs_p}")
    return "//../assets/" + rel.replace("\\", "/")


def _load_image(name: str, rel: str, colorspace: str = "sRGB") -> bpy.types.Image:
    im = bpy.data.images.load(str(ROOT / "assets" / rel), check_existing=True)
    im.name = PREFIX + name
    im.filepath = _rel_asset(rel)
    im.colorspace_settings.name = colorspace
    return im


def _is_data_map(filepath_or_name: str) -> bool:
    s = filepath_or_name.lower()
    return any(k in s for k in ("nor_gl", "normal", "rough", "metal", "_ao", "ao_", "disp", "bump", "alpha", "mask", "spec"))


def _fix_image_paths_and_colorspace() -> None:
    """Ensure every used image points via //../assets/... to a real file on disk, never packed, with proper colorspace."""
    assets_root = ROOT / "assets"
    # Build fast basename lookup under assets/
    disk_by_name: dict[str, Path] = {}
    for p in assets_root.rglob("*"):
        if p.is_file() and p.suffix.lower() in (".jpg", ".jpeg", ".png", ".exr", ".tif", ".tiff"):
            disk_by_name.setdefault(p.name.lower(), p)

    for im in list(bpy.data.images):
        if im.source in ("VIEWER", "GENERATED"):
            continue
        if im.users == 0:
            continue
        if im.packed_file:
            im.unpack(method="REMOVE")

        norm = im.filepath.replace("\\", "/")
        resolved_rel: str | None = None

        # 1. Try existing assets/ subpath
        if "assets/" in norm:
            cand = norm.split("assets/", 1)[1].lstrip("/")
            if (assets_root / cand).is_file():
                resolved_rel = cand

        # 2. Try matching basename against disk files (prefer _2k)
        if resolved_rel is None:
            fname = os.path.basename(norm) if norm else im.name
            stem = Path(fname).stem.lower()
            # Strip trailing .001 etc.
            if "." in im.name and im.name.rsplit(".", 1)[1].isdigit():
                stem = Path(im.name.rsplit(".", 1)[0]).stem.lower()
            hit = disk_by_name.get(fname.lower())
            if hit is None:
                # Match e.g. coffee_table_round_01_diff -> coffee_table_round_01_diff_2k.jpg
                for k, p in disk_by_name.items():
                    if "_2k." in k and k.startswith(stem):
                        hit = p
                        break
            if hit is not None:
                resolved_rel = hit.relative_to(assets_root).as_posix()

        if resolved_rel is None:
            raise FileNotFoundError(f"Could not resolve image on disk: name={im.name!r} filepath={im.filepath!r}")

        im.filepath = "//../assets/" + resolved_rel
        im.colorspace_settings.name = "Non-Color" if _is_data_map(resolved_rel) else "sRGB"
        im.reload()


def _eval_bounds(objs: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    pts: list[Vector] = []
    for o in objs:
        if o.type != "MESH":
            continue
        eo = o.evaluated_get(dg)
        me = eo.to_mesh()
        if me and len(me.vertices):
            M = eo.matrix_world
            pts.extend(M @ v.co for v in me.vertices)
        if me:
            eo.to_mesh_clear()
    if not pts:
        return Vector((0, 0, 0)), Vector((0, 0, 0))
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi


def _append_ph_asset(rel_blend: str, tag: str, col: bpy.types.Collection) -> list[bpy.types.Object]:
    """Append objects from a Poly Haven .blend locally (link=False) and clean stray lights/cameras/Dots Stroke."""
    src_path = ROOT / rel_blend
    with bpy.data.libraries.load(str(src_path), link=False) as (src, dst):
        dst.objects = list(src.objects)

    kept: list[bpy.types.Object] = []
    for o in dst.objects:
        if o is None:
            continue
        if o.type in ("CAMERA", "LIGHT"):
            bpy.data.objects.remove(o, do_unlink=True)
            continue
        o.name = f"{PREFIX}{tag}_{o.name}" if not o.name.startswith(PREFIX) else o.name
        if o.data and not o.data.name.startswith(PREFIX):
            o.data.name = f"{PREFIX}{tag}_{o.data.name}"
        # Strip stray Poly Haven 'Dots Stroke' GP material
        if o.type == "MESH" and o.data:
            for idx in range(len(o.data.materials) - 1, -1, -1):
                m = o.data.materials[idx]
                if m is None or m.name.startswith("Dots Stroke"):
                    o.data.materials.pop(index=idx)
            for m in o.data.materials:
                if m and not m.name.startswith(PREFIX):
                    m.name = f"{PREFIX}{tag}_{m.name}"
        for mod in o.modifiers:
            if mod.type == "NODES" and mod.node_group and not mod.node_group.name.startswith(PREFIX):
                mod.node_group.name = f"{PREFIX}{mod.node_group.name}"
        col.objects.link(o)
        kept.append(o)
    return kept


def _place_group(
    objs: list[bpy.types.Object],
    target_xy: tuple[float, float],
    rot_z_rad: float = 0.0,
    scale: float = 1.0,
    rest_z: float | None = 0.0,
    top_z: float | None = None,
    min_x_clamp: float | None = None,
    max_x_clamp: float | None = None,
    min_y_clamp: float | None = None,
    max_y_clamp: float | None = None,
) -> tuple[Vector, Vector]:
    """Rotate, scale, and shift top-level root objects so world bbox aligns cleanly with floor/rug/ceiling/walls."""
    roots = [o for o in objs if o.parent is None]
    for o in roots:
        o.rotation_mode = "XYZ"
        o.rotation_euler = (0.0, 0.0, rot_z_rad)
        o.scale = (scale, scale, scale)

    lo, hi = _eval_bounds(objs)
    cx = 0.5 * (lo.x + hi.x)
    cy = 0.5 * (lo.y + hi.y)
    dx = target_xy[0] - cx
    dy = target_xy[1] - cy
    dz = 0.0
    if top_z is not None:
        dz = top_z - hi.z
    elif rest_z is not None:
        dz = rest_z - lo.z

    if min_x_clamp is not None and (lo.x + dx) < min_x_clamp:
        dx += min_x_clamp - (lo.x + dx)
    if max_x_clamp is not None and (hi.x + dx) > max_x_clamp:
        dx -= (hi.x + dx) - max_x_clamp
    if min_y_clamp is not None and (lo.y + dy) < min_y_clamp:
        dy += min_y_clamp - (lo.y + dy)
    if max_y_clamp is not None and (hi.y + dy) > max_y_clamp:
        dy -= (hi.y + dy) - max_y_clamp

    for o in roots:
        o.location = (o.location.x + dx, o.location.y + dy, o.location.z + dz)

    return _eval_bounds(objs)


def _dress_object_materials(objs: list[bpy.types.Object], dust: float = 0.16, smudge: float = 0.28, breakup: float = 0.18, seed: float = 1.0, force_no_emission: bool = False) -> None:
    seen: set[str] = set()
    for o in objs:
        if not o.data or not hasattr(o.data, "materials"):
            continue
        for m in o.data.materials:
            if not m or m.name in seen or not m.node_tree:
                continue
            seen.add(m.name)
            bsdf = next((n for n in m.node_tree.nodes if n.bl_idname == "ShaderNodeBsdfPrincipled"), None)
            if force_no_emission and bsdf and "Emission Strength" in bsdf.inputs:
                bsdf.inputs["Emission Strength"].default_value = 0.0
            # Skip translucent leaf shader dressing to preserve alpha/translucency clarity
            if "leaves" in m.name.lower() or "glass" in m.name.lower():
                continue
            grime_lib.dress(m, dust=dust, smudge=smudge, breakup=breakup, seed=seed)
            seed += 3.7


def _new_mesh_obj(name: str, bm: bmesh.types.BMesh, col: bpy.types.Collection, mat: bpy.types.Material | None = None, smooth: bool = False) -> bpy.types.Object:
    me = bpy.data.meshes.new(PREFIX + name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    if smooth:
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    if mat is not None:
        me.materials.append(mat)
    ob = bpy.data.objects.new(PREFIX + name, me)
    col.objects.link(ob)
    return ob


def _build_rug(col: bpy.types.Collection) -> None:
    """Build beveled, slightly rippled medallion rug at layout.RUG."""
    R = L.RUG
    bm = bmesh.new()
    nx, ny = 44, 56
    w, d, h = R["w"], R["d"], R["z"]

    # Create top & bottom grid for a solid beveled plush rug
    top_grid = []
    bot_grid = []
    for iy in range(ny + 1):
        v_frac = iy / ny
        y = R["y"] - d * 0.5 + d * v_frac
        edge_y = min(v_frac * d, (1.0 - v_frac) * d)
        t_row, b_row = [], []
        for ix in range(nx + 1):
            u_frac = ix / nx
            x = R["x"] - w * 0.5 + w * u_frac
            edge_x = min(u_frac * w, (1.0 - u_frac) * w)
            edge_d = min(edge_x, edge_y)
            # Soft rounded edge taper over outer 2.8 cm
            taper = min(1.0, edge_d / 0.028)
            taper = taper * taper * (3.0 - 2.0 * taper)
            ripple = 0.0006 * math.sin(11.0 * x + 3.0 * y) * math.cos(7.5 * y) * taper
            zt = max(0.0018, h * (0.18 + 0.82 * taper) + ripple)
            t_row.append(bm.verts.new((x, y, zt)))
            b_row.append(bm.verts.new((x, y, 0.0)))
        top_grid.append(t_row)
        bot_grid.append(b_row)

    uv_layer = bm.loops.layers.uv.verify()
    for iy in range(ny):
        for ix in range(nx):
            f = bm.faces.new([top_grid[iy][ix], top_grid[iy][ix + 1], top_grid[iy + 1][ix + 1], top_grid[iy + 1][ix]])
            f.smooth = True
            for lp in f.loops:
                u = (lp.vert.co.x - (R["x"] - w * 0.5)) / w
                v = (lp.vert.co.y - (R["y"] - d * 0.5)) / d
                lp[uv_layer].uv = (u, v)

    # Side perimeter + bottom closure
    for ix in range(nx):
        bm.faces.new([bot_grid[0][ix], bot_grid[0][ix + 1], top_grid[0][ix + 1], top_grid[0][ix]])
        bm.faces.new([top_grid[ny][ix], top_grid[ny][ix + 1], bot_grid[ny][ix + 1], bot_grid[ny][ix]])
    for iy in range(ny):
        bm.faces.new([top_grid[iy][0], bot_grid[iy][0], bot_grid[iy + 1][0], top_grid[iy + 1][0]])
        bm.faces.new([bot_grid[iy][nx], top_grid[iy][nx], top_grid[iy + 1][nx], bot_grid[iy + 1][nx]])
    bm.faces.new([bot_grid[0][0], bot_grid[ny][0], bot_grid[ny][nx], bot_grid[0][nx]])

    mat = bpy.data.materials.new(PREFIX + "Rug_Mat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Sheen Weight"].default_value = 0.65
    bsdf.inputs["Sheen Roughness"].default_value = 0.65
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    t_art = nt.nodes.new("ShaderNodeTexImage")
    t_art.image = _load_image("rug_diff", "art/met_rug_447487.jpg", "sRGB")
    t_art.extension = "CLIP"
    nt.links.new(tc.outputs["UV"], t_art.inputs["Vector"])
    nt.links.new(t_art.outputs["Color"], bsdf.inputs["Base Color"])

    mp_lin = nt.nodes.new("ShaderNodeMapping")
    mp_lin.inputs["Scale"].default_value = (14.0, 18.0, 1.0)
    nt.links.new(tc.outputs["UV"], mp_lin.inputs["Vector"])

    t_rgh = nt.nodes.new("ShaderNodeTexImage")
    t_rgh.image = _load_image("rough_linen_rough", "ph/rough_linen/rough_linen_Rough_2k.jpg", "Non-Color")
    nt.links.new(mp_lin.outputs["Vector"], t_rgh.inputs["Vector"])

    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["To Min"].default_value = 0.78
    mr.inputs["To Max"].default_value = 0.96
    nt.links.new(t_rgh.outputs["Color"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], bsdf.inputs["Roughness"])

    t_nor = nt.nodes.new("ShaderNodeTexImage")
    t_nor.image = _load_image("rough_linen_nor", "ph/rough_linen/rough_linen_nor_gl_2k.jpg", "Non-Color")
    nt.links.new(mp_lin.outputs["Vector"], t_nor.inputs["Vector"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.55
    nt.links.new(t_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(mat, dust=0.10, smudge=0.18, breakup=0.12, seed=5.0)
    _new_mesh_obj("MedallionRug", bm, col, mat, smooth=True)


def _build_doormat(col: bpy.types.Collection) -> None:
    M = L.MAT_IN
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(M["w"], M["d"], 0.013), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(M["x"], M["y"], 0.0065), verts=bm.verts)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.003, segments=2, affect="EDGES")

    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for lp in f.loops:
            u = (lp.vert.co.x - (M["x"] - M["w"] * 0.5)) / M["w"]
            v = (lp.vert.co.y - (M["y"] - M["d"] * 0.5)) / M["d"]
            lp[uv_layer].uv = (u, v)

    mat = bpy.data.materials.new(PREFIX + "CoirDoormat_Mat")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.92

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (12.0, 8.0, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    t_diff = nt.nodes.new("ShaderNodeTexImage")
    t_diff.image = _load_image("rough_linen_diff", "ph/rough_linen/rough_linen_Diffuse_2k.jpg", "sRGB")
    nt.links.new(mp.outputs["Vector"], t_diff.inputs["Vector"])

    # Tint linen weave into warm golden-brown coir fibers
    tint = nt.nodes.new("ShaderNodeMix")
    tint.data_type = "RGBA"
    tint.blend_type = "MULTIPLY"
    tint.inputs["Factor"].default_value = 1.0
    nt.links.new(t_diff.outputs["Color"], tint.inputs[6])
    tint.inputs[7].default_value = (0.44, 0.29, 0.15, 1.0)
    nt.links.new(tint.outputs[2], bsdf.inputs["Base Color"])

    t_nor = nt.nodes.new("ShaderNodeTexImage")
    t_nor.image = _load_image("rough_linen_nor", "ph/rough_linen/rough_linen_nor_gl_2k.jpg", "Non-Color")
    nt.links.new(mp.outputs["Vector"], t_nor.inputs["Vector"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 1.15
    nt.links.new(t_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(mat, dust=0.22, smudge=0.35, breakup=0.28, seed=9.0)
    _new_mesh_obj("Doormat", bm, col, mat, smooth=True)


def _build_table_props(col: bpy.types.Collection, table_xy: tuple[float, float], table_top_z: float) -> None:
    """Build coaster, ceramic coffee mug, and 2 stacked hardcover books resting at table_top_z."""
    tx, ty = table_xy

    # 1. Oak/Cork Coaster
    cx, cy = tx + 0.12, ty + 0.20
    mat_oak = bpy.data.materials.new(PREFIX + "OakCoaster_Mat")
    mat_oak.use_nodes = True
    nt = mat_oak.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    tc = nt.nodes.new("ShaderNodeTexCoord")
    td = nt.nodes.new("ShaderNodeTexImage")
    td.image = _load_image("oak_diff", "ph/oak_veneer_01/oak_veneer_01_Diffuse_2k.jpg", "sRGB")
    nt.links.new(tc.outputs["UV"], td.inputs["Vector"])
    nt.links.new(td.outputs["Color"], bsdf.inputs["Base Color"])
    tr = nt.nodes.new("ShaderNodeTexImage")
    tr.image = _load_image("oak_rough", "ph/oak_veneer_01/oak_veneer_01_Rough_2k.jpg", "Non-Color")
    nt.links.new(tc.outputs["UV"], tr.inputs["Vector"])
    nt.links.new(tr.outputs["Color"], bsdf.inputs["Roughness"])
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = _load_image("oak_nor", "ph/oak_veneer_01/oak_veneer_01_nor_gl_2k.jpg", "Non-Color")
    nt.links.new(tc.outputs["UV"], tn.inputs["Vector"])
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.6
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    grime_lib.dress(mat_oak, dust=0.12, smudge=0.25, breakup=0.18, seed=3.0)

    bm_c = bmesh.new()
    bmesh.ops.create_cone(bm_c, cap_ends=True, cap_tris=False, segments=28, radius1=0.052, radius2=0.052, depth=0.006)
    bmesh.ops.translate(bm_c, vec=(cx, cy, table_top_z + 0.003), verts=bm_c.verts)
    bmesh.ops.bevel(bm_c, geom=bm_c.edges[:], offset=0.0012, segments=2, affect="EDGES")
    uv_l = bm_c.loops.layers.uv.verify()
    for f in bm_c.faces:
        for lp in f.loops:
            lp[uv_l].uv = ((lp.vert.co.x - cx) * 6.0 + 0.5, (lp.vert.co.y - cy) * 6.0 + 0.5)
    _new_mesh_obj("Coaster", bm_c, col, mat_oak, smooth=True)

    # 2. Ceramic Coffee Mug (hollow body + handle + dark coffee disk)
    mug_z0 = table_top_z + 0.006
    mat_mug = bpy.data.materials.new(PREFIX + "CeramicMug_Mat")
    mat_mug.use_nodes = True
    bsdf_m = mat_mug.node_tree.nodes["Principled BSDF"]
    bsdf_m.inputs["Base Color"].default_value = (0.76, 0.72, 0.66, 1.0)
    bsdf_m.inputs["Roughness"].default_value = 0.22
    bsdf_m.inputs["Coat Weight"].default_value = 0.35
    grime_lib.dress(mat_mug, dust=0.08, smudge=0.30, breakup=0.15, seed=7.0)

    mat_coffee = bpy.data.materials.new(PREFIX + "CoffeeLiquid_Mat")
    mat_coffee.use_nodes = True
    bsdf_cf = mat_coffee.node_tree.nodes["Principled BSDF"]
    bsdf_cf.inputs["Base Color"].default_value = (0.04, 0.02, 0.01, 1.0)
    bsdf_cf.inputs["Roughness"].default_value = 0.04

    bm_m = bmesh.new()
    # Lathe profile for hollow ceramic mug
    n_seg = 32
    prof = [
        (0.000, 0.000), (0.036, 0.000), (0.040, 0.004), (0.043, 0.092),
        (0.042, 0.095), (0.038, 0.095), (0.036, 0.090), (0.033, 0.012), (0.000, 0.010),
    ]
    rings = []
    for r, z in prof:
        if r < 1e-4:
            v = bm_m.verts.new((cx, cy, mug_z0 + z))
            rings.append([v])
        else:
            ring = [bm_m.verts.new((cx + r * math.cos(2 * math.pi * k / n_seg), cy + r * math.sin(2 * math.pi * k / n_seg), mug_z0 + z)) for k in range(n_seg)]
            rings.append(ring)
    for a, b in zip(rings[:-1], rings[1:]):
        if len(a) == 1:
            for k in range(n_seg):
                kn = (k + 1) % n_seg
                bm_m.faces.new([a[0], b[kn], b[k]])
        elif len(b) == 1:
            for k in range(n_seg):
                kn = (k + 1) % n_seg
                bm_m.faces.new([a[k], a[kn], b[0]])
        else:
            for k in range(n_seg):
                kn = (k + 1) % n_seg
                bm_m.faces.new([a[k], a[kn], b[kn], b[k]])
    # Mug C-handle along +X
    h_steps = 14
    h_rings = []
    for i in range(h_steps + 1):
        ang = -0.45 * math.pi + 0.90 * math.pi * (i / h_steps)
        hx = cx + 0.040 + 0.024 * math.cos(ang)
        hz = mug_z0 + 0.048 + 0.030 * math.sin(ang)
        tang = Vector((-math.sin(ang), 0.0, math.cos(ang))).normalized()
        nrm = Vector((math.cos(ang), 0.0, math.sin(ang))).normalized()
        binrm = Vector((0.0, 1.0, 0.0))
        hr = []
        for j in range(10):
            phi = 2 * math.pi * j / 10
            p = Vector((hx, cy, hz)) + nrm * (0.006 * math.cos(phi)) + binrm * (0.008 * math.sin(phi))
            hr.append(bm_m.verts.new(p))
        h_rings.append(hr)
    for a, b in zip(h_rings[:-1], h_rings[1:]):
        for j in range(10):
            jn = (j + 1) % 10
            bm_m.faces.new([a[j], a[jn], b[jn], b[j]])

    ob_mug = _new_mesh_obj("CoffeeMug", bm_m, col, mat_mug, smooth=True)
    ob_mug.data.materials.append(mat_coffee)
    # Coffee surface disk
    bm_cf = bmesh.new()
    bmesh.ops.create_cone(bm_cf, cap_ends=True, cap_tris=False, segments=28, radius1=0.0365, radius2=0.0365, depth=0.002)
    bmesh.ops.translate(bm_cf, vec=(cx, cy, mug_z0 + 0.072), verts=bm_cf.verts)
    _new_mesh_obj("CoffeeLiquid", bm_cf, col, mat_coffee, smooth=True)

    # 3. 2 Stacked Hardcover Books
    book_specs = [
        ("Book_Bottom", (tx + 0.16, ty - 0.12), 0.24, 0.175, 0.032, table_top_z, -0.22, (0.20, 0.28, 0.24)),
        ("Book_Top", (tx + 0.17, ty - 0.11), 0.21, 0.155, 0.025, table_top_z + 0.032, +0.14, (0.52, 0.26, 0.18)),
    ]
    mat_pages = bpy.data.materials.new(PREFIX + "BookPages_Mat")
    mat_pages.use_nodes = True
    mat_pages.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.78, 0.74, 0.66, 1.0)
    mat_pages.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.85

    for bname, (bx, by), bw, bd, bh, bz0, brot, col_rgb in book_specs:
        mat_cov = bpy.data.materials.new(PREFIX + f"{bname}_Mat")
        mat_cov.use_nodes = True
        bsdf_c = mat_cov.node_tree.nodes["Principled BSDF"]
        bsdf_c.inputs["Base Color"].default_value = (*col_rgb, 1.0)
        bsdf_c.inputs["Roughness"].default_value = 0.74
        grime_lib.dress(mat_cov, dust=0.14, smudge=0.25, breakup=0.20, seed=13.0)

        bm_b = bmesh.new()
        # Bottom cover, top cover, spine (-X), and recessed page block
        cov_t = 0.003
        def add_part(x0, x1, y0, y1, z0, z1, midx):
            vs = [bm_b.verts.new((x, y, z)) for z in (z0, z1) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
            for fverts in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]:
                f = bm_b.faces.new([vs[k] for k in fverts])
                f.material_index = midx

        add_part(-bw * 0.5, bw * 0.5, -bd * 0.5, bd * 0.5, 0.0, cov_t, 0)
        add_part(-bw * 0.5, bw * 0.5, -bd * 0.5, bd * 0.5, bh - cov_t, bh, 0)
        add_part(-bw * 0.5, -bw * 0.5 + cov_t + 0.002, -bd * 0.5, bd * 0.5, 0.0, bh, 0)
        add_part(-bw * 0.5 + cov_t, bw * 0.5 - 0.005, -bd * 0.5 + 0.005, bd * 0.5 - 0.005, cov_t, bh - cov_t, 1)

        bmesh.ops.rotate(bm_b, cent=(0, 0, 0), matrix=Matrix.Rotation(brot, 3, "Z"), verts=bm_b.verts)
        bmesh.ops.translate(bm_b, vec=(bx, by, bz0), verts=bm_b.verts)
        ob_b = _new_mesh_obj(bname, bm_b, col, mat_cov)
        ob_b.data.materials.append(mat_pages)


def _build_framed_art(col: bpy.types.Collection) -> None:
    """Build framed CC0 paintings on far wall (cma_1984.59.jpg) and left wall (cma_1972.47.jpg)."""
    mat_frame = bpy.data.materials.new(PREFIX + "WalnutFrame_Mat")
    mat_frame.use_nodes = True
    nt = mat_frame.node_tree
    bsdf_f = nt.nodes["Principled BSDF"]
    tc = nt.nodes.new("ShaderNodeTexCoord")
    td = nt.nodes.new("ShaderNodeTexImage")
    td.image = _load_image("oak_diff", "ph/oak_veneer_01/oak_veneer_01_Diffuse_2k.jpg", "sRGB")
    nt.links.new(tc.outputs["UV"], td.inputs["Vector"])
    tint = nt.nodes.new("ShaderNodeMix")
    tint.data_type = "RGBA"
    tint.blend_type = "MULTIPLY"
    tint.inputs["Factor"].default_value = 1.0
    nt.links.new(td.outputs["Color"], tint.inputs[6])
    tint.inputs[7].default_value = (0.34, 0.24, 0.16, 1.0)
    nt.links.new(tint.outputs[2], bsdf_f.inputs["Base Color"])
    bsdf_f.inputs["Roughness"].default_value = 0.42
    grime_lib.dress(mat_frame, dust=0.14, smudge=0.22, breakup=0.18, seed=19.0)

    mat_matboard = bpy.data.materials.new(PREFIX + "MatBoard_Mat")
    mat_matboard.use_nodes = True
    mat_matboard.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.86, 0.83, 0.77, 1.0)
    mat_matboard.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.82

    specs = [
        # (name, art_rel, center_xyz, yaw_rad, art_w, art_h, uv_crop)
        # cma_1984.59.jpg = 1166x893 (1.306), far wall y=-5.36 facing +Y
        ("Art_FarWall", "art/cma_1984.59.jpg", (-1.75, -5.365, 1.50), 0.0, 0.86, 0.658, (0.0, 0.0, 1.0, 1.0)),
        # cma_1972.47.jpg = 778x893; inner painting inside frame is UV [0.215..0.785, 0.180..0.815] (aspect ~0.781)
        ("Art_LeftWall", "art/cma_1972.47.jpg", (-3.565, -2.70, 1.52), -0.5 * math.pi, 0.50, 0.640, (0.215, 0.180, 0.785, 0.815)),
    ]

    for name, art_rel, center, yaw, aw, ah, (u0, v0, u1, v1) in specs:
        mat_art = bpy.data.materials.new(PREFIX + f"{name}_Mat")
        mat_art.use_nodes = True
        nt_a = mat_art.node_tree
        bsdf_a = nt_a.nodes["Principled BSDF"]
        bsdf_a.inputs["Roughness"].default_value = 0.58
        t_art = nt_a.nodes.new("ShaderNodeTexImage")
        t_art.image = _load_image(name + "_img", art_rel, "sRGB")
        t_art.extension = "CLIP"
        nt_a.links.new(t_art.outputs["Color"], bsdf_a.inputs["Base Color"])

        bm = bmesh.new()
        uv_l = bm.loops.layers.uv.verify()
        # Local coords: artwork plane faces +Y, X in [-tw/2, tw/2], Z in [-th/2, th/2], back at y=-0.028
        mat_b = 0.055
        fr_w = 0.038
        mw = aw + 2 * mat_mat_val(mat_b)
        mh = ah + 2 * mat_b
        fw = mw + 2 * fr_w
        fh = mh + 2 * fr_w

        # Canvas quad (facing +Y at y=0.0)
        vs_c = [
            bm.verts.new((-aw * 0.5, 0.0, -ah * 0.5)),
            bm.verts.new((+aw * 0.5, 0.0, -ah * 0.5)),
            bm.verts.new((+aw * 0.5, 0.0, +ah * 0.5)),
            bm.verts.new((-aw * 0.5, 0.0, +ah * 0.5)),
        ]
        fc = bm.faces.new(vs_c)
        fc.material_index = 2
        uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
        for lp, uv in zip(fc.loops, uvs):
            lp[uv_l].uv = uv

        # Matboard backing (slightly behind canvas at y=-0.004..0.003 around opening)
        def add_box(x0, x1, y0, y1, z0, z1, midx):
            vs = [bm.verts.new((x, y, z)) for z in (z0, z1) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
            for fverts in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]:
                f = bm.faces.new([vs[k] for k in fverts])
                f.material_index = midx
                for lp in f.loops:
                    lp[uv_l].uv = (lp.vert.co.x * 2.0, lp.vert.co.z * 2.0)

        add_box(-mw * 0.5, -aw * 0.5, -0.006, 0.005, -mh * 0.5, mh * 0.5, 1)
        add_box(aw * 0.5, mw * 0.5, -0.006, 0.005, -mh * 0.5, mh * 0.5, 1)
        add_box(-aw * 0.5, aw * 0.5, -0.006, 0.005, -mh * 0.5, -ah * 0.5, 1)
        add_box(-aw * 0.5, aw * 0.5, -0.006, 0.005, ah * 0.5, mh * 0.5, 1)

        # Walnut wood frame bars (y=-0.028..+0.022)
        add_box(-fw * 0.5, -mw * 0.5, -0.028, 0.022, -fh * 0.5, fh * 0.5, 0)
        add_box(mw * 0.5, fw * 0.5, -0.028, 0.022, -fh * 0.5, fh * 0.5, 0)
        add_box(-mw * 0.5, mw * 0.5, -0.028, 0.022, -fh * 0.5, -mh * 0.5, 0)
        add_box(-mw * 0.5, mw * 0.5, -0.028, 0.022, mh * 0.5, fh * 0.5, 0)
        # Backing board
        add_box(-mw * 0.5, mw * 0.5, -0.028, -0.008, -mh * 0.5, mh * 0.5, 0)

        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(yaw, 3, "Z"), verts=bm.verts)
        bmesh.ops.translate(bm, vec=center, verts=bm.verts)

        ob = _new_mesh_obj(name, bm, col, mat_frame)
        ob.data.materials.append(mat_matboard)
        ob.data.materials.append(mat_art)


def mat_mat_val(v: float) -> float:
    return v


def _build_curtains(col: bpy.types.Collection) -> None:
    """Build brushed-bronze curtain rod + semi-translucent pleated linen curtains flanking WIN_LEFT."""
    WL = L.WIN_LEFT
    wx0 = WL["x"] - WL["w"] * 0.5  # -3.075
    wx1 = WL["x"] + WL["w"] * 0.5  # -1.325
    rod_y = -0.235
    rod_z = 2.22

    # 1. Curtain Rod, Finials & Wall Brackets
    mat_rod = bpy.data.materials.new(PREFIX + "CurtainRod_Mat")
    mat_rod.use_nodes = True
    bsdf_r = mat_rod.node_tree.nodes["Principled BSDF"]
    bsdf_r.inputs["Base Color"].default_value = (0.14, 0.12, 0.10, 1.0)
    bsdf_r.inputs["Metallic"].default_value = 0.85
    bsdf_r.inputs["Roughness"].default_value = 0.34
    grime_lib.dress(mat_rod, dust=0.14, smudge=0.22, breakup=0.15, seed=29.0)

    bm_rod = bmesh.new()
    rod_x0, rod_x1 = wx0 - 0.36, wx1 + 0.36
    # Horizontal cylinder along X
    bmesh.ops.create_cone(bm_rod, cap_ends=True, cap_tris=False, segments=20, radius1=0.011, radius2=0.011, depth=rod_x1 - rod_x0)
    bmesh.ops.rotate(bm_rod, cent=(0, 0, 0), matrix=Matrix.Rotation(0.5 * math.pi, 3, "Y"), verts=bm_rod.verts)
    bmesh.ops.translate(bm_rod, vec=(0.5 * (rod_x0 + rod_x1), rod_y, rod_z), verts=bm_rod.verts)

    # Finials + Wall brackets (touching y=-0.165, inside ROOM y1=-0.16)
    for fx in (rod_x0 - 0.015, rod_x1 + 0.015):
        ret = bmesh.ops.create_uvsphere(bm_rod, u_segments=16, v_segments=10, radius=0.020)
        bmesh.ops.translate(bm_rod, vec=(fx, rod_y, rod_z), verts=ret["verts"])
    for bx in (wx0 - 0.24, WL["x"], wx1 + 0.24):
        ret = bmesh.ops.create_cube(bm_rod, size=1.0)
        bmesh.ops.scale(bm_rod, vec=(0.024, 0.070, 0.028), verts=ret["verts"])
        bmesh.ops.translate(bm_rod, vec=(bx, -0.200, rod_z), verts=ret["verts"])
    _new_mesh_obj("CurtainRod", bm_rod, col, mat_rod, smooth=True)

    # 2. Semi-Translucent Pleated Linen Panels
    mat_curt = bpy.data.materials.new(PREFIX + "LinenCurtain_Mat")
    mat_curt.use_nodes = True
    nt = mat_curt.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    mix_sh = nt.nodes.new("ShaderNodeMixShader")
    mix_sh.inputs["Fac"].default_value = 0.28  # soft backlit sunlight translucency
    nt.links.new(mix_sh.outputs["Shader"], out.inputs["Surface"])

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Sheen Weight"].default_value = 0.45
    bsdf.inputs["Roughness"].default_value = 0.86

    trans = nt.nodes.new("ShaderNodeBsdfTranslucent")
    nt.links.new(bsdf.outputs["BSDF"], mix_sh.inputs[1])
    nt.links.new(trans.outputs["BSDF"], mix_sh.inputs[2])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (6.0, 12.0, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    td = nt.nodes.new("ShaderNodeTexImage")
    td.image = _load_image("rough_linen_diff", "ph/rough_linen/rough_linen_Diffuse_2k.jpg", "sRGB")
    nt.links.new(mp.outputs["Vector"], td.inputs["Vector"])

    tint = nt.nodes.new("ShaderNodeMix")
    tint.data_type = "RGBA"
    tint.blend_type = "MULTIPLY"
    tint.inputs["Factor"].default_value = 1.0
    nt.links.new(td.outputs["Color"], tint.inputs[6])
    tint.inputs[7].default_value = (0.86, 0.82, 0.74, 1.0)
    nt.links.new(tint.outputs[2], bsdf.inputs["Base Color"])
    nt.links.new(tint.outputs[2], trans.inputs["Color"])

    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = _load_image("rough_linen_nor", "ph/rough_linen/rough_linen_nor_gl_2k.jpg", "Non-Color")
    nt.links.new(mp.outputs["Vector"], tn.inputs["Vector"])
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.45
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(nm.outputs["Normal"], trans.inputs["Normal"])

    bm_c = bmesh.new()
    uv_l = bm_c.loops.layers.uv.verify()
    panels = [
        (wx0 - 0.28, wx0 + 0.14),   # Left curtain panel
        (wx1 - 0.14, wx1 + 0.28),   # Right curtain panel
    ]
    nx_p, nz_p = 32, 24
    z_bot, z_top = 0.018, rod_z - 0.012
    for px0, px1 in panels:
        grid = []
        for iz in range(nz_p + 1):
            v_f = iz / nz_p
            z = z_bot + (z_top - z_bot) * v_f
            # Pleats tighten slightly near top rings and drape gently at bottom
            amp = 0.026 + 0.008 * (1.0 - v_f)
            row = []
            for ix in range(nx_p + 1):
                u_f = ix / nx_p
                x = px0 + (px1 - px0) * u_f
                y = rod_y + amp * math.sin(u_f * 5.0 * math.pi * 2.0) + 0.006 * math.sin(v_f * math.pi)
                row.append(bm_c.verts.new((x, y, z)))
            grid.append(row)
        for iz in range(nz_p):
            for ix in range(nx_p):
                f = bm_c.faces.new([grid[iz][ix], grid[iz][ix + 1], grid[iz + 1][ix + 1], grid[iz + 1][ix]])
                f.smooth = True
                for lp in f.loops:
                    lp[uv_l].uv = ((lp.vert.co.x - px0) / (px1 - px0), (lp.vert.co.z - z_bot) / (z_top - z_bot))

    ob_curt = _new_mesh_obj("LinenCurtains", bm_c, col, mat_curt, smooth=True)
    solid = ob_curt.modifiers.new("Solidify", "SOLIDIFY")
    solid.thickness = 0.003


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    col = bpy.data.collections.new("LIVING")
    sc.collection.children.link(col)

    # 1. Medallion Rug (z=0.0..0.011)
    _build_rug(col)

    # 2. Armchair at layout.ARMCHAIR (-1.75, -4.15, facing ~+22 deg toward table/WIN_LEFT)
    armchair_objs = _append_ph_asset("assets/ph/ArmChair_01/ArmChair_01_2k.blend", "Armchair", col)
    _place_group(
        armchair_objs,
        target_xy=(L.ARMCHAIR["x"], L.ARMCHAIR["y"]),
        rot_z_rad=math.radians(180.0 + 22.0),
        scale=1.0,
        rest_z=0.0,
    )
    _dress_object_materials(armchair_objs, dust=0.16, smudge=0.28, breakup=0.18, seed=1.0)

    # 3. Sofa at layout.SOFA (-3.05, -2.70, along x0 wall facing +X)
    sofa_objs = _append_ph_asset("assets/ph/sofa_02/sofa_02_2k.blend", "Sofa", col)
    _place_group(
        sofa_objs,
        target_xy=(L.SOFA["x"], L.SOFA["y"]),
        rot_z_rad=math.radians(180.0 + L.SOFA["face_deg"]),
        scale=1.0,
        rest_z=0.0,
        min_x_clamp=L.ROOM["x0"] + 0.025,
    )
    _dress_object_materials(sofa_objs, dust=0.14, smudge=0.26, breakup=0.16, seed=5.0)

    # 4. Coffee Table at layout.COFFEE_TABLE (-1.85, -2.85, resting on rug z=0.011)
    table_objs = _append_ph_asset("assets/ph/coffee_table_round_01/coffee_table_round_01_2k.blend", "CoffeeTable", col)
    _place_group(
        table_objs,
        target_xy=(L.COFFEE_TABLE["x"], L.COFFEE_TABLE["y"]),
        rot_z_rad=0.35,
        scale=0.85,
        rest_z=L.RUG["z"],
    )
    _dress_object_materials(table_objs, dust=0.16, smudge=0.30, breakup=0.20, seed=9.0)

    # Measure exact tabletop surface height at center (within r < 0.28)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    top_zs = []
    for o in table_objs:
        if o.type == "MESH":
            eo = o.evaluated_get(dg)
            me = eo.to_mesh()
            for v in me.vertices:
                wp = eo.matrix_world @ v.co
                if math.hypot(wp.x - L.COFFEE_TABLE["x"], wp.y - L.COFFEE_TABLE["y"]) < 0.28 and wp.z > 0.30:
                    top_zs.append(wp.z)
            eo.to_mesh_clear()
    top_zs.sort()
    table_top_z = top_zs[len(top_zs) // 2] if top_zs else 0.375

    # 5. Brass Vase + Coaster + Coffee Mug + 2 Stacked Books on Coffee Table
    vase_objs = _append_ph_asset("assets/ph/brass_vase_01/brass_vase_01_2k.blend", "BrassVase", col)
    _place_group(
        vase_objs,
        target_xy=(L.COFFEE_TABLE["x"] - 0.14, L.COFFEE_TABLE["y"] - 0.08),
        rot_z_rad=0.4,
        scale=0.45,
        rest_z=table_top_z,
    )
    _dress_object_materials(vase_objs, dust=0.14, smudge=0.28, breakup=0.18, seed=13.0)
    _build_table_props(col, (L.COFFEE_TABLE["x"], L.COFFEE_TABLE["y"]), table_top_z)

    # 6. Potted Plant near WIN_LEFT corner (-3.15, -0.75, z=0.0)
    plant_objs = _append_ph_asset("assets/ph/potted_plant_01/potted_plant_01_2k.blend", "PottedPlant", col)
    # Anchor using the pot object so pebbles below z=0 don't lift the pot off the floor
    pot_objs = [o for o in plant_objs if "pot" in o.name.lower()]
    pot_lo, _ = _eval_bounds(pot_objs or plant_objs)
    plant_lo, plant_hi = _eval_bounds(plant_objs)
    cx = 0.5 * (pot_lo.x + plant_hi.x)
    cy = 0.5 * (pot_lo.y + plant_hi.y)
    dx = -3.15 - cx
    dy = -0.75 - cy
    dz = -pot_lo.z
    if (plant_lo.x + dx) < (L.ROOM["x0"] + 0.03):
        dx += (L.ROOM["x0"] + 0.03) - (plant_lo.x + dx)
    if (plant_hi.y + dy) > (L.ROOM["y1"] - 0.06):
        dy -= (plant_hi.y + dy) - (L.ROOM["y1"] - 0.06)
    for o in plant_objs:
        if o.parent is None:
            o.location = (o.location.x + dx, o.location.y + dy, o.location.z + dz)
        if "pebbles" in o.name.lower():
            peb_lo, _ = _eval_bounds([o])
            if peb_lo.z < 0.002:
                o.location.z += 0.003 - peb_lo.z
    _dress_object_materials(plant_objs, dust=0.14, smudge=0.22, breakup=0.16, seed=17.0)

    # 7. Ceiling Lamp mounted to ceiling z=2.60 over coffee table (OFF, zero light!)
    lamp_objs = _append_ph_asset("assets/ph/modern_ceiling_lamp_01/modern_ceiling_lamp_01_2k.blend", "CeilingLamp", col)
    _place_group(
        lamp_objs,
        target_xy=(L.COFFEE_TABLE["x"], L.COFFEE_TABLE["y"]),
        rot_z_rad=0.0,
        scale=0.85,
        rest_z=None,
        top_z=L.ROOM["ceil"],
    )
    _dress_object_materials(lamp_objs, dust=0.12, smudge=0.22, breakup=0.14, seed=21.0, force_no_emission=True)

    # 8. Coir Doormat, Framed CC0 Art & Linen Curtains
    _build_doormat(col)
    _build_framed_art(col)
    _build_curtains(col)

    # Localize everything & strip any leftover Library datablocks from libraries.load
    bpy.ops.object.make_local(type="ALL")
    for kind in ("objects", "meshes", "materials", "images", "node_groups", "curves", "collections"):
        for x in getattr(bpy.data, kind, ()):
            if getattr(x, "library", None) is not None:
                x.make_local()
    bpy.ops.outliner.orphans_purge(do_local_ids=True, do_linked_ids=True, do_recursive=True)
    for lib in list(bpy.data.libraries):
        bpy.data.libraries.remove(lib)

    _fix_image_paths_and_colorspace()

    # Prefix any remaining datablocks cleanly (images/node_groups from PH blends)
    for kind in ("images", "node_groups"):
        for x in getattr(bpy.data, kind, ()):
            if not x.name.startswith(PREFIX) and not (kind == "images" and x.source in ("VIEWER", "GENERATED")):
                x.name = PREFIX + x.name

    assert len(bpy.data.libraries) == 0, f"Expected 0 linked libraries, got {[l.filepath for l in bpy.data.libraries]}"

    OUT_BLEND.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT_BLEND.with_suffix(".tmp.blend")
    bpy.ops.wm.save_as_mainfile(filepath=str(tmp), compress=True, relative_remap=True)
    os.replace(tmp, OUT_BLEND)
    print(f"Saved {OUT_BLEND} ({OUT_BLEND.stat().st_size / 1e6:.2f} MB, {len(col.all_objects)} objects)")
    return 0


if __name__ == "__main__":
    os._exit(main())
