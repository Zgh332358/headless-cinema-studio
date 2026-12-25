"""Build publish/TREES_YARD.blend atomically:
  - Hero Maple Tree (HERO_TREE) + Secondary Tree (TREE2) with procedural multi-level branching
    bark_brown_02 trunks/limbs/twigs & instanced LeafSet024_2K leaf clusters (dappled shadows + wind sway).
  - Weathered timber perimeter fence (FENCE) with posts/rails/kickboard/planks + grime_lib.
  - Localized Poly Haven patio set, watering can, ferns, potted plant, plus LeafSet010_2K shrubs
    along BED_LEFT & BED_PATIO (keeping WALK_OUT completely clear).
  - Distant treeline silhouettes outside the fence (within TREES_YARD area_bounds).

Usage:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python work\\TREES_YARD\\build.py
"""
from __future__ import annotations

import math
import os
import random
import shutil
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "core"))
sys.path.insert(0, str(ROOT / "tools"))

import ground  # noqa: E402
import grime_lib  # noqa: E402
import layout as L  # noqa: E402
import wind  # noqa: E402

PREFIX = "TREES_YARD_"
PUB_PATH = ROOT / "publish" / "TREES_YARD.blend"
WORK_DIR = ROOT / "work" / "TREES_YARD"


def _load_img(rel_under_assets: str, name: str, non_color: bool = False) -> bpy.types.Image:
    abs_path = ROOT / "assets" / rel_under_assets
    if not abs_path.is_file():
        raise FileNotFoundError(f"Missing texture: {abs_path}")
    img = bpy.data.images.load(str(abs_path), check_existing=False)
    img.name = PREFIX + name
    img.filepath = f"//../assets/{rel_under_assets.replace(os.sep, '/')}"
    img.colorspace_settings.name = "Non-Color" if non_color else "sRGB"
    return img


def _write_keys(id_, data_path: str, frames: list[int], cols: list[tuple[float, ...]]) -> None:
    """Write linear keyframes compatible with Blender 5.x slotted actions."""
    ad = id_.animation_data or id_.animation_data_create()
    act = ad.action or bpy.data.actions.new(PREFIX + id_.name + "_action")
    ad.action = act
    if hasattr(act, "slots") and hasattr(act, "layers"):
        if not ad.action_slot:
            ad.action_slot = act.slots.new(id_.id_type, id_.name)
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


def _make_pbr_material(
    name: str,
    diff_rel: str,
    nor_rel: str,
    rgh_rel: str,
    ao_rel: str | None = None,
    uv_scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
    nor_strength: float = 0.9,
    grime_cfg: tuple[float, float, float, float] | None = None,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + name)
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    N, K = nt.nodes, nt.links
    N.clear()

    out = N.new("ShaderNodeOutputMaterial")
    out.location = (700, 0)
    bsdf = N.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (420, 0)
    K.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = N.new("ShaderNodeTexCoord")
    tc.location = (-800, 0)
    mp = N.new("ShaderNodeMapping")
    mp.location = (-600, 0)
    mp.inputs["Scale"].default_value = uv_scale
    K.new(tc.outputs["UV"], mp.inputs["Vector"])

    def tex(rel: str, tag: str, nc: bool, y: int):
        nd = N.new("ShaderNodeTexImage")
        nd.image = _load_img(rel, f"{name}_{tag}", non_color=nc)
        nd.location = (-360, y)
        K.new(mp.outputs["Vector"], nd.inputs["Vector"])
        return nd

    c_nd = tex(diff_rel, "diff", False, 240)
    r_nd = tex(rgh_rel, "rgh", True, -20)
    n_nd = tex(nor_rel, "nor", True, -280)

    if ao_rel:
        ao_nd = tex(ao_rel, "ao", True, 500)
        mult = N.new("ShaderNodeMix")
        mult.data_type = "RGBA"
        mult.blend_type = "MULTIPLY"
        mult.location = (60, 240)
        mult.inputs["Factor"].default_value = 0.45
        K.new(c_nd.outputs["Color"], mult.inputs[6])
        K.new(ao_nd.outputs["Color"], mult.inputs[7])
        K.new(mult.outputs[2], bsdf.inputs["Base Color"])
    else:
        K.new(c_nd.outputs["Color"], bsdf.inputs["Base Color"])

    K.new(r_nd.outputs["Color"], bsdf.inputs["Roughness"])

    nmap = N.new("ShaderNodeNormalMap")
    nmap.location = (60, -280)
    nmap.inputs["Strength"].default_value = nor_strength
    K.new(n_nd.outputs["Color"], nmap.inputs["Color"])
    K.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if grime_cfg:
        dust, smudge, breakup, seed = grime_cfg
        grime_lib.dress(mat, dust=dust, smudge=smudge, breakup=breakup, seed=seed)
    return mat


def _build_leaf_material(
    name: str,
    folder_rel: str,
    prefix_file: str,
    hue_range: tuple[float, float] = (0.485, 0.518),
    val_range: tuple[float, float] = (0.72, 1.02),
    translucent_fac: float = 0.28,
    alpha_thresh: float = 0.45,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + name)
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    N, K = nt.nodes, nt.links
    N.clear()

    out = N.new("ShaderNodeOutputMaterial")
    out.location = (920, 0)

    mix_sh = N.new("ShaderNodeMixShader")
    mix_sh.location = (700, 0)
    mix_sh.inputs["Fac"].default_value = translucent_fac
    K.new(mix_sh.outputs["Shader"], out.inputs["Surface"])

    bsdf = N.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (380, 120)
    bsdf.inputs["Specular IOR Level"].default_value = 0.40
    K.new(bsdf.outputs["BSDF"], mix_sh.inputs[1])

    transl = N.new("ShaderNodeBsdfTranslucent")
    transl.location = (380, -200)
    K.new(transl.outputs["BSDF"], mix_sh.inputs[2])

    uv = N.new("ShaderNodeTexCoord")
    uv.location = (-860, 0)
    obj_info = N.new("ShaderNodeObjectInfo")
    obj_info.location = (-860, 340)

    def img(suffix: str, tag: str, nc: bool, y: int):
        nd = N.new("ShaderNodeTexImage")
        nd.image = _load_img(f"{folder_rel}/{prefix_file}_{suffix}", f"{name}_{tag}", non_color=nc)
        nd.location = (-560, y)
        K.new(uv.outputs["UV"], nd.inputs["Vector"])
        return nd

    c_nd = img("Color.jpg", "col", False, 240)
    r_nd = img("Roughness.jpg", "rgh", True, -20)
    n_nd = img("NormalGL.jpg", "nor", True, -280)
    a_nd = img("Opacity.jpg", "opa", True, -540)

    hue_map = N.new("ShaderNodeMapRange")
    hue_map.location = (-540, 480)
    hue_map.inputs["To Min"].default_value = hue_range[0]
    hue_map.inputs["To Max"].default_value = hue_range[1]
    K.new(obj_info.outputs["Random"], hue_map.inputs["Value"])

    val_map = N.new("ShaderNodeMapRange")
    val_map.location = (-540, 300)
    val_map.inputs["To Min"].default_value = val_range[0]
    val_map.inputs["To Max"].default_value = val_range[1]
    K.new(obj_info.outputs["Random"], val_map.inputs["Value"])

    hsv = N.new("ShaderNodeHueSaturation")
    hsv.location = (-200, 260)
    hsv.inputs["Saturation"].default_value = 0.88
    K.new(hue_map.outputs["Result"], hsv.inputs["Hue"])
    K.new(val_map.outputs["Result"], hsv.inputs["Value"])
    K.new(c_nd.outputs["Color"], hsv.inputs["Color"])

    K.new(hsv.outputs["Color"], bsdf.inputs["Base Color"])

    # Warm yellow-green backlit translucent glow
    tr_tint = N.new("ShaderNodeMix")
    tr_tint.data_type = "RGBA"
    tr_tint.blend_type = "MULTIPLY"
    tr_tint.location = (100, -180)
    tr_tint.inputs["Factor"].default_value = 1.0
    tr_tint.inputs[7].default_value = (1.18, 1.22, 0.72, 1.0)
    K.new(hsv.outputs["Color"], tr_tint.inputs[6])
    K.new(tr_tint.outputs[2], transl.inputs["Color"])

    r_map = N.new("ShaderNodeMapRange")
    r_map.location = (-180, -20)
    r_map.inputs["To Min"].default_value = 0.36
    r_map.inputs["To Max"].default_value = 0.68
    K.new(r_nd.outputs["Color"], r_map.inputs["Value"])
    K.new(r_map.outputs["Result"], bsdf.inputs["Roughness"])

    nmap = N.new("ShaderNodeNormalMap")
    nmap.location = (-160, -280)
    nmap.inputs["Strength"].default_value = 0.75
    K.new(n_nd.outputs["Color"], nmap.inputs["Color"])
    K.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    a_cut = N.new("ShaderNodeMath")
    a_cut.operation = "GREATER_THAN"
    a_cut.location = (-160, -540)
    a_cut.inputs[1].default_value = alpha_thresh
    K.new(a_nd.outputs["Color"], a_cut.inputs[0])
    K.new(a_cut.outputs["Value"], bsdf.inputs["Alpha"])

    # Preserve cutout on translucent branch too via MixShader/Principled Alpha?
    # Note: Transparent BSDF outside alpha prevents opaque translucent shadows on empty card corners!
    transp = N.new("ShaderNodeBsdfTransparent")
    transp.location = (700, -220)
    alpha_mix = N.new("ShaderNodeMixShader")
    alpha_mix.location = (860, 0)
    K.new(a_cut.outputs["Value"], alpha_mix.inputs["Fac"])
    K.new(transp.outputs["BSDF"], alpha_mix.inputs[1])
    K.new(mix_sh.outputs["Shader"], alpha_mix.inputs[2])
    K.new(alpha_mix.outputs["Shader"], out.inputs["Surface"])

    return mat


# ---------------------------------------------------------------------------
# 1. Procedural Multi-Level Branching Trees + Instanced Leaf Clusters
# ---------------------------------------------------------------------------

def _sweep_branch(
    bm: bmesh.types.BMesh,
    uv_layer,
    pts: list[Vector],
    radii: list[float],
    n_sides: int,
) -> None:
    """Sweep a smooth tapered tubular branch along polyline pts with seamless cylindrical UVs."""
    rings = []
    arc = 0.0
    prev_dir = (pts[1] - pts[0]).normalized()
    up_ref = Vector((1.0, 0.0, 0.0)) if abs(prev_dir.z) > 0.85 else Vector((0.0, 0.0, 1.0))
    u_ax = prev_dir.cross(up_ref).normalized()
    v_ax = prev_dir.cross(u_ax).normalized()

    for idx, (pt, rad) in enumerate(zip(pts, radii)):
        if idx > 0:
            arc += (pt - pts[idx - 1]).length
        if idx < len(pts) - 1:
            t_dir = (pts[idx + 1] - pts[idx]).normalized()
        else:
            t_dir = (pts[idx] - pts[idx - 1]).normalized()
        # Parallel transport frame
        rot_q = prev_dir.rotation_difference(t_dir)
        u_ax = (rot_q @ u_ax).normalized()
        v_ax = t_dir.cross(u_ax).normalized()
        prev_dir = t_dir

        ring = []
        for s in range(n_sides):
            ang = math.tau * s / n_sides
            offset = (u_ax * math.cos(ang) + v_ax * math.sin(ang)) * rad
            ring.append(bm.verts.new(pt + offset))
        rings.append((ring, arc))

    for r_idx in range(len(rings) - 1):
        r0, a0 = rings[r_idx]
        r1, a1 = rings[r_idx + 1]
        for s in range(n_sides):
            s_next = (s + 1) % n_sides
            f = bm.faces.new((r0[s], r0[s_next], r1[s_next], r1[s]))
            f.smooth = True
            u0, u1 = (s / n_sides) * 2.0, ((s + 1) / n_sides) * 2.0
            v0, v1 = a0 / 0.85, a1 / 0.85
            uvs = ((u0, v0), (u1, v0), (u1, v1), (u0, v1))
            for lp, uv_val in zip(f.loops, uvs):
                lp[uv_layer].uv = uv_val

    # Cap tip cleanly
    tip_ring, _ = rings[-1]
    if len(tip_ring) >= 3:
        bm.faces.new(tip_ring).smooth = True


def _generate_tree_geometry(
    bm: bmesh.types.BMesh,
    uv_layer,
    base_pos: Vector,
    height: float,
    base_radius: float,
    seed: int,
    canopy_pts: list[tuple[Vector, Vector, float]],
) -> None:
    rng = random.Random(seed)
    trunk_h = height * 0.44

    # Main trunk + upper leader
    trunk_pts = []
    trunk_rads = []
    n_t = 9
    drift = Vector((rng.uniform(-0.18, 0.18), rng.uniform(-0.18, 0.18), 0.0))
    for i in range(n_t + 1):
        f = i / n_t
        z = base_pos.z + trunk_h * f
        wobble = Vector((math.sin(f * 3.1 + seed) * 0.08, math.cos(f * 2.7 + seed) * 0.08, 0.0)) * f
        p = Vector((base_pos.x, base_pos.y, z)) + drift * f + wobble
        flare = 1.38 if i == 0 else (1.12 if i == 1 else 1.0)
        r = base_radius * flare * (1.0 - 0.56 * (f ** 0.85))
        trunk_pts.append(p)
        trunk_rads.append(r)
    _sweep_branch(bm, uv_layer, trunk_pts, trunk_rads, 10)

    def spawn_twigs(parent_pts: list[Vector], parent_rads: list[float], depth: int, max_depth: int, b_seed: int):
        brng = random.Random(b_seed)
        n_child = 5 if depth == 1 else (4 if depth == 2 else 3)
        start_idx = max(1, len(parent_pts) // 3)
        for c in range(n_child):
            frac = start_idx / (len(parent_pts) - 1) + (1.0 - start_idx / (len(parent_pts) - 1)) * ((c + 0.35) / n_child)
            idx_p = min(len(parent_pts) - 2, int(frac * (len(parent_pts) - 1)))
            p0 = parent_pts[idx_p].lerp(parent_pts[idx_p + 1], 0.4)
            r0 = parent_rads[idx_p] * (0.72 if depth == 1 else 0.78)
            p_dir = (parent_pts[min(len(parent_pts) - 1, idx_p + 1)] - parent_pts[idx_p]).normalized()

            az = (c / n_child) * math.tau + brng.uniform(-0.45, 0.45) + depth * 0.9
            if depth == 1:
                # Primary scaffold limbs spread outward and upward
                tilt = brng.uniform(0.45, 0.95)
                b_dir = Vector((math.cos(az) * math.sin(tilt), math.sin(az) * math.sin(tilt), math.cos(tilt))).normalized()
                b_len = height * brng.uniform(0.34, 0.48)
                n_seg, sides = 6, 6
            elif depth == 2:
                # Secondary limbs branch outward with upward sweep
                perp = Vector((math.cos(az), math.sin(az), brng.uniform(0.18, 0.65))).normalized()
                b_dir = (p_dir * 0.48 + perp * 0.68).normalized()
                b_len = height * brng.uniform(0.18, 0.27)
                n_seg, sides = 5, 5
            else:
                # Fine twigs
                perp = Vector((math.cos(az), math.sin(az), brng.uniform(-0.12, 0.55))).normalized()
                b_dir = (p_dir * 0.52 + perp * 0.62).normalized()
                b_len = height * brng.uniform(0.08, 0.14)
                n_seg, sides = 3, 4

            pts = [p0]
            rads = [r0]
            cur_p = p0.copy()
            cur_d = b_dir.copy()
            for s in range(1, n_seg + 1):
                sf = s / n_seg
                # Gentle upward phototropism + organic curl
                cur_d = (cur_d + Vector((brng.uniform(-0.12, 0.12), brng.uniform(-0.12, 0.12), 0.10))).normalized()
                cur_p = cur_p + cur_d * (b_len / n_seg)
                pts.append(cur_p.copy())
                rads.append(max(0.008, r0 * (1.0 - 0.72 * sf)))
            _sweep_branch(bm, uv_layer, pts, rads, sides)

            if depth >= 2:
                # Place leaf cluster anchors around outer portion of secondary & tertiary branches
                # Leave natural dappled skyholes by skipping ~20% randomly
                n_clusters = 4 if depth == 2 else 5
                for k in range(n_clusters):
                    if brng.random() < 0.18:
                        continue
                    t_c = 0.45 + 0.55 * (k / max(1, n_clusters - 1))
                    pi = min(len(pts) - 2, int(t_c * (len(pts) - 1)))
                    cp = pts[pi].lerp(pts[pi + 1], brng.uniform(0.0, 1.0))
                    cp += Vector((brng.uniform(-0.28, 0.28), brng.uniform(-0.28, 0.28), brng.uniform(-0.14, 0.26)))
                    h_norm = max(0.0, min(1.0, (cp.z - base_pos.z) / height))
                    canopy_pts.append((cp, cur_d.copy(), h_norm))

            if depth < max_depth:
                spawn_twigs(pts, rads, depth + 1, max_depth, b_seed + c * 97 + depth * 13)

    # Crown leader + primary limbs
    leader_pts = [trunk_pts[-1]]
    leader_rads = [trunk_rads[-1] * 0.85]
    cur = trunk_pts[-1].copy()
    ldir = Vector((rng.uniform(-0.08, 0.08), rng.uniform(-0.08, 0.08), 1.0)).normalized()
    rem_h = height * 0.42
    for s in range(1, 6):
        sf = s / 5.0
        ldir = (ldir + Vector((rng.uniform(-0.15, 0.15), rng.uniform(-0.15, 0.15), 0.35))).normalized()
        cur = cur + ldir * (rem_h / 5.0)
        leader_pts.append(cur.copy())
        leader_rads.append(max(0.018, leader_rads[0] * (1.0 - 0.78 * sf)))
    _sweep_branch(bm, uv_layer, leader_pts, leader_rads, 6)

    spawn_twigs(trunk_pts, trunk_rads, 1, 3, seed + 101)
    spawn_twigs(leader_pts, leader_rads, 2, 3, seed + 303)


def build_leaf_cluster_prototypes(parent_col: bpy.types.Collection, mat_leaf: bpy.types.Material) -> bpy.types.Collection:
    c_col = bpy.data.collections.new(PREFIX + "leaf_clusters")
    parent_col.children.link(c_col)
    c_col.hide_render = True
    c_col.hide_viewport = True

    cells = [(i, j) for j in range(3) for i in range(3)]
    for idx in range(6):
        rng = random.Random(400 + idx * 29)
        bm = bmesh.new()
        uv_layer = bm.loops.layers.uv.new("UVMap")
        n_leaves = rng.randint(13, 16)
        for k in range(n_leaves):
            ci, cj = cells[(idx * 3 + k) % len(cells)]
            u0, u1 = ci / 3.0 + 0.015, (ci + 1) / 3.0 - 0.015
            v0, v1 = cj / 3.0 + 0.015, (cj + 1) / 3.0 - 0.015

            pos = Vector((rng.uniform(-0.24, 0.24), rng.uniform(-0.24, 0.24), rng.uniform(-0.16, 0.20)))
            rot = Euler((rng.uniform(-0.95, 0.95), rng.uniform(-0.85, 0.85), rng.uniform(0.0, math.tau)), "XYZ").to_matrix()
            lw = rng.uniform(0.075, 0.115)
            ll = rng.uniform(0.115, 0.165)
            cup = rng.uniform(-0.018, 0.018)

            # 4-quad cupped leaf card
            grid = []
            for jj in range(3):
                ly = -ll * 0.5 + ll * (jj / 2.0)
                row = []
                for ii in range(3):
                    lx = -lw * 0.5 + lw * (ii / 2.0)
                    lz = cup * ((ii - 1) ** 2 + 0.4 * (jj - 1) ** 2)
                    p = pos + rot @ Vector((lx, ly, lz))
                    row.append(bm.verts.new(p))
                grid.append(row)
            for jj in range(2):
                for ii in range(2):
                    f = bm.faces.new((grid[jj][ii], grid[jj][ii + 1], grid[jj + 1][ii + 1], grid[jj + 1][ii]))
                    f.smooth = True
                    uv_coords = (
                        (u0 + (u1 - u0) * (ii / 2.0), v0 + (v1 - v0) * (jj / 2.0)),
                        (u0 + (u1 - u0) * ((ii + 1) / 2.0), v0 + (v1 - v0) * (jj / 2.0)),
                        (u0 + (u1 - u0) * ((ii + 1) / 2.0), v0 + (v1 - v0) * ((jj + 1) / 2.0)),
                        (u0 + (u1 - u0) * (ii / 2.0), v0 + (v1 - v0) * ((jj + 1) / 2.0)),
                    )
                    for lp, uvc in zip(f.loops, uv_coords):
                        lp[uv_layer].uv = uvc

        me = bpy.data.meshes.new(f"{PREFIX}leaf_cluster_{idx:02d}")
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mat_leaf)
        ob = bpy.data.objects.new(f"{PREFIX}leaf_cluster_{idx:02d}", me)
        c_col.objects.link(ob)

    return c_col


def build_hero_and_secondary_trees(col: bpy.types.Collection) -> None:
    mat_bark = _make_pbr_material(
        "mat_bark",
        "ph/bark_brown_02/bark_brown_02_Diffuse_2k.jpg",
        "ph/bark_brown_02/bark_brown_02_nor_gl_2k.jpg",
        "ph/bark_brown_02/bark_brown_02_Rough_2k.jpg",
        uv_scale=(1.0, 1.0, 1.0),
        nor_strength=1.0,
        grime_cfg=(0.14, 0.35, 0.32, 5.0),
    )
    mat_leaf = _build_leaf_material(
        "mat_tree_leaf",
        "acg/LeafSet024_2K",
        "LeafSet024_2K-JPG",
        hue_range=(0.480, 0.522),
        val_range=(0.68, 1.04),
        translucent_fac=0.28,
        alpha_thresh=0.40,
    )

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    canopy_pts: list[tuple[Vector, Vector, float]] = []

    ht = L.HERO_TREE
    hz = float(ground.z(ht["x"], ht["y"])) - 0.14
    _generate_tree_geometry(bm, uv_layer, Vector((ht["x"], ht["y"], hz)), ht["h"], 0.27, seed=71, canopy_pts=canopy_pts)

    t2 = L.TREE2
    t2z = float(ground.z(t2["x"], t2["y"])) - 0.14
    _generate_tree_geometry(bm, uv_layer, Vector((t2["x"], t2["y"], t2z)), t2["h"], 0.19, seed=139, canopy_pts=canopy_pts)

    me_trees = bpy.data.meshes.new(PREFIX + "trees")
    bm.to_mesh(me_trees)
    bm.free()
    me_trees.materials.append(mat_bark)
    ob_trees = bpy.data.objects.new(PREFIX + "trees", me_trees)
    col.objects.link(ob_trees)

    # Canopy point-emitter mesh
    me_pts = bpy.data.meshes.new(PREFIX + "canopy")
    verts = [p for p, _, _ in canopy_pts]
    me_pts.from_pydata(verts, [], [])
    a_h = me_pts.attributes.new("h_norm", "FLOAT", "POINT")
    a_h.data.foreach_set("value", [h for _, _, h in canopy_pts])

    ob_canopy = bpy.data.objects.new(PREFIX + "canopy", me_pts)
    col.objects.link(ob_canopy)

    cluster_col = build_leaf_cluster_prototypes(col, mat_leaf)

    # Geometry Nodes canopy instancing + keyframed wind sway (NO Simulation Zones)
    ng = bpy.data.node_groups.new(PREFIX + "gn_canopy", "GeometryNodeTree")
    N, K, I = ng.nodes, ng.links, ng.interface
    I.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    I.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    gi = N.new("NodeGroupInput")
    go = N.new("NodeGroupOutput")

    v_wx = N.new("ShaderNodeValue")
    v_wx.name = "CanopyWindX"
    v_wy = N.new("ShaderNodeValue")
    v_wy.name = "CanopyWindY"
    v_tm = N.new("ShaderNodeValue")
    v_tm.name = "CanopyTime"

    frames = list(range(1, L.FRAMES + 1, 3))
    if frames[-1] != L.FRAMES:
        frames.append(L.FRAMES)
    wxs, wys, tms = [], [], []
    for fr in frames:
        t = (fr - 1) / L.FPS
        wx, wy = wind.vec(t, ht["x"], ht["y"])
        wxs.append(wx)
        wys.append(wy)
        tms.append(t)

    _write_keys(ng, f'nodes["{v_wx.name}"].outputs[0].default_value', frames, [tuple(wxs)])
    _write_keys(ng, f'nodes["{v_wy.name}"].outputs[0].default_value', frames, [tuple(wys)])
    _write_keys(ng, f'nodes["{v_tm.name}"].outputs[0].default_value', frames, [tuple(tms)])

    # Gentle canopy displacement on points before instancing (scales with h_norm^1.5)
    attr_h = N.new("GeometryNodeInputNamedAttribute")
    attr_h.data_type = "FLOAT"
    attr_h.inputs["Name"].default_value = "h_norm"

    h_pow = N.new("ShaderNodeMath")
    h_pow.operation = "POWER"
    h_pow.inputs[1].default_value = 1.5
    K.new(attr_h.outputs["Attribute"], h_pow.inputs[0])

    sway_amp = N.new("ShaderNodeMath")
    sway_amp.operation = "MULTIPLY"
    sway_amp.inputs[1].default_value = 0.095
    K.new(h_pow.outputs["Value"], sway_amp.inputs[0])

    wvec = N.new("ShaderNodeCombineXYZ")
    K.new(v_wx.outputs[0], wvec.inputs["X"])
    K.new(v_wy.outputs[0], wvec.inputs["Y"])

    w_off = N.new("ShaderNodeVectorMath")
    w_off.operation = "SCALE"
    K.new(wvec.outputs["Vector"], w_off.inputs[0])
    K.new(sway_amp.outputs["Value"], w_off.inputs["Scale"])

    set_pos = N.new("GeometryNodeSetPosition")
    K.new(gi.outputs["Geometry"], set_pos.inputs["Geometry"])
    K.new(w_off.outputs["Vector"], set_pos.inputs["Offset"])

    col_info = N.new("GeometryNodeCollectionInfo")
    col_info.inputs["Collection"].default_value = cluster_col
    col_info.inputs["Separate Children"].default_value = True
    col_info.inputs["Reset Children"].default_value = True

    rnd_rot = N.new("FunctionNodeRandomValue")
    rnd_rot.data_type = "FLOAT_VECTOR"
    rnd_rot.inputs["Min"].default_value = (-0.35, -0.35, 0.0)
    rnd_rot.inputs["Max"].default_value = (0.35, 0.35, math.tau)
    rnd_rot.inputs["Seed"].default_value = 301

    rnd_scl = N.new("FunctionNodeRandomValue")
    rnd_scl.data_type = "FLOAT"
    rnd_scl.inputs["Min"].default_value = 0.85
    rnd_scl.inputs["Max"].default_value = 1.38
    rnd_scl.inputs["Seed"].default_value = 302

    inst = N.new("GeometryNodeInstanceOnPoints")
    inst.inputs["Pick Instance"].default_value = True
    K.new(set_pos.outputs["Geometry"], inst.inputs["Points"])
    K.new(col_info.outputs["Instances"], inst.inputs["Instance"])
    K.new(rnd_rot.outputs["Value"], inst.inputs["Rotation"])
    K.new(rnd_scl.outputs["Value"], inst.inputs["Scale"])

    # Gentle flutter rotation per cluster
    pos_i = N.new("GeometryNodeInputPosition")
    sep_i = N.new("ShaderNodeSeparateXYZ")
    K.new(pos_i.outputs["Position"], sep_i.inputs["Vector"])

    t_mul = N.new("ShaderNodeMath")
    t_mul.operation = "MULTIPLY"
    t_mul.inputs[1].default_value = 2.6
    K.new(v_tm.outputs[0], t_mul.inputs[0])

    ph = N.new("ShaderNodeMath")
    ph.operation = "ADD"
    K.new(sep_i.outputs["X"], ph.inputs[0])
    K.new(t_mul.outputs["Value"], ph.inputs[1])

    sin_f = N.new("ShaderNodeMath")
    sin_f.operation = "SINE"
    K.new(ph.outputs["Value"], sin_f.inputs[0])

    fl_rad = N.new("ShaderNodeMath")
    fl_rad.operation = "MULTIPLY"
    fl_rad.inputs[1].default_value = 0.075
    K.new(sin_f.outputs["Value"], fl_rad.inputs[0])

    fl_vec = N.new("ShaderNodeCombineXYZ")
    K.new(fl_rad.outputs["Value"], fl_vec.inputs["X"])
    K.new(fl_rad.outputs["Value"], fl_vec.inputs["Y"])

    rot_inst = N.new("GeometryNodeRotateInstances")
    rot_inst.inputs["Local Space"].default_value = True
    K.new(inst.outputs["Instances"], rot_inst.inputs["Instances"])
    K.new(fl_vec.outputs["Vector"], rot_inst.inputs["Rotation"])

    K.new(rot_inst.outputs["Instances"], go.inputs["Geometry"])

    mod = ob_canopy.modifiers.new("CanopyScatter", "NODES")
    mod.node_group = ng
    print(f"[TREES_YARD] Built HERO_TREE & TREE2 with {len(canopy_pts)} leaf cluster anchors", flush=True)


# ---------------------------------------------------------------------------
# 2. Weathered Timber Perimeter Fence (layout.FENCE)
# ---------------------------------------------------------------------------

def _add_box_uv(
    bm: bmesh.types.BMesh,
    uv_layer,
    center: Vector,
    size: Vector,
    uv_offset: tuple[float, float] = (0.0, 0.0),
    uv_scale: float = 0.65,
    tilt_z: float = 0.0,
) -> None:
    hx, hy, hz = size.x * 0.5, size.y * 0.5, size.z * 0.5
    rot = Euler((0.0, 0.0, tilt_z), "XYZ").to_matrix()
    local_vs = [
        Vector((-hx, -hy, -hz)), Vector((hx, -hy, -hz)), Vector((hx, hy, -hz)), Vector((-hx, hy, -hz)),
        Vector((-hx, -hy, hz)), Vector((hx, -hy, hz)), Vector((hx, hy, hz)), Vector((-hx, hy, hz)),
    ]
    vs = [bm.verts.new(center + rot @ v) for v in local_vs]
    faces_idx = [
        (0, 3, 2, 1), (4, 5, 6, 7),
        (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
    ]
    for fi in faces_idx:
        f = bm.faces.new([vs[k] for k in fi])
        n = f.normal
        for lp in f.loops:
            co = lp.vert.co
            if abs(n.z) > 0.7:
                u, v = co.x * uv_scale, co.y * uv_scale
            elif abs(n.x) > 0.7:
                u, v = co.y * uv_scale, co.z * uv_scale
            else:
                u, v = co.x * uv_scale, co.z * uv_scale
            lp[uv_layer].uv = (u + uv_offset[0], v + uv_offset[1])


def build_fence(col: bpy.types.Collection) -> None:
    mat_fence = _make_pbr_material(
        "mat_fence",
        "ph/weathered_brown_planks/weathered_brown_planks_Diffuse_2k.jpg",
        "ph/weathered_brown_planks/weathered_brown_planks_nor_gl_2k.jpg",
        "ph/weathered_brown_planks/weathered_brown_planks_Rough_2k.jpg",
        uv_scale=(1.0, 1.0, 1.0),
        nor_strength=0.9,
        grime_cfg=(0.20, 0.42, 0.34, 7.0),
    )

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    rng = random.Random(2026)

    F = L.FENCE
    lx, rx, ry, fh = F["left_x"], F["right_x"], F["rear_y"], F["h"]

    def g_z(x: float, y: float) -> float:
        return float(ground.z(x, y)) if y >= L.PATIO["y1"] else L.PATIO["z"]

    def build_run(p_start: tuple[float, float], p_end: tuple[float, float], inward_sign: tuple[float, float]):
        sx, sy = p_start
        ex, ey = p_end
        dx, dy = ex - sx, ey - sy
        length = math.hypot(dx, dy)
        ux, uy = dx / length, dy / length
        nx, ny = inward_sign
        yaw = math.atan2(dy, dx)

        # Posts spaced ~2.05m
        n_bays = max(1, round(length / 2.05))
        for b in range(n_bays + 1):
            t = b / n_bays
            px, py = sx + dx * t, sy + dy * t
            gz = g_z(px, py)
            z_bot = gz - 0.32
            z_top = gz + fh + 0.04
            _add_box_uv(
                bm, uv_layer,
                Vector((px, py, 0.5 * (z_bot + z_top))),
                Vector((0.105, 0.105, z_top - z_bot)),
                uv_offset=(rng.random(), rng.random()),
                tilt_z=yaw,
            )
            # Post cap
            _add_box_uv(
                bm, uv_layer,
                Vector((px, py, z_top + 0.015)),
                Vector((0.125, 0.125, 0.03)),
                uv_offset=(rng.random(), rng.random()),
                tilt_z=yaw,
            )

        # Horizontal rails (3 heights) & bottom gravel-board
        for b in range(n_bays):
            t0, t1 = b / n_bays, (b + 1) / n_bays
            mx, my = sx + dx * 0.5 * (t0 + t1), sy + dy * 0.5 * (t0 + t1)
            bay_len = length / n_bays - 0.09
            gz = g_z(mx, my)
            for rz in (0.30, 0.92, 1.52):
                _add_box_uv(
                    bm, uv_layer,
                    Vector((mx + nx * 0.035, my + ny * 0.035, gz + rz)),
                    Vector((bay_len, 0.038, 0.085)),
                    uv_offset=(rng.random(), rng.random()),
                    tilt_z=yaw,
                )
            # Gravel board sunk below ground
            _add_box_uv(
                bm, uv_layer,
                Vector((mx + nx * 0.055, my + ny * 0.055, gz + 0.01)),
                Vector((bay_len + 0.02, 0.028, 0.18)),
                uv_offset=(rng.random(), rng.random()),
                tilt_z=yaw,
            )

        # Individual vertical planks with slight height/lean/UV variation
        plank_step = 0.148
        n_planks = int(length / plank_step)
        for k in range(n_planks):
            dist = (k + 0.5) * plank_step
            if dist < 0.06 or dist > length - 0.06:
                continue
            px, py = sx + ux * dist, sy + uy * dist
            gz = g_z(px, py)
            z_bot = gz + 0.04
            z_top = gz + fh + rng.uniform(-0.010, 0.010)
            in_off = 0.066 + rng.uniform(-0.002, 0.002)
            _add_box_uv(
                bm, uv_layer,
                Vector((px + nx * in_off, py + ny * in_off, 0.5 * (z_bot + z_top))),
                Vector((0.142, 0.020, z_top - z_bot)),
                uv_offset=(rng.uniform(0.0, 1.0), rng.uniform(0.0, 1.0)),
                uv_scale=0.58,
                tilt_z=yaw + rng.uniform(-0.012, 0.012),
            )

    build_run((lx - 0.04, 0.0), (lx - 0.04, ry), (1.0, 0.0))
    build_run((rx + 0.04, 0.0), (rx + 0.04, ry), (-1.0, 0.0))
    build_run((lx - 0.04, ry + 0.04), (rx + 0.04, ry + 0.04), (0.0, -1.0))
    # Side-return fence panels closing the gap from perimeter fence to house side walls
    build_run((lx - 0.04, 0.02), (L.HOUSE_EXT["x0"] - 0.04, 0.02), (0.0, 1.0))
    build_run((L.HOUSE_EXT["x1"] + 0.04, 0.02), (rx + 0.04, 0.02), (0.0, 1.0))

    me = bpy.data.meshes.new(PREFIX + "fence")
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat_fence)
    ob = bpy.data.objects.new(PREFIX + "fence", me)
    col.objects.link(ob)
    print(f"[TREES_YARD] Built weathered timber perimeter fence ({len(me.polygons)} polys)", flush=True)


# ---------------------------------------------------------------------------
# 3. Localized Poly Haven Props & Garden Beds (keep WALK_OUT clear!)
# ---------------------------------------------------------------------------

def _repath_and_prefix_images() -> None:
    assets_root = os.path.normcase(os.path.normpath(str(ROOT / "assets")))
    non_color_tokens = ("nor", "rough", "rgh", "metal", "ao", "disp", "alpha", "opacity", "bump", "spec")
    for im in bpy.data.images:
        if im.source in ("VIEWER", "GENERATED"):
            continue
        if im.packed_file:
            im.unpack(method="REMOVE")
        if not im.name.startswith(PREFIX):
            im.name = PREFIX + im.name
        abs_p = os.path.normpath(bpy.path.abspath(im.filepath))
        if os.path.normcase(abs_p).startswith(assets_root):
            rel = os.path.relpath(abs_p, str(ROOT / "assets")).replace(os.sep, "/")
            im.filepath = f"//../assets/{rel}"
        low = (im.filepath + " " + im.name).lower()
        if any(tok in low for tok in non_color_tokens):
            im.colorspace_settings.name = "Non-Color"


def _localize_blend_objects(rel_blend: str, target_col: bpy.types.Collection, tag: str) -> list[bpy.types.Object]:
    blend_path = str(ROOT / rel_blend)
    before_obs = set(bpy.data.objects)
    before_mats = set(bpy.data.materials)
    before_meshes = set(bpy.data.meshes)

    with bpy.data.libraries.load(blend_path, link=False) as (src, dst):
        dst.objects = list(src.objects)

    imported = [ob for ob in dst.objects if ob is not None]
    for ob in imported:
        target_col.objects.link(ob)
        if not ob.name.startswith(PREFIX):
            ob.name = f"{PREFIX}{tag}_{ob.name}"

    for me in set(bpy.data.meshes) - before_meshes:
        if not me.name.startswith(PREFIX):
            me.name = f"{PREFIX}{tag}_{me.name}"
    for m in set(bpy.data.materials) - before_mats:
        if not m.name.startswith(PREFIX):
            m.name = f"{PREFIX}{tag}_{m.name}"
        grime_lib.dress(m, dust=0.18, smudge=0.35, breakup=0.25, seed=hash(tag) % 50)

    _repath_and_prefix_images()
    return [ob for ob in (set(bpy.data.objects) - before_obs)]


def build_patio_props_and_beds(col: bpy.types.Collection) -> None:
    # 1. Patio table & chair set at layout.PATIO_SET (2.35, 1.85), resting cleanly on patio z=-0.15
    ps_obs = _localize_blend_objects(
        "assets/ph/outdoor_table_chair_set_01/outdoor_table_chair_set_01_2k.blend",
        col,
        "patio_set",
    )
    ps_root = bpy.data.objects.new(PREFIX + "patio_set_root", None)
    ps_root.empty_display_size = 0.2
    ps_root.location = (L.PATIO_SET["x"], L.PATIO_SET["y"], L.PATIO["z"] + 0.007)
    ps_root.rotation_euler = (0.0, 0.0, math.radians(16.0))
    col.objects.link(ps_root)
    for ob in ps_obs:
        ob.parent = ps_root

    # 2. Metal watering can at (-1.5, 0.70, -0.15)
    wc_obs = _localize_blend_objects(
        "assets/ph/watering_can_metal_01/watering_can_metal_01_2k.blend",
        col,
        "watering_can",
    )
    for ob in wc_obs:
        ob.location = (-1.50, 0.70, L.PATIO["z"] + 0.002)
        ob.rotation_euler = (0.0, 0.0, math.radians(38.0))

    # 3. Potted plant beside BED_PATIO at (-3.62, 0.36, -0.149)
    pp_obs = _localize_blend_objects(
        "assets/ph/potted_plant_01/potted_plant_01_2k.blend",
        col,
        "potted_plant",
    )
    pp_root = bpy.data.objects.new(PREFIX + "potted_plant_root", None)
    pp_root.empty_display_size = 0.15
    pp_root.location = (-3.62, 0.36, L.PATIO["z"] + 0.002)
    pp_root.scale = (0.78, 0.78, 0.78)
    pp_root.rotation_euler = (0.0, 0.0, math.radians(-28.0))
    col.objects.link(pp_root)
    for ob in pp_obs:
        if "pebbles" in ob.name.lower():
            # Lift pebbles slightly so none clip below pot bottom z=0
            ob.location.z = 0.002
        ob.parent = pp_root

    # 4. Raised timber-edged soil planter in BED_PATIO (x in [-3.18, -1.32], y in [0.08, 0.62])
    mat_planter_wood = bpy.data.materials.get(PREFIX + "mat_fence")
    mat_planter_soil = bpy.data.materials.new(PREFIX + "mat_planter_soil")
    if mat_planter_soil.node_tree is None:
        mat_planter_soil.use_nodes = True
    s_nt = mat_planter_soil.node_tree
    s_N, s_K = s_nt.nodes, s_nt.links
    s_N.clear()
    s_out = s_N.new("ShaderNodeOutputMaterial")
    s_bsdf = s_N.new("ShaderNodeBsdfPrincipled")
    s_bsdf.inputs["Roughness"].default_value = 0.88
    s_bsdf.inputs["Specular IOR Level"].default_value = 0.18
    s_K.new(s_bsdf.outputs["BSDF"], s_out.inputs["Surface"])
    s_tc = s_N.new("ShaderNodeTexCoord")
    s_mp = s_N.new("ShaderNodeMapping")
    s_K.new(s_tc.outputs["UV"], s_mp.inputs["Vector"])
    s_col = s_N.new("ShaderNodeTexImage")
    s_col.image = _load_img("ph/farm_soil/farm_soil_Diffuse_2k.jpg", "planter_soil_diff", non_color=False)
    s_K.new(s_mp.outputs["Vector"], s_col.inputs["Vector"])
    s_K.new(s_col.outputs["Color"], s_bsdf.inputs["Base Color"])
    s_bump_n = s_N.new("ShaderNodeTexNoise")
    s_bump_n.inputs["Scale"].default_value = 35.0
    s_bump_n.inputs["Detail"].default_value = 8.0
    s_K.new(s_tc.outputs["Object"], s_bump_n.inputs["Vector"])
    s_bump = s_N.new("ShaderNodeBump")
    s_bump.inputs["Strength"].default_value = 0.35
    s_K.new(s_bump_n.outputs["Fac"], s_bump.inputs["Height"])
    s_K.new(s_bump.outputs["Normal"], s_bsdf.inputs["Normal"])
    grime_lib.dress(mat_planter_soil, dust=0.10, smudge=0.35, breakup=0.32, seed=11.0)
    bm_frame = bmesh.new()
    uv_f = bm_frame.loops.layers.uv.new("UVMap")
    z0, z1 = L.PATIO["z"] + 0.002, L.PATIO["z"] + 0.21
    zc = 0.5 * (z0 + z1)
    zh = z1 - z0
    x0, x1, y0, y1 = -3.18, -1.32, 0.08, 0.62
    t = 0.055
    _add_box_uv(bm_frame, uv_f, Vector((0.5 * (x0 + x1), y1 - t * 0.5, zc)), Vector((x1 - x0, t, zh)))
    _add_box_uv(bm_frame, uv_f, Vector((0.5 * (x0 + x1), y0 + t * 0.5, zc)), Vector((x1 - x0, t, zh)))
    _add_box_uv(bm_frame, uv_f, Vector((x0 + t * 0.5, 0.5 * (y0 + y1), zc)), Vector((t, y1 - y0 - 2 * t, zh)))
    _add_box_uv(bm_frame, uv_f, Vector((x1 - t * 0.5, 0.5 * (y0 + y1), zc)), Vector((t, y1 - y0 - 2 * t, zh)))
    me_frame = bpy.data.meshes.new(PREFIX + "patio_planter_frame")
    bm_frame.to_mesh(me_frame)
    bm_frame.free()
    if mat_planter_wood:
        me_frame.materials.append(mat_planter_wood)
    col.objects.link(bpy.data.objects.new(PREFIX + "patio_planter_frame", me_frame))

    bm_soil = bmesh.new()
    uv_s = bm_soil.loops.layers.uv.new("UVMap")
    soil_z_top = L.PATIO["z"] + 0.175
    _add_box_uv(
        bm_soil, uv_s,
        Vector((0.5 * (x0 + x1), 0.5 * (y0 + y1), 0.5 * (z0 + soil_z_top))),
        Vector((x1 - x0 - 2 * t, y1 - y0 - 2 * t, soil_z_top - z0)),
        uv_scale=1.1,
    )
    me_soil = bpy.data.meshes.new(PREFIX + "patio_planter_soil")
    bm_soil.to_mesh(me_soil)
    bm_soil.free()
    me_soil.materials.append(mat_planter_soil)
    col.objects.link(bpy.data.objects.new(PREFIX + "patio_planter_soil", me_soil))

    # 5. Fern_02 instances: 3 in BED_PATIO planter + 8 along BED_LEFT
    fern_obs = _localize_blend_objects("assets/ph/fern_02/fern_02_2k.blend", col, "fern")
    fern_by_key = {ob.name.split("_")[-1]: ob for ob in fern_obs}
    # Place the 4 original fern objects first (so zero unused prototypes needed)
    patio_fern_spots = [
        ("b", (-2.88, 0.35, soil_z_top + 0.015), 0.72, 22.0),
        ("c", (-2.24, 0.36, soil_z_top + 0.015), 0.78, 115.0),
        ("d", (-1.66, 0.34, soil_z_top + 0.015), 0.85, -45.0),
        ("a", (-7.15, 4.35, float(ground.z(-7.15, 4.35)) + 0.01), 1.15, 40.0),
    ]
    for key, loc, scl, rz in patio_fern_spots:
        ob = fern_by_key.get(key)
        if ob:
            ob.location = loc
            ob.scale = (scl, scl, scl)
            ob.rotation_euler = (0.0, 0.0, math.radians(rz))

    # Additional instanced ferns along BED_LEFT (sharing mesh datablocks!)
    bed_left_ferns = [
        ("b", -7.30, 5.65, 1.05, 85.0),
        ("c", -6.95, 7.10, 0.95, -30.0),
        ("d", -7.45, 8.60, 1.20, 155.0),
        ("a", -7.05, 10.20, 1.10, 12.0),
        ("b", -7.35, 11.90, 1.00, 210.0),
        ("c", -6.90, 13.45, 0.92, 65.0),
        ("d", -7.30, 15.00, 1.15, -75.0),
    ]
    for idx, (key, fx, fy, scl, rz) in enumerate(bed_left_ferns):
        src_ob = fern_by_key.get(key)
        if not src_ob:
            continue
        dup = bpy.data.objects.new(f"{PREFIX}fern_bed_{idx:02d}", src_ob.data)
        dup.location = (fx, fy, float(ground.z(fx, fy)) + 0.01)
        dup.scale = (scl, scl, scl)
        dup.rotation_euler = (0.0, 0.0, math.radians(rz))
        col.objects.link(dup)


# ---------------------------------------------------------------------------
# 4. Low Shrubs Using LeafSet010_2K (BED_LEFT & Yard Perimeter)
# ---------------------------------------------------------------------------

def build_shrubs(col: bpy.types.Collection) -> None:
    mat_stem = bpy.data.materials.get(PREFIX + "mat_bark")
    mat_shrub_leaf = _build_leaf_material(
        "mat_shrub_leaf",
        "acg/LeafSet010_2K",
        "LeafSet010_2K-JPG",
        hue_range=(0.475, 0.515),
        val_range=(0.62, 0.95),
        translucent_fac=0.22,
        alpha_thresh=0.48,
    )

    cells_2x2 = [(0, 0), (1, 0), (0, 1), (1, 1)]
    shrub_meshes: list[bpy.types.Mesh] = []
    for p_idx in range(3):
        rng = random.Random(900 + p_idx * 53)
        bm_s = bmesh.new()
        uv_s = bm_s.loops.layers.uv.new("UVMap")
        bm_l = bmesh.new()
        uv_l = bm_l.loops.layers.uv.new("UVMap")

        n_stems = rng.randint(9, 12)
        for s_idx in range(n_stems):
            az = (s_idx / n_stems) * math.tau + rng.uniform(-0.3, 0.3)
            tilt = rng.uniform(0.20, 0.72)
            s_len = rng.uniform(0.45, 0.85)
            d = Vector((math.cos(az) * math.sin(tilt), math.sin(az) * math.sin(tilt), math.cos(tilt))).normalized()
            pts = [Vector((rng.uniform(-0.06, 0.06), rng.uniform(-0.06, 0.06), -0.05))]
            rads = [0.015]
            cur = pts[0].copy()
            for k in range(1, 5):
                d = (d + Vector((rng.uniform(-0.15, 0.15), rng.uniform(-0.15, 0.15), 0.12))).normalized()
                cur = cur + d * (s_len / 4.0)
                pts.append(cur.copy())
                rads.append(0.014 * (1.0 - 0.70 * (k / 4.0)))
            _sweep_branch(bm_s, uv_s, pts, rads, 4)

            # Leaf cards along upper half of stem
            for k in range(1, len(pts)):
                for _ in range(rng.randint(3, 5)):
                    ci, cj = cells_2x2[rng.randrange(4)]
                    u0, u1 = ci * 0.5 + 0.02, (ci + 1) * 0.5 - 0.02
                    v0, v1 = cj * 0.5 + 0.02, (cj + 1) * 0.5 - 0.02
                    lp = pts[k] + Vector((rng.uniform(-0.12, 0.12), rng.uniform(-0.12, 0.12), rng.uniform(-0.06, 0.10)))
                    lrot = Euler((rng.uniform(-0.9, 0.9), rng.uniform(-0.9, 0.9), rng.uniform(0, math.tau)), "XYZ").to_matrix()
                    sz = rng.uniform(0.11, 0.17)
                    v00 = bm_l.verts.new(lp + lrot @ Vector((-sz * 0.5, -sz * 0.5, 0.0)))
                    v10 = bm_l.verts.new(lp + lrot @ Vector((sz * 0.5, -sz * 0.5, 0.01)))
                    v11 = bm_l.verts.new(lp + lrot @ Vector((sz * 0.5, sz * 0.5, -0.01)))
                    v01 = bm_l.verts.new(lp + lrot @ Vector((-sz * 0.5, sz * 0.5, 0.01)))
                    f = bm_l.faces.new((v00, v10, v11, v01))
                    f.smooth = True
                    f.material_index = 1
                    for lp_loop, uvc in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                        lp_loop[uv_l].uv = uvc

        # Merge stems (mat 0) + leaves (mat 1) into single shrub mesh
        me = bpy.data.meshes.new(f"{PREFIX}shrub_proto_{p_idx:02d}")
        tmp_me = bpy.data.meshes.new(f"{PREFIX}_tmp_l")
        bm_l.to_mesh(tmp_me)
        bm_l.free()
        bm_s.from_mesh(tmp_me)
        bpy.data.meshes.remove(tmp_me)
        bm_s.to_mesh(me)
        bm_s.free()
        me.materials.append(mat_stem)
        me.materials.append(mat_shrub_leaf)
        shrub_meshes.append(me)

    # Scatter shrubs in BED_LEFT, side-yard patio flanks, & yard borders (keep WALK_OUT and center lawn wide open)
    shrub_spots = [
        (-7.15, 1.20, 0.95, 45.0),
        (-6.20, 2.55, 1.05, 130.0),
        (-4.85, 0.95, 0.88, 210.0),
        (4.85, 1.15, 0.92, 65.0),
        (6.40, 2.35, 1.08, 175.0),
        (7.25, 0.85, 0.95, 310.0),
        (-7.35, 4.95, 0.92, 15.0),
        (-7.20, 6.45, 1.08, 120.0),
        (-7.35, 7.95, 0.96, 210.0),
        (-7.25, 9.65, 1.15, 45.0),
        (-7.30, 11.20, 1.02, 300.0),
        (-7.20, 12.80, 1.10, 165.0),
        (-7.35, 14.30, 1.18, 70.0),
        (-7.10, 15.70, 1.25, 250.0),
        (-5.20, 15.85, 1.15, 35.0),
        (-2.40, 15.95, 1.05, 190.0),
        (1.40, 15.90, 1.12, 85.0),
        (5.40, 15.80, 1.20, 140.0),
        (7.35, 13.80, 1.05, 275.0),
        (7.35, 9.80, 0.98, 55.0),
    ]
    for idx, (sx, sy, scl, rz) in enumerate(shrub_spots):
        me = shrub_meshes[idx % len(shrub_meshes)]
        ob = bpy.data.objects.new(f"{PREFIX}shrub_{idx:02d}", me)
        sz = float(ground.z(sx, sy)) if sy >= L.PATIO["y1"] else L.LAWN["z"]
        ob.location = (sx, sy, sz)
        ob.scale = (scl, scl, scl)
        ob.rotation_euler = (0.0, 0.0, math.radians(rz))
        col.objects.link(ob)


def build_side_and_outer_ground(col: bpy.types.Collection) -> None:
    """Seal side-yard strips flanking the patio (y in [0, 3.35], |x| > 4.0) and outer ground
    outside the fence so zero blue-sky void is ever visible beneath the horizon or beside the patio.
    """
    mat_soil = bpy.data.materials.get(PREFIX + "mat_planter_soil")
    bm = bmesh.new()
    uv_g = bm.loops.layers.uv.new("UVMap")

    def add_patch(x0: float, x1: float, y0: float, y1: float, z_val: float, nx: int = 8, ny: int = 6):
        grid = []
        for j in range(ny + 1):
            y = y0 + (y1 - y0) * (j / ny)
            row = []
            for i in range(nx + 1):
                x = x0 + (x1 - x0) * (i / nx)
                row.append(bm.verts.new((x, y, z_val)))
            grid.append(row)
        for j in range(ny):
            for i in range(nx):
                f = bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
                f.smooth = True
                for lp in f.loops:
                    co = lp.vert.co
                    lp[uv_g].uv = (co.x * 0.65, co.y * 0.65)

    # Side yards flanking PATIO [-4.0, 4.0] up to LAWN edge y=3.35 (matching LAWN['z']=-0.19)
    z_side = L.LAWN["z"] - 0.01
    add_patch(-15.5, -4.02, 0.02, 3.34, z_side, 12, 6)
    add_patch(4.02, 15.5, 0.02, 3.34, z_side, 12, 6)
    # Extend ground behind side-return fences (|x| > HOUSE_EXT, y in [-0.95, 0.02])
    add_patch(-15.5, L.HOUSE_EXT["x0"] - 0.04, -0.95, 0.02, z_side - 0.02, 8, 3)
    add_patch(L.HOUSE_EXT["x1"] + 0.04, 15.5, -0.95, 0.02, z_side - 0.02, 8, 3)
    # Outer wings beside house & outside fence (staying inside TREES_YARD area_bounds X[-16,16] Y[-1,24])
    add_patch(-15.5, -8.25, 3.34, 23.0, z_side - 0.03, 8, 16)
    add_patch(8.25, 15.5, 3.34, 23.0, z_side - 0.03, 8, 16)
    add_patch(-8.25, 8.25, 16.65, 23.0, z_side - 0.03, 12, 6)

    me = bpy.data.meshes.new(PREFIX + "outer_ground")
    bm.to_mesh(me)
    bm.free()
    if mat_soil:
        me.materials.append(mat_soil)
    col.objects.link(bpy.data.objects.new(PREFIX + "outer_ground", me))


# ---------------------------------------------------------------------------
# 5. Distant Tree-Line Silhouettes Outside Fence (within TREES_YARD bounds)
# ---------------------------------------------------------------------------

def build_distant_treeline(col: bpy.types.Collection) -> None:
    mat_bg_bark = bpy.data.materials.get(PREFIX + "mat_bark")

    # Organic deep-olive canopy shader for distant neighborhood silhouettes
    mat_bg_canopy = bpy.data.materials.new(PREFIX + "mat_bg_canopy")
    if mat_bg_canopy.node_tree is None:
        mat_bg_canopy.use_nodes = True
    nt = mat_bg_canopy.node_tree
    N, K = nt.nodes, nt.links
    N.clear()
    out = N.new("ShaderNodeOutputMaterial")
    bsdf = N.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.78
    bsdf.inputs["Specular IOR Level"].default_value = 0.25
    K.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = N.new("ShaderNodeTexCoord")
    ns = N.new("ShaderNodeTexNoise")
    ns.inputs["Scale"].default_value = 1.6
    ns.inputs["Detail"].default_value = 5.0
    ns.inputs["Roughness"].default_value = 0.65
    K.new(tc.outputs["Object"], ns.inputs["Vector"])

    mix_c = N.new("ShaderNodeMix")
    mix_c.data_type = "RGBA"
    mix_c.inputs[6].default_value = (0.042, 0.068, 0.022, 1.0)
    mix_c.inputs[7].default_value = (0.088, 0.115, 0.036, 1.0)
    K.new(ns.outputs["Fac"], mix_c.inputs["Factor"])
    K.new(mix_c.outputs[2], bsdf.inputs["Base Color"])

    bm_trunks = bmesh.new()
    uv_t = bm_trunks.loops.layers.uv.new("UVMap")
    bm_crowns = bmesh.new()

    bg_trees = [
        # Rear treeline (y in [18.4, 20.5], clamped within TREES_YARD area_bounds)
        (-11.8, 19.2, 8.8, 1), (-8.8, 20.0, 10.2, 2), (-5.8, 18.8, 7.6, 3),
        (-2.5, 20.4, 10.8, 4), (0.8, 19.2, 8.4, 5), (4.5, 20.2, 9.6, 6),
        (8.0, 18.9, 7.8, 7), (11.2, 19.8, 10.0, 8),
        # Left outside fence (x < -9, safely > -15.5)
        (-10.8, 14.5, 8.6, 9), (-11.0, 9.5, 7.4, 10), (-10.6, 4.5, 8.2, 11),
        # Right outside fence (x > 9, safely < 15.5)
        (10.8, 14.8, 9.0, 12), (11.0, 9.2, 7.6, 13), (10.6, 4.2, 8.0, 14),
    ]

    for tx, ty, h, seed in bg_trees:
        rng = random.Random(3000 + seed * 41)
        z0 = -0.35
        # Simple tapered trunk
        pts = [Vector((tx, ty, z0)), Vector((tx + rng.uniform(-0.15, 0.15), ty + rng.uniform(-0.15, 0.15), z0 + h * 0.65))]
        _sweep_branch(bm_trunks, uv_t, pts, [0.22, 0.08], 6)

        # 4 overlapping organic displaced foliage lobes per tree (keeps bounds <= 14m Z, <= 15.5m X, <= 23.6m Y)
        for _ in range(4):
            cx = tx + rng.uniform(-1.35, 1.35)
            cy = ty + rng.uniform(-1.35, 1.35)
            cz = z0 + h * rng.uniform(0.55, 0.85)
            rad = rng.uniform(1.45, 2.15)
            ret = bmesh.ops.create_icosphere(bm_crowns, subdivisions=2, radius=rad)
            for v in ret["verts"]:
                n = v.co.normalized()
                disp = 1.0 + 0.24 * math.sin(3.1 * n.x + seed) * math.cos(2.7 * n.y - seed) + 0.14 * math.sin(5.2 * n.z)
                v.co = Vector((cx + v.co.x * disp, cy + v.co.y * disp, cz + v.co.z * disp * 0.82))

    for f in bm_crowns.faces:
        f.smooth = True

    me_tr = bpy.data.meshes.new(PREFIX + "bg_trunks")
    bm_trunks.to_mesh(me_tr)
    bm_trunks.free()
    me_tr.materials.append(mat_bg_bark)
    col.objects.link(bpy.data.objects.new(PREFIX + "bg_trunks", me_tr))

    me_cr = bpy.data.meshes.new(PREFIX + "bg_crowns")
    bm_crowns.to_mesh(me_cr)
    bm_crowns.free()
    me_cr.materials.append(mat_bg_canopy)
    col.objects.link(bpy.data.objects.new(PREFIX + "bg_crowns", me_cr))


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.fps = L.FPS
    sc.frame_end = L.FRAMES

    col = bpy.data.collections.new("TREES_YARD")
    sc.collection.children.link(col)

    build_hero_and_secondary_trees(col)
    build_fence(col)
    build_patio_props_and_beds(col)
    build_shrubs(col)
    build_side_and_outer_ground(col)
    build_distant_treeline(col)

    # Remove any stray cameras, lights, or nested libraries
    for o in list(bpy.data.objects):
        if o.type in ("CAMERA", "LIGHT"):
            bpy.data.objects.remove(o, do_unlink=True)

    pub_dir = ROOT / "publish"
    pub_dir.mkdir(parents=True, exist_ok=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    if PUB_PATH.is_file():
        shutil.copy2(PUB_PATH, WORK_DIR / "TREES_YARD_prev.blend")

    tmp_path = pub_dir / f".TREES_YARD.{os.getpid()}.tmp.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(tmp_path), compress=True, relative_remap=False)
    os.replace(tmp_path, PUB_PATH)
    print(f"[TREES_YARD] Published {PUB_PATH} ({PUB_PATH.stat().st_size / 1024:.1f} KB)", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
