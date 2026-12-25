"""Build script for publish/EXTERIOR.blend (Collection: EXTERIOR, prefix: EXTERIOR_).

Builds:
  - Weathered horizontal lap siding back facade & side walls (matching layout.HOUSE_EXT)
    with exact cutouts for DOOR, WIN_LEFT, WIN_RIGHT + corner trim & sheathing backing.
  - Gable roof (overhang eave_over=0.48), shingled/ribbed roof surface, ridge cap,
    soffit, fascia, rake trim, gutter & corner downspouts, exterior door/window trims,
    drip caps & sills, and an unlit exterior porch sconce.
  - Worn concrete patio (layout.PATIO, z=-0.15) with expansion joints, foundation plinth,
    and chipped concrete threshold step (z=-0.15..-0.03), textured with 2K concrete_floor_worn_001
    and dressed with tools/grime_lib.py.

Usage:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python work\\EXTERIOR\\build.py
"""
from __future__ import annotations

import math
import os
import random
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "core"))
sys.path.insert(0, str(ROOT / "tools"))

import grime_lib  # noqa: E402
import layout as L  # noqa: E402

PREFIX = "EXTERIOR_"
OUT_BLEND = ROOT / "publish" / "EXTERIOR.blend"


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


def _new_mesh_obj(name: str, bm: bmesh.types.BMesh, col: bpy.types.Collection, mat: bpy.types.Material | None = None) -> bpy.types.Object:
    me = bpy.data.meshes.new(PREFIX + name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    if mat is not None:
        me.materials.append(mat)
    ob = bpy.data.objects.new(PREFIX + name, me)
    col.objects.link(ob)
    return ob


def _add_box_uv(bm: bmesh.types.BMesh, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, uv_scale: float = 1.0, mat_idx: int = 0) -> list[bmesh.types.BMFace]:
    """Create an axis-aligned box in bm with world-space triplanar-style UVs."""
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    z0, z1 = sorted((z0, z1))
    vs = [bm.verts.new((x, y, z)) for z in (z0, z1) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
    face_idx = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    uv_layer = bm.loops.layers.uv.verify()
    faces = []
    for fverts in face_idx:
        f = bm.faces.new([vs[i] for i in fverts])
        f.material_index = mat_idx
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (co.x * uv_scale, co.y * uv_scale)
            elif ay >= ax:
                loop[uv_layer].uv = (co.x * uv_scale, co.z * uv_scale)
            else:
                loop[uv_layer].uv = (co.y * uv_scale, co.z * uv_scale)
        faces.append(f)
    return faces


def _set_triplanar_uvs(bm: bmesh.types.BMesh, uv_scale: float = 1.0) -> None:
    uv_layer = bm.loops.layers.uv.verify()
    bm.normal_update()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (co.x * uv_scale, co.y * uv_scale)
            elif ay >= ax:
                loop[uv_layer].uv = (co.x * uv_scale, co.z * uv_scale)
            else:
                loop[uv_layer].uv = (co.y * uv_scale, co.z * uv_scale)


def _roof_z(y: float) -> float:
    """Roof surface height z(y) at y in [-6.98, +0.48]."""
    E = L.HOUSE_EXT
    y_mid = -3.25
    half_span = 3.25 + E["eave_over"]  # 3.73
    return E["eave_z"] + (E["ridge_z"] - E["eave_z"]) * max(0.0, 1.0 - abs(y - y_mid) / half_span)


def _make_siding_mat() -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + "LapSiding_Mat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.62
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # Woodgrain / painted clapboard base color from vertex color + weathered sage-beige paint
    obj_info = nt.nodes.new("ShaderNodeNewGeometry")
    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = "BoardTone"

    # Subtle horizontal wood fiber grain along X/Y
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (1.8, 1.8, 22.0)
    nt.links.new(obj_info.outputs["Position"], mapping.inputs["Vector"])

    noise_grain = nt.nodes.new("ShaderNodeTexNoise")
    noise_grain.inputs["Scale"].default_value = 6.0
    noise_grain.inputs["Detail"].default_value = 8.0
    noise_grain.inputs["Roughness"].default_value = 0.68
    nt.links.new(mapping.outputs["Vector"], noise_grain.inputs["Vector"])

    # Map plank variation around warm muted sage / grey-beige exterior paint
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.20
    ramp.color_ramp.elements[0].color = (0.37, 0.39, 0.34, 1.0)
    ramp.color_ramp.elements[1].position = 0.85
    ramp.color_ramp.elements[1].color = (0.48, 0.49, 0.43, 1.0)
    nt.links.new(vcol.outputs["Color"], ramp.inputs["Fac"])

    mix_grain = nt.nodes.new("ShaderNodeMix")
    mix_grain.data_type = "RGBA"
    mix_grain.blend_type = "MULTIPLY"
    mix_grain.inputs["Factor"].default_value = 0.14
    nt.links.new(ramp.outputs["Color"], mix_grain.inputs[6])
    nt.links.new(noise_grain.outputs["Fac"], mix_grain.inputs[7])
    nt.links.new(mix_grain.outputs[2], bsdf.inputs["Base Color"])

    # Subtle weathered wood-grain bump
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.08
    bump.inputs["Distance"].default_value = 0.004
    nt.links.new(noise_grain.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(mat, dust=0.28, smudge=0.42, breakup=0.35, seed=11.0)
    return mat


def _make_trim_mat(name: str, color: tuple[float, float, float], rough: float = 0.45, metal: float = 0.0, grime_seed: float = 21.0) -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    grime_lib.dress(mat, dust=0.22, smudge=0.35, breakup=0.28, seed=grime_seed)
    return mat


def _make_concrete_mat() -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + "ConcretePatio_Mat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (0.48, 0.48, 0.48)
    nt.links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    im_diff = _load_image("concrete_diff", "ph/concrete_floor_worn_001/concrete_floor_worn_001_Diffuse_2k.jpg", "sRGB")
    im_ao = _load_image("concrete_ao", "ph/concrete_floor_worn_001/concrete_floor_worn_001_AO_2k.jpg", "Non-Color")
    im_rough = _load_image("concrete_rough", "ph/concrete_floor_worn_001/concrete_floor_worn_001_Rough_2k.jpg", "Non-Color")
    im_nor = _load_image("concrete_nor", "ph/concrete_floor_worn_001/concrete_floor_worn_001_nor_gl_2k.jpg", "Non-Color")

    def tex_node(im):
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = im
        nt.links.new(mapping.outputs["Vector"], t.inputs["Vector"])
        return t

    td = tex_node(im_diff)
    tao = tex_node(im_ao)
    tr = tex_node(im_rough)
    tn = tex_node(im_nor)

    # Multiply AO into Diffuse
    mix_ao = nt.nodes.new("ShaderNodeMix")
    mix_ao.data_type = "RGBA"
    mix_ao.blend_type = "MULTIPLY"
    mix_ao.inputs["Factor"].default_value = 0.65
    nt.links.new(td.outputs["Color"], mix_ao.inputs[6])
    nt.links.new(tao.outputs["Color"], mix_ao.inputs[7])

    # Subtle edge moss/dampness near lawn (y ~ 3.4) and house base (y ~ 0.05)
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geo.outputs["Position"], sep.inputs["Vector"])

    # Dampness/moss mask near y > 3.15 or y < 0.22
    near_lawn = nt.nodes.new("ShaderNodeMapRange")
    near_lawn.inputs["From Min"].default_value = 3.05
    near_lawn.inputs["From Max"].default_value = 3.40
    near_lawn.interpolation_type = "SMOOTHSTEP"
    nt.links.new(sep.outputs["Y"], near_lawn.inputs["Value"])

    near_wall = nt.nodes.new("ShaderNodeMapRange")
    near_wall.inputs["From Min"].default_value = 0.28
    near_wall.inputs["From Max"].default_value = 0.02
    near_wall.interpolation_type = "SMOOTHSTEP"
    nt.links.new(sep.outputs["Y"], near_wall.inputs["Value"])

    edge_max = nt.nodes.new("ShaderNodeMath")
    edge_max.operation = "MAXIMUM"
    nt.links.new(near_lawn.outputs["Result"], edge_max.inputs[0])
    nt.links.new(near_wall.outputs["Result"], edge_max.inputs[1])

    n_moss = nt.nodes.new("ShaderNodeTexNoise")
    n_moss.inputs["Scale"].default_value = 4.5
    n_moss.inputs["Detail"].default_value = 7.0
    n_moss.inputs["Roughness"].default_value = 0.68
    nt.links.new(geo.outputs["Position"], n_moss.inputs["Vector"])

    moss_fac = nt.nodes.new("ShaderNodeMath")
    moss_fac.operation = "MULTIPLY"
    moss_fac.use_clamp = True
    nt.links.new(edge_max.outputs["Value"], moss_fac.inputs[0])
    nt.links.new(n_moss.outputs["Fac"], moss_fac.inputs[1])

    moss_gain = nt.nodes.new("ShaderNodeMath")
    moss_gain.operation = "MULTIPLY"
    moss_gain.use_clamp = True
    moss_gain.inputs[1].default_value = 0.55
    nt.links.new(moss_fac.outputs["Value"], moss_gain.inputs[0])

    mix_moss = nt.nodes.new("ShaderNodeMix")
    mix_moss.data_type = "RGBA"
    nt.links.new(moss_gain.outputs["Value"], mix_moss.inputs["Factor"])
    nt.links.new(mix_ao.outputs[2], mix_moss.inputs[6])
    mix_moss.inputs[7].default_value = (0.14, 0.17, 0.10, 1.0)

    nt.links.new(mix_moss.outputs[2], bsdf.inputs["Base Color"])
    nt.links.new(tr.outputs["Color"], bsdf.inputs["Roughness"])

    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.75
    nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(mat, dust=0.25, smudge=0.45, breakup=0.32, seed=31.0)
    return mat


def _make_roof_mat() -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + "RoofShingle_Mat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.78
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    geo = nt.nodes.new("ShaderNodeNewGeometry")
    n_gran = nt.nodes.new("ShaderNodeTexNoise")
    n_gran.inputs["Scale"].default_value = 65.0
    n_gran.inputs["Detail"].default_value = 8.0
    nt.links.new(geo.outputs["Position"], n_gran.inputs["Vector"])

    n_patch = nt.nodes.new("ShaderNodeTexNoise")
    n_patch.inputs["Scale"].default_value = 1.6
    n_patch.inputs["Detail"].default_value = 4.0
    nt.links.new(geo.outputs["Position"], n_patch.inputs["Vector"])

    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.25
    ramp.color_ramp.elements[0].color = (0.038, 0.038, 0.042, 1.0)
    ramp.color_ramp.elements[1].position = 0.75
    ramp.color_ramp.elements[1].color = (0.082, 0.079, 0.076, 1.0)
    nt.links.new(n_patch.outputs["Fac"], ramp.inputs["Fac"])

    # Architectural shingle tab pattern along X/Y
    brick = nt.nodes.new("ShaderNodeTexBrick")
    brick.offset = 0.5
    brick.inputs["Scale"].default_value = 3.2
    brick.inputs["Mortar Size"].default_value = 0.025
    brick.inputs["Mortar Smooth"].default_value = 0.2
    brick.inputs["Bias"].default_value = -0.15
    brick.inputs["Brick Width"].default_value = 1.0
    brick.inputs["Row Height"].default_value = 0.34
    brick.inputs["Color1"].default_value = (0.82, 0.82, 0.82, 1.0)
    brick.inputs["Color2"].default_value = (1.0, 1.0, 1.0, 1.0)
    brick.inputs["Mortar"].default_value = (0.35, 0.35, 0.35, 1.0)
    nt.links.new(geo.outputs["Position"], brick.inputs["Vector"])

    mix_sh = nt.nodes.new("ShaderNodeMix")
    mix_sh.data_type = "RGBA"
    mix_sh.blend_type = "MULTIPLY"
    mix_sh.inputs["Factor"].default_value = 0.85
    nt.links.new(ramp.outputs["Color"], mix_sh.inputs[6])
    nt.links.new(brick.outputs["Color"], mix_sh.inputs[7])
    nt.links.new(mix_sh.outputs[2], bsdf.inputs["Base Color"])

    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.40
    bump.inputs["Distance"].default_value = 0.008
    nt.links.new(n_gran.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(mat, dust=0.14, smudge=0.35, breakup=0.28, seed=41.0)
    return mat


def _subtract_intervals(base: tuple[float, float], cuts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    segs = [base]
    for c0, c1 in sorted(cuts):
        nxt = []
        for a, b in segs:
            if c1 <= a or c0 >= b:
                nxt.append((a, b))
            else:
                if a < c0 - 1e-5:
                    nxt.append((a, c0))
                if b > c1 + 1e-5:
                    nxt.append((c1, b))
        segs = nxt
    return segs


def _build_lap_siding(col: bpy.types.Collection, mat_siding: bpy.types.Material, mat_trim: bpy.types.Material) -> None:
    """Build procedural overlapping horizontal lap siding on back facade and side walls."""
    E, D, WL, WR = L.HOUSE_EXT, L.DOOR, L.WIN_LEFT, L.WIN_RIGHT
    rng = random.Random(2026)

    # Exact cutouts on back facade (y=0.0 plane)
    cutouts = [
        (D["x"] - D["w"] / 2.0, D["x"] + D["w"] / 2.0, -0.02, D["h"]),
        (WL["x"] - WL["w"] / 2.0, WL["x"] + WL["w"] / 2.0, WL["z0"], WL["z1"]),
        (WR["x"] - WR["w"] / 2.0, WR["x"] + WR["w"] / 2.0, WR["z0"], WR["z1"]),
    ]

    bm = bmesh.new()
    vcol_layer = bm.loops.layers.color.new("BoardTone")
    uv_layer = bm.loops.layers.uv.verify()

    course_h = 0.145
    overlap = 0.025
    board_h = course_h + overlap
    z_start = -0.01
    z_max = E["eave_z"] + 0.01
    y_base = 0.003

    # Back facade lap boards (x0+0.10 to x1-0.10 so corner trim covers ends cleanly)
    bx0, bx1 = E["x0"] + 0.09, E["x1"] - 0.09
    n_courses = int(math.ceil((z_max - z_start) / course_h))
    for i in range(n_courses):
        za = z_start + i * course_h
        zb = min(z_max, za + board_h)
        if zb <= za + 0.01:
            continue
        cuts = [(cx0, cx1) for cx0, cx1, cz0, cz1 in cutouts if zb > cz0 + 1e-4 and za < cz1 - 1e-4]
        for sx0, sx1 in _subtract_intervals((bx0, bx1), cuts):
            # Split long runs into ~2.8m-4.2m planks for butt-joint realism
            x_cur = sx0
            while x_cur < sx1 - 0.02:
                seg_len = min(sx1 - x_cur, rng.uniform(2.6, 4.2))
                if sx1 - (x_cur + seg_len) < 0.35:
                    seg_len = sx1 - x_cur
                px0, px1 = x_cur + 0.001, x_cur + seg_len - 0.001
                x_cur += seg_len
                if px1 <= px0 + 0.01:
                    continue
                tone = rng.uniform(0.15, 0.90)
                warp = rng.uniform(-0.0012, 0.0012)
                # Tapered clapboard cross-section: bottom protrudes +0.020, top +0.005
                yb_out = y_base + 0.020 + warp
                yt_out = y_base + 0.005 + warp * 0.5
                y_in = y_base
                vs = [
                    bm.verts.new((px0, y_in, za)),
                    bm.verts.new((px1, y_in, za)),
                    bm.verts.new((px1, yb_out, za)),
                    bm.verts.new((px0, yb_out, za)),
                    bm.verts.new((px0, y_in, zb)),
                    bm.verts.new((px1, y_in, zb)),
                    bm.verts.new((px1, yt_out, zb)),
                    bm.verts.new((px0, yt_out, zb)),
                ]
                for fverts in [(0, 1, 2, 3), (4, 7, 6, 5), (3, 2, 6, 7), (0, 3, 7, 4), (1, 5, 6, 2)]:
                    f = bm.faces.new([vs[k] for k in fverts])
                    for lp in f.loops:
                        lp[vcol_layer] = (tone, tone, tone, 1.0)
                        lp[uv_layer].uv = (lp.vert.co.x * 0.5, lp.vert.co.z * 0.5)

    # Side walls (x0 = -5.2 facing -X, x1 = +5.6 facing +X) with gable pitch up to ridge_z
    y_back = -6.5
    y_front = 0.003
    n_side = int(math.ceil((E["ridge_z"] - z_start) / course_h))
    for side_x, sign in ((E["x0"], -1.0), (E["x1"], +1.0)):
        for i in range(n_side):
            za = z_start + i * course_h
            zb = min(E["ridge_z"], za + board_h)
            # Intersect horizontal band [za, zb] with roof gable profile
            # roof_z(y) = eave_z + (ridge_z - eave_z) * (1 - |y + 3.25| / 3.73)
            if zb <= E["eave_z"]:
                ya, yb = y_back + 0.09, y_front - 0.09
            else:
                frac = max(0.0, (za - E["eave_z"]) / max(1e-5, E["ridge_z"] - E["eave_z"]))
                half_y = 3.73 * (1.0 - frac)
                ya = max(y_back + 0.09, -3.25 - half_y)
                yb = min(y_front - 0.09, -3.25 + half_y)
            if yb <= ya + 0.05:
                continue
            tone = rng.uniform(0.15, 0.90)
            warp = rng.uniform(-0.001, 0.001)
            x_in = side_x - sign * 0.002
            xb_out = side_x + sign * (0.018 + warp)
            xt_out = side_x + sign * (0.004 + warp * 0.5)
            # Clamp zb at endpoints to roof height so nothing pokes through roof
            zb_a = min(zb, _roof_z(ya) - 0.01)
            zb_b = min(zb, _roof_z(yb) - 0.01)
            if zb_a <= za + 0.005 or zb_b <= za + 0.005:
                continue
            vs = [
                bm.verts.new((x_in, ya, za)),
                bm.verts.new((x_in, yb, za)),
                bm.verts.new((xb_out, yb, za)),
                bm.verts.new((xb_out, ya, za)),
                bm.verts.new((x_in, ya, zb_a)),
                bm.verts.new((x_in, yb, zb_b)),
                bm.verts.new((xt_out, yb, zb_b)),
                bm.verts.new((xt_out, ya, zb_a)),
            ]
            faces = [(0, 1, 2, 3), (4, 7, 6, 5), (3, 2, 6, 7), (0, 3, 7, 4), (1, 5, 6, 2)]
            if sign < 0:
                faces = [tuple(reversed(f)) for f in faces]
            for fverts in faces:
                f = bm.faces.new([vs[k] for k in fverts])
                for lp in f.loops:
                    lp[vcol_layer] = (tone, tone, tone, 1.0)
                    lp[uv_layer].uv = (lp.vert.co.y * 0.5, lp.vert.co.z * 0.5)

    _new_mesh_obj("LapSiding", bm, col, mat_siding)

    # Solid sheathing backing outside SHELL bounds so no gaps appear behind siding/gable
    # SHELL occupies X[-3.74, 4.14], Y[-5.54, 0.0], Z[-0.10, 2.70]
    bm_sh = bmesh.new()
    # Left & right exterior wings (outside SHELL X)
    _add_box_uv(bm_sh, E["x0"], -3.76, -6.50, 0.003, -0.02, E["eave_z"], 0.5)
    _add_box_uv(bm_sh, 4.16, E["x1"], -6.50, 0.003, -0.02, E["eave_z"], 0.5)
    # Side wall structural thickness along X0 and X1 back to y=-6.5
    _add_box_uv(bm_sh, E["x0"], E["x0"] + 0.16, -6.50, 0.003, -0.02, E["eave_z"], 0.5)
    _add_box_uv(bm_sh, E["x1"] - 0.16, E["x1"], -6.50, 0.003, -0.02, E["eave_z"], 0.5)
    # Gable triangles at x0 and x1 (above z=2.76)
    for sx0, sx1 in ((E["x0"], E["x0"] + 0.14), (E["x1"] - 0.14, E["x1"])):
        y_a, y_b, y_m = -6.50, 0.003, -3.25
        z_a, z_b, z_m = _roof_z(y_a) - 0.01, _roof_z(y_b) - 0.01, E["ridge_z"] - 0.01
        v_l = [
            bm_sh.verts.new((sx0, y_a, E["eave_z"])),
            bm_sh.verts.new((sx0, y_b, E["eave_z"])),
            bm_sh.verts.new((sx0, y_b, z_b)),
            bm_sh.verts.new((sx0, y_m, z_m)),
            bm_sh.verts.new((sx0, y_a, z_a)),
        ]
        v_r = [bm_sh.verts.new((sx1, v.co.y, v.co.z)) for v in v_l]
        bm_sh.faces.new(v_l)
        bm_sh.faces.new(list(reversed(v_r)))
        for k in range(len(v_l)):
            kn = (k + 1) % len(v_l)
            bm_sh.faces.new([v_l[k], v_r[k], v_r[kn], v_l[kn]])
    _set_triplanar_uvs(bm_sh, 0.5)
    _new_mesh_obj("WallSheathing", bm_sh, col, mat_siding)

    # Vertical corner trim boards & exterior window/door casings, sills, drip caps
    bm_tr = bmesh.new()
    for cx0, cx1 in ((E["x0"] - 0.01, E["x0"] + 0.10), (E["x1"] - 0.10, E["x1"] + 0.01)):
        _add_box_uv(bm_tr, cx0, cx1, -0.02, 0.032, -0.01, E["eave_z"], 1.0)
        _add_box_uv(bm_tr, cx0, cx1, -6.51, -6.40, -0.01, E["eave_z"], 1.0)

    # Window exterior trims, sills, drip caps
    for W in (WL, WR):
        wx0, wx1 = W["x"] - W["w"] / 2.0, W["x"] + W["w"] / 2.0
        wz0, wz1 = W["z0"], W["z1"]
        # Side casings (outside cutout)
        _add_box_uv(bm_tr, wx0 - 0.095, wx0 - 0.002, 0.003, 0.038, wz0 - 0.04, wz1, 1.0)
        _add_box_uv(bm_tr, wx1 + 0.002, wx1 + 0.095, 0.003, 0.038, wz0 - 0.04, wz1, 1.0)
        # Head casing
        _add_box_uv(bm_tr, wx0 - 0.105, wx1 + 0.105, 0.003, 0.042, wz1 + 0.002, wz1 + 0.105, 1.0)
        # Metal/painted drip cap flashing above head casing
        _add_box_uv(bm_tr, wx0 - 0.115, wx1 + 0.115, 0.003, 0.062, wz1 + 0.105, wz1 + 0.125, 1.0)
        # Projecting sill below wz0
        _add_box_uv(bm_tr, wx0 - 0.125, wx1 + 0.125, 0.003, 0.072, wz0 - 0.055, wz0 - 0.002, 1.0)

    # Door exterior casing & drip cap (leaving x in [-0.475, +0.475] clear for DOOR)
    dx0, dx1, dz1 = D["x"] - D["w"] / 2.0, D["x"] + D["w"] / 2.0, D["h"]
    _add_box_uv(bm_tr, dx0 - 0.105, dx0 - 0.005, 0.003, 0.042, -0.028, dz1 + 0.005, 1.0)
    _add_box_uv(bm_tr, dx1 + 0.005, dx1 + 0.105, 0.003, 0.042, -0.028, dz1 + 0.005, 1.0)
    _add_box_uv(bm_tr, dx0 - 0.115, dx1 + 0.115, 0.003, 0.046, dz1 + 0.005, dz1 + 0.115, 1.0)
    _add_box_uv(bm_tr, dx0 - 0.125, dx1 + 0.125, 0.003, 0.065, dz1 + 0.115, dz1 + 0.135, 1.0)

    _new_mesh_obj("ExteriorTrim", bm_tr, col, mat_trim)


def _build_roof_and_gutters(col: bpy.types.Collection, mat_roof: bpy.types.Material, mat_trim: bpy.types.Material, mat_metal: bpy.types.Material) -> None:
    """Build gable roof, textured shingle/ribbed courses, ridge cap, soffit, fascia, gutter & downspouts."""
    E = L.HOUSE_EXT
    ov = E["eave_over"]
    rx0, rx1 = E["x0"] - ov, E["x1"] + ov
    ry_mid = -3.25
    ry_f = 0.0 + ov
    ry_b = -6.5 - ov
    z_eave = E["eave_z"]
    z_ridge = E["ridge_z"]
    thick = 0.13

    # Main roof deck & shingle courses
    bm_r = bmesh.new()
    # Solid roof deck on both slopes
    for y_edge in (ry_f, ry_b):
        p0 = Vector((rx0, y_edge, z_eave))
        p1 = Vector((rx1, y_edge, z_eave))
        p2 = Vector((rx1, ry_mid, z_ridge))
        p3 = Vector((rx0, ry_mid, z_ridge))
        # Outward normal thickness
        slope_dir = (p3 - p0).normalized()
        up_n = Vector((0.0, -slope_dir.z if y_edge > ry_mid else slope_dir.z, abs(slope_dir.y))).normalized()
        off = up_n * thick
        b_vs = [bm_r.verts.new(p) for p in (p0, p1, p2, p3)]
        t_vs = [bm_r.verts.new(p + off) for p in (p0, p1, p2, p3)]
        bm_r.faces.new(b_vs if y_edge < ry_mid else list(reversed(b_vs)))
        bm_r.faces.new(t_vs if y_edge > ry_mid else list(reversed(t_vs)))
        for k in range(4):
            kn = (k + 1) % 4
            bm_r.faces.new([b_vs[k], b_vs[kn], t_vs[kn], t_vs[k]])

        # Stepped shingle / architectural rib courses along slope for crisp shadow lines
        slope_vec = p3 - p0
        slope_len = slope_vec.length
        n_courses = 18
        step_u = slope_len / n_courses
        for c in range(n_courses):
            u0 = c / n_courses
            u1 = (c + 1) / n_courses
            q0 = p0.lerp(p3, u0) + off
            q1 = p1.lerp(p2, u0) + off
            q2 = p1.lerp(p2, u1) + off + up_n * 0.020
            q3 = p0.lerp(p3, u1) + off + up_n * 0.020
            # Slight front lip
            q0b = q0 + up_n * 0.022
            q1b = q1 + up_n * 0.022
            v0, v1, v2, v3, v0b, v1b = [bm_r.verts.new(pt) for pt in (q0, q1, q2, q3, q0b, q1b)]
            bm_r.faces.new([v0b, v1b, v2, v3] if y_edge > ry_mid else [v1b, v0b, v3, v2])
            bm_r.faces.new([v0, v1, v1b, v0b] if y_edge > ry_mid else [v1, v0, v0b, v1b])

    # Ridge cap
    _add_box_uv(bm_r, rx0 - 0.01, rx1 + 0.01, ry_mid - 0.14, ry_mid + 0.14, z_ridge + 0.08, z_ridge + 0.17, 0.5)
    _set_triplanar_uvs(bm_r, 0.5)
    _new_mesh_obj("GableRoof", bm_r, col, mat_roof)

    # Soffit & Fascia (cream trim)
    bm_sf = bmesh.new()
    # Horizontal back eave soffit (y in [0.003, ry_f], z in [z_eave-0.02, z_eave])
    _add_box_uv(bm_sf, rx0, rx1, 0.003, ry_f, z_eave - 0.02, z_eave + 0.02, 1.0)
    # Front eave soffit
    _add_box_uv(bm_sf, rx0, rx1, ry_b, -6.5, z_eave - 0.02, z_eave + 0.02, 1.0)
    # Fascia boards along both eaves
    _add_box_uv(bm_sf, rx0, rx1, ry_f - 0.025, ry_f + 0.015, z_eave - 0.04, z_eave + 0.12, 1.0)
    _add_box_uv(bm_sf, rx0, rx1, ry_b - 0.015, ry_b + 0.025, z_eave - 0.04, z_eave + 0.12, 1.0)
    # Rake fascia along X0 and X1 gable ends
    for fx0, fx1 in ((rx0 - 0.01, rx0 + 0.03), (rx1 - 0.03, rx1 + 0.01)):
        for y_e in (ry_f, ry_b):
            z0 = z_eave - 0.03
            z1 = z_ridge - 0.02
            vs = [
                bm_sf.verts.new((fx0, y_e, z0)),
                bm_sf.verts.new((fx1, y_e, z0)),
                bm_sf.verts.new((fx1, ry_mid, z1)),
                bm_sf.verts.new((fx0, ry_mid, z1)),
                bm_sf.verts.new((fx0, y_e, z0 + 0.15)),
                bm_sf.verts.new((fx1, y_e, z0 + 0.15)),
                bm_sf.verts.new((fx1, ry_mid, z1 + 0.15)),
                bm_sf.verts.new((fx0, ry_mid, z1 + 0.15)),
            ]
            for fverts in [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (0, 3, 2, 1)]:
                bm_sf.faces.new([vs[k] for k in fverts])
    _set_triplanar_uvs(bm_sf, 1.0)
    _new_mesh_obj("SoffitFascia", bm_sf, col, mat_trim)

    # K-style aluminum gutter along back eave + corner downspouts
    bm_gt = bmesh.new()
    gy0, gy1 = ry_f + 0.015, ry_f + 0.115
    gz0, gz1 = z_eave - 0.03, z_eave + 0.065
    # U-channel gutter trough
    _add_box_uv(bm_gt, rx0 - 0.01, rx1 + 0.01, gy0, gy1, gz0, gz0 + 0.012, 1.0)
    _add_box_uv(bm_gt, rx0 - 0.01, rx1 + 0.01, gy0, gy0 + 0.010, gz0, gz1, 1.0)
    _add_box_uv(bm_gt, rx0 - 0.01, rx1 + 0.01, gy1 - 0.010, gy1, gz0, gz1, 1.0)
    _add_box_uv(bm_gt, rx0 - 0.01, rx0 + 0.005, gy0, gy1, gz0, gz1, 1.0)
    _add_box_uv(bm_gt, rx1 - 0.005, rx1 + 0.01, gy0, gy1, gz0, gz1, 1.0)

    # Corner downspouts (left & right corners of back wall)
    for dx in (E["x0"] + 0.12, E["x1"] - 0.12):
        # Upper angled drop from gutter (y=ry_f+0.06, z=gz0) to wall (y=0.05, z=2.36)
        n_seg = 6
        pts = [
            Vector((dx, ry_f + 0.06, gz0)),
            Vector((dx, ry_f + 0.06, gz0 - 0.08)),
            Vector((dx, 0.055, 2.38)),
            Vector((dx, 0.055, -0.08)),
            Vector((dx, 0.24, -0.13)),  # kickout splash elbow onto concrete/edge
        ]
        hw = 0.032
        for a, b in zip(pts[:-1], pts[1:]):
            mid = 0.5 * (a + b)
            dvec = b - a
            length = dvec.length
            # Simple oriented rectangular segment
            if abs(dvec.y) > abs(dvec.z) * 0.5:
                # Angled segment: build prism between cross-sections
                va = [bm_gt.verts.new((a.x + sx, a.y + sy, a.z)) for sx, sy in ((-hw, -hw), (hw, -hw), (hw, hw), (-hw, hw))]
                vb = [bm_gt.verts.new((b.x + sx, b.y + sy, b.z)) for sx, sy in ((-hw, -hw), (hw, -hw), (hw, hw), (-hw, hw))]
                for k in range(4):
                    kn = (k + 1) % 4
                    bm_gt.faces.new([va[k], va[kn], vb[kn], vb[k]])
                bm_gt.faces.new(list(reversed(va)))
                bm_gt.faces.new(vb)
            else:
                _add_box_uv(bm_gt, dx - hw, dx + hw, a.y - hw, a.y + hw, min(a.z, b.z), max(a.z, b.z), 1.0)
        # Wall mounting straps
        for sz in (0.45, 1.35, 2.20):
            _add_box_uv(bm_gt, dx - 0.055, dx + 0.055, 0.015, 0.092, sz - 0.012, sz + 0.012, 1.0)

    _set_triplanar_uvs(bm_gt, 1.0)
    _new_mesh_obj("GutterDownspout", bm_gt, col, mat_metal)


def _build_porch_sconce(col: bpy.types.Collection, mat_metal: bpy.types.Material) -> None:
    """Exterior lantern sconce beside the back door (unlit / OFF, zero lights)."""
    D = L.DOOR
    sx = D["x"] - D["w"] / 2.0 - 0.22
    sy = 0.025
    sz = 1.72

    bm = bmesh.new()
    # Wall backplate
    _add_box_uv(bm, sx - 0.055, sx + 0.055, 0.005, sy + 0.02, sz - 0.09, sz + 0.09, 1.0)
    # Arm extending +Y
    _add_box_uv(bm, sx - 0.014, sx + 0.014, sy + 0.01, sy + 0.11, sz + 0.02, sz + 0.048, 1.0)
    # Lantern cap & base
    _add_box_uv(bm, sx - 0.065, sx + 0.065, sy + 0.06, sy + 0.18, sz + 0.05, sz + 0.075, 1.0)
    _add_box_uv(bm, sx - 0.045, sx + 0.045, sy + 0.08, sy + 0.16, sz + 0.075, sz + 0.105, 1.0)
    _add_box_uv(bm, sx - 0.060, sx + 0.060, sy + 0.065, sy + 0.175, sz - 0.16, sz - 0.14, 1.0)
    # 4 corner cage bars
    for cx in (sx - 0.055, sx + 0.055):
        for cy in (sy + 0.070, sy + 0.170):
            _add_box_uv(bm, cx - 0.006, cx + 0.006, cy - 0.006, cy + 0.006, sz - 0.14, sz + 0.05, 1.0)
    _new_mesh_obj("PorchSconce", bm, col, mat_metal)

    # Clear glass cylinder inside sconce (OFF)
    mat_glass = bpy.data.materials.new(PREFIX + "SconceGlass_Mat")
    mat_glass.use_nodes = True
    bsdf = mat_glass.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.94, 0.95, 0.95, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.08
    bsdf.inputs["Transmission Weight"].default_value = 0.92
    bsdf.inputs["IOR"].default_value = 1.50
    bm_gl = bmesh.new()
    bmesh.ops.create_cone(
        bm_gl,
        cap_ends=True,
        cap_tris=False,
        segments=20,
        radius1=0.042,
        radius2=0.042,
        depth=0.18,
    )
    bmesh.ops.translate(bm_gl, verts=bm_gl.verts, vec=(sx, sy + 0.12, sz - 0.045))
    _new_mesh_obj("PorchSconceGlass", bm_gl, col, mat_glass)


def _build_patio_and_step(col: bpy.types.Collection, mat_conc: bpy.types.Material) -> None:
    """Build worn concrete patio (layout.PATIO, z=-0.15) with expansion joints, foundation plinth, and chipped threshold step."""
    P, E, D = L.PATIO, L.HOUSE_EXT, L.DOOR

    # 1. Concrete Patio Slabs (4 x 2 grid with 6mm beveled expansion joints)
    bm_p = bmesh.new()
    nx, ny = 4, 2
    gap = 0.008
    dx = (P["x1"] - P["x0"]) / nx
    dy = (P["y1"] - P["y0"]) / ny
    rng = random.Random(77)

    # Sub-base concrete below joint depth so joints don't show void
    _add_box_uv(bm_p, P["x0"] + 0.005, P["x1"] - 0.005, P["y0"] + 0.005, P["y1"] - 0.005, -0.32, P["z"] - 0.012, 0.5)

    for ix in range(nx):
        for iy in range(ny):
            sx0 = P["x0"] + ix * dx + (gap * 0.5 if ix > 0 else 0.0)
            sx1 = P["x0"] + (ix + 1) * dx - (gap * 0.5 if ix < nx - 1 else 0.0)
            sy0 = max(0.003, P["y0"] + iy * dy + (gap * 0.5 if iy > 0 else 0.0))
            sy1 = min(P["y1"] - 0.003, P["y0"] + (iy + 1) * dy - (gap * 0.5 if iy < ny - 1 else 0.0))
            z_top = P["z"] + rng.uniform(-0.0015, 0.0015)
            faces = _add_box_uv(bm_p, sx0, sx1, sy0, sy1, P["z"] - 0.015, z_top, 0.45)
            # Bevel top edges slightly for expansion joint groove
            top_edges = [e for e in faces[1].edges]
            bmesh.ops.bevel(bm_p, geom=top_edges, offset=0.005, segments=1, affect="EDGES")

    _set_triplanar_uvs(bm_p, 0.48)
    _new_mesh_obj("ConcretePatio", bm_p, col, mat_conc)

    # 2. House Foundation Plinth along back wall & side walls (z=-0.32..0.0, except DOOR threshold z=-0.32..-0.15)
    bm_pl = bmesh.new()
    # Left of door
    _add_box_uv(bm_pl, E["x0"] - 0.01, -0.60, 0.003, 0.045, -0.32, -0.003, 0.6)
    # Right of door
    _add_box_uv(bm_pl, 0.60, E["x1"] + 0.01, 0.003, 0.045, -0.32, -0.003, 0.6)
    # Side plinths back to y=-6.5 (strictly outside SHELL X[-3.74, 4.14])
    _add_box_uv(bm_pl, E["x0"] - 0.02, E["x0"] + 0.16, -6.50, 0.045, -0.32, -0.003, 0.6)
    _add_box_uv(bm_pl, E["x1"] - 0.16, E["x1"] + 0.02, -6.50, 0.045, -0.32, -0.003, 0.6)
    _set_triplanar_uvs(bm_pl, 0.55)
    _new_mesh_obj("FoundationPlinth", bm_pl, col, mat_conc)

    # 3. Chipped Concrete Threshold Step at back door (z=-0.15..-0.032)
    bm_st = bmesh.new()
    st_x0, st_x1 = D["x"] - 0.62, D["x"] + 0.62
    st_y0, st_y1 = 0.003, 0.42
    st_z0, st_z1 = P["z"], -0.032
    bmesh.ops.create_cube(bm_st, size=1.0)
    bmesh.ops.scale(bm_st, vec=(st_x1 - st_x0, st_y1 - st_y0, st_z1 - st_z0), verts=bm_st.verts)
    bmesh.ops.translate(bm_st, vec=(0.5 * (st_x0 + st_x1), 0.5 * (st_y0 + st_y1), 0.5 * (st_z0 + st_z1)), verts=bm_st.verts)
    # Subdivide step so front edge has genuine organic chips and bevel
    bmesh.ops.subdivide_edges(bm_st, edges=bm_st.edges[:], cuts=6, use_grid_fill=True)
    rng_st = random.Random(909)
    for v in bm_st.verts:
        # Chip the front top nosing (near y=st_y1, z=st_z1)
        near_front = max(0.0, 1.0 - abs(v.co.y - st_y1) / 0.06)
        near_top = max(0.0, 1.0 - abs(v.co.z - st_z1) / 0.04)
        edge_w = near_front * near_top
        if edge_w > 0.15:
            # Localized chip divot near x=-0.18 and x=+0.28 plus micro wear
            c1 = math.exp(-((v.co.x + 0.18) / 0.06) ** 2)
            c2 = math.exp(-((v.co.x - 0.28) / 0.045) ** 2)
            chip = (0.014 * c1 + 0.010 * c2 + rng_st.uniform(0.0, 0.004)) * edge_w
            v.co.y -= chip * 0.7
            v.co.z -= chip
    _set_triplanar_uvs(bm_st, 0.8)
    _new_mesh_obj("ThresholdStep", bm_st, col, mat_conc)


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    col = bpy.data.collections.new("EXTERIOR")
    sc.collection.children.link(col)

    mat_siding = _make_siding_mat()
    mat_trim = _make_trim_mat("TrimCream_Mat", (0.76, 0.74, 0.68), rough=0.48, grime_seed=17.0)
    mat_metal = _make_trim_mat("DarkBronzeMetal_Mat", (0.11, 0.11, 0.10), rough=0.42, metal=0.65, grime_seed=23.0)
    mat_conc = _make_concrete_mat()
    mat_roof = _make_roof_mat()

    _build_lap_siding(col, mat_siding, mat_trim)
    _build_roof_and_gutters(col, mat_roof, mat_trim, mat_metal)
    _build_porch_sconce(col, mat_metal)
    _build_patio_and_step(col, mat_conc)

    # Prefix any shared/nodegroup datablocks cleanly
    for ng in bpy.data.node_groups:
        if not ng.name.startswith(PREFIX):
            ng.name = PREFIX + ng.name
    bpy.ops.outliner.orphans_purge(do_local_ids=True, do_linked_ids=True, do_recursive=True)

    OUT_BLEND.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT_BLEND.with_suffix(".tmp.blend")
    bpy.ops.wm.save_as_mainfile(filepath=str(tmp), compress=True, relative_remap=True)
    os.replace(tmp, OUT_BLEND)
    print(f"Saved {OUT_BLEND} ({OUT_BLEND.stat().st_size / 1e6:.2f} MB, {len(col.all_objects)} objects)")
    return 0


if __name__ == "__main__":
    os._exit(main())
