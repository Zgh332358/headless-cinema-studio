"""Build publish/DOOR.blend — Back door frame, casings, weatherstripping, brushed aluminium/oak threshold,
and door leaf fixed OPEN at 95 deg inward around hinge (0.47, -0.14, 0.0) with 6-pane shadow-transparent
glass, lower recessed panels, 3 brass hinges, weathered brass lever handle + deadbolt.

Run:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python work\\DOOR\\build.py
"""
from __future__ import annotations

import json
import math
import os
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

PREFIX = "DOOR_"


def load_tex(rel_from_root: str, colorspace: str = "sRGB") -> bpy.types.Image:
    abs_path = (ROOT / rel_from_root).resolve()
    if not abs_path.is_file():
        raise FileNotFoundError(f"Missing texture: {abs_path}")
    im = bpy.data.images.load(str(abs_path), check_existing=True)
    im.name = PREFIX + abs_path.stem
    im.filepath = "//../" + rel_from_root.replace("\\", "/")
    im.colorspace_settings.name = colorspace
    return im


def make_obj(name: str, bm: bmesh.types.BMesh, mat: bpy.types.Material, col: bpy.types.Collection) -> bpy.types.Object:
    me = bpy.data.meshes.new(PREFIX + name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    ob = bpy.data.objects.new(PREFIX + name, me)
    col.objects.link(ob)
    return ob


def add_box(
    bm: bmesh.types.BMesh,
    x0: float,
    x1: float,
    y0: float,
    y1: float,
    z0: float,
    z1: float,
    bevel_w: float = 0.0,
    bevel_seg: int = 1,
) -> list[bmesh.types.BMFace]:
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    z0, z1 = sorted((z0, z1))
    cx, cy, cz = (x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5
    dx, dy, dz = x1 - x0, y1 - y0, z1 - z0
    res = bmesh.ops.create_cube(bm, size=1.0)
    verts = res["verts"]
    for v in verts:
        v.co.x = cx + v.co.x * dx
        v.co.y = cy + v.co.y * dy
        v.co.z = cz + v.co.z * dz
    cube_faces = list({f for v in verts for f in v.link_faces})
    if bevel_w > 0.0:
        edges = list({e for v in verts for e in v.link_edges})
        bev = bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=bevel_w,
            offset_type="OFFSET",
            segments=bevel_seg,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
        return [f for f in cube_faces if f.is_valid] + [f for f in bev.get("faces", ()) if f.is_valid]
    return cube_faces


def build_materials() -> dict[str, bpy.types.Material]:
    mats: dict[str, bpy.types.Material] = {}

    oak_diff = load_tex("assets/ph/oak_veneer_01/oak_veneer_01_Diffuse_2k.jpg", "sRGB")
    oak_rough = load_tex("assets/ph/oak_veneer_01/oak_veneer_01_Rough_2k.jpg", "Non-Color")
    oak_nor = load_tex("assets/ph/oak_veneer_01/oak_veneer_01_nor_gl_2k.jpg", "Non-Color")
    oak_ao = load_tex("assets/ph/oak_veneer_01/oak_veneer_01_AO_2k.jpg", "Non-Color")

    imp_op = load_tex("assets/acg/SurfaceImperfections003_2K/SurfaceImperfections003_2K-JPG_Opacity.jpg", "Non-Color")
    imp_nor = load_tex("assets/acg/SurfaceImperfections003_2K/SurfaceImperfections003_2K-JPG_NormalGL.jpg", "Non-Color")

    # 1. Warm Stained Solid Oak Door Leaf & Oak Threshold Lip
    m_oak = bpy.data.materials.new(PREFIX + "Mat_DoorOak")
    m_oak.use_nodes = True
    nt = m_oak.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Specular IOR Level"].default_value = 0.45
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.3, 1.3, 1.3)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])

    t_diff = nt.nodes.new("ShaderNodeTexImage")
    t_diff.image = oak_diff
    t_diff.projection = "BOX"
    t_diff.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_diff.inputs["Vector"])

    t_ao = nt.nodes.new("ShaderNodeTexImage")
    t_ao.image = oak_ao
    t_ao.projection = "BOX"
    t_ao.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_ao.inputs["Vector"])

    ao_mix = nt.nodes.new("ShaderNodeMix")
    ao_mix.data_type = "RGBA"
    ao_mix.blend_type = "MULTIPLY"
    ao_mix.inputs["Factor"].default_value = 0.35
    nt.links.new(t_diff.outputs["Color"], ao_mix.inputs[6])
    nt.links.new(t_ao.outputs["Color"], ao_mix.inputs[7])

    hsv = nt.nodes.new("ShaderNodeHueSaturation")
    hsv.inputs["Saturation"].default_value = 1.05
    hsv.inputs["Value"].default_value = 0.86
    nt.links.new(ao_mix.outputs[2], hsv.inputs["Color"])
    nt.links.new(hsv.outputs["Color"], bsdf.inputs["Base Color"])

    t_rough = nt.nodes.new("ShaderNodeTexImage")
    t_rough.image = oak_rough
    t_rough.projection = "BOX"
    t_rough.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_rough.inputs["Vector"])
    rm = nt.nodes.new("ShaderNodeMapRange")
    rm.inputs["To Min"].default_value = 0.30
    rm.inputs["To Max"].default_value = 0.56
    nt.links.new(t_rough.outputs["Color"], rm.inputs["Value"])
    nt.links.new(rm.outputs["Result"], bsdf.inputs["Roughness"])

    t_nor = nt.nodes.new("ShaderNodeTexImage")
    t_nor.image = oak_nor
    t_nor.projection = "BOX"
    t_nor.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_nor.inputs["Vector"])
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.50
    nt.links.new(t_nor.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(m_oak, dust=0.18, smudge=0.38, breakup=0.22, seed=101.0)
    mats["oak"] = m_oak

    # 2. Painted Frame & Casings (matching SHELL trim off-white satin)
    m_frame = bpy.data.materials.new(PREFIX + "Mat_FramePaint")
    m_frame.use_nodes = True
    nt = m_frame.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.63, 0.61, 0.57, 1.0)
    bsdf.inputs["Specular IOR Level"].default_value = 0.48
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.5, 1.5, 1.5)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])

    t_imp_r = nt.nodes.new("ShaderNodeTexImage")
    t_imp_r.image = imp_op
    t_imp_r.projection = "BOX"
    t_imp_r.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_imp_r.inputs["Vector"])
    rm_f = nt.nodes.new("ShaderNodeMapRange")
    rm_f.inputs["To Min"].default_value = 0.34
    rm_f.inputs["To Max"].default_value = 0.50
    nt.links.new(t_imp_r.outputs["Color"], rm_f.inputs["Value"])
    nt.links.new(rm_f.outputs["Result"], bsdf.inputs["Roughness"])

    t_imp_n = nt.nodes.new("ShaderNodeTexImage")
    t_imp_n.image = imp_nor
    t_imp_n.projection = "BOX"
    t_imp_n.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_imp_n.inputs["Vector"])
    nm_f = nt.nodes.new("ShaderNodeNormalMap")
    nm_f.inputs["Strength"].default_value = 0.08
    nt.links.new(t_imp_n.outputs["Color"], nm_f.inputs["Color"])
    nt.links.new(nm_f.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(m_frame, dust=0.22, smudge=0.30, breakup=0.16, seed=102.0)
    mats["frame"] = m_frame

    # 3. Weatherstripping (dark matte EPDM rubber)
    m_seal = bpy.data.materials.new(PREFIX + "Mat_Weatherstrip")
    m_seal.use_nodes = True
    bsdf_s = m_seal.node_tree.nodes["Principled BSDF"]
    bsdf_s.inputs["Base Color"].default_value = (0.045, 0.045, 0.048, 1.0)
    bsdf_s.inputs["Roughness"].default_value = 0.78
    grime_lib.dress(m_seal, dust=0.15, smudge=0.25, breakup=0.10, seed=103.0)
    mats["seal"] = m_seal

    # 4. Brushed Aluminium Threshold
    m_alu = bpy.data.materials.new(PREFIX + "Mat_BrushedAluminium")
    m_alu.use_nodes = True
    nt = m_alu.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.58, 0.59, 0.60, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.96
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.5, 45.0, 1.5)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 6.0
    noise.inputs["Detail"].default_value = 8.0
    nt.links.new(mp.outputs["Vector"], noise.inputs["Vector"])
    rm_a = nt.nodes.new("ShaderNodeMapRange")
    rm_a.inputs["From Min"].default_value = 0.3
    rm_a.inputs["From Max"].default_value = 0.7
    rm_a.inputs["To Min"].default_value = 0.28
    rm_a.inputs["To Max"].default_value = 0.46
    nt.links.new(noise.outputs["Fac"], rm_a.inputs["Value"])
    nt.links.new(rm_a.outputs["Result"], bsdf.inputs["Roughness"])

    grime_lib.dress(m_alu, dust=0.20, smudge=0.42, breakup=0.20, seed=104.0)
    mats["alu"] = m_alu

    # 5. Weathered Brass (Hinges, Lever Handle, Deadbolt, Strike Plates)
    m_brass = bpy.data.materials.new(PREFIX + "Mat_WeatheredBrass")
    m_brass.use_nodes = True
    nt = m_brass.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.54, 0.39, 0.16, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.94
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (6.0, 6.0, 6.0)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    t_imp_b = nt.nodes.new("ShaderNodeTexImage")
    t_imp_b.image = imp_op
    t_imp_b.projection = "BOX"
    t_imp_b.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_imp_b.inputs["Vector"])
    rm_b = nt.nodes.new("ShaderNodeMapRange")
    rm_b.inputs["To Min"].default_value = 0.24
    rm_b.inputs["To Max"].default_value = 0.44
    nt.links.new(t_imp_b.outputs["Color"], rm_b.inputs["Value"])
    nt.links.new(rm_b.outputs["Result"], bsdf.inputs["Roughness"])

    grime_lib.dress(m_brass, dust=0.14, smudge=0.50, breakup=0.28, seed=105.0)
    mats["brass"] = m_brass

    # 6. Shadow-Transparent Cycles Door Glass
    m_glass = bpy.data.materials.new(PREFIX + "Mat_DoorGlass")
    m_glass.use_nodes = True
    nt = m_glass.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    lp = nt.nodes.new("ShaderNodeLightPath")

    trans_sh = nt.nodes.new("ShaderNodeBsdfTransparent")
    trans_sh.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)

    trans_vis = nt.nodes.new("ShaderNodeBsdfTransparent")
    trans_vis.inputs["Color"].default_value = (0.95, 0.97, 0.96, 1.0)

    glossy = nt.nodes.new("ShaderNodeBsdfGlossy")
    glossy.inputs["Color"].default_value = (0.96, 0.98, 1.0, 1.0)

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.6, 1.6, 1.6)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    t_imp_g = nt.nodes.new("ShaderNodeTexImage")
    t_imp_g.image = imp_op
    t_imp_g.projection = "BOX"
    t_imp_g.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_imp_g.inputs["Vector"])
    rm_g = nt.nodes.new("ShaderNodeMapRange")
    rm_g.inputs["To Min"].default_value = 0.018
    rm_g.inputs["To Max"].default_value = 0.09
    nt.links.new(t_imp_g.outputs["Color"], rm_g.inputs["Value"])
    nt.links.new(rm_g.outputs["Result"], glossy.inputs["Roughness"])

    fresnel = nt.nodes.new("ShaderNodeFresnel")
    fresnel.inputs["IOR"].default_value = 1.51
    refl_scale = nt.nodes.new("ShaderNodeMath")
    refl_scale.operation = "MULTIPLY"
    nt.links.new(fresnel.outputs["Fac"], refl_scale.inputs[0])
    refl_scale.inputs[1].default_value = 0.65

    mix_vis = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(refl_scale.outputs["Value"], mix_vis.inputs["Fac"])
    nt.links.new(trans_vis.outputs["BSDF"], mix_vis.inputs[1])
    nt.links.new(glossy.outputs["BSDF"], mix_vis.inputs[2])

    mix_shad = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(lp.outputs["Is Shadow Ray"], mix_shad.inputs["Fac"])
    nt.links.new(mix_vis.outputs["Shader"], mix_shad.inputs[1])
    nt.links.new(trans_sh.outputs["BSDF"], mix_shad.inputs[2])
    nt.links.new(mix_shad.outputs["Shader"], out.inputs["Surface"])
    mats["glass"] = m_glass

    return mats


def build_frame_and_threshold(col: bpy.types.Collection, mats: dict[str, bpy.types.Material]) -> None:
    D = L.DOOR
    x0 = D["x"] - D["w"] * 0.5  # -0.47
    x1 = D["x"] + D["w"] * 0.5  # +0.47
    h = D["h"]                  # 2.06
    jt = 0.025                  # jamb thickness

    bm_frame = bmesh.new()
    # Left, Right, Top jambs filling y in [-0.16, 0.0]
    add_box(bm_frame, x0, x0 + jt, -0.162, 0.002, 0.006, h, bevel_w=0.001)
    add_box(bm_frame, x1 - jt, x1, -0.162, 0.002, 0.006, h, bevel_w=0.001)
    add_box(bm_frame, x0, x1, -0.162, 0.002, h - jt, h, bevel_w=0.001)

    # Doorstop rabbet (against exterior side of closed door y in [-0.096, -0.078])
    stop_t = 0.012
    add_box(bm_frame, x0 + jt, x0 + jt + stop_t, -0.096, -0.078, 0.010, h - jt, bevel_w=0.001)
    add_box(bm_frame, x1 - jt - stop_t, x1 - jt, -0.096, -0.078, 0.010, h - jt, bevel_w=0.001)
    add_box(bm_frame, x0 + jt, x1 - jt, -0.096, -0.078, h - jt - stop_t, h - jt, bevel_w=0.001)

    # Interior & exterior casings (5mm reveal from jamb inside edge; +X interior casing starts at +0.474 so open leaf clears!)
    cw, ct = 0.070, 0.015
    # Interior casings
    add_box(bm_frame, x0 - cw, x0 - 0.004, -0.16 - ct, -0.16, 0.0, h + cw, bevel_w=0.002)
    add_box(bm_frame, x1 + 0.004, x1 + cw, -0.16 - ct, -0.16, 0.0, h + cw, bevel_w=0.002)
    add_box(bm_frame, x0 - 0.004, x1 + 0.004, -0.16 - ct, -0.16, h + 0.004, h + cw, bevel_w=0.002)
    # Exterior casings
    add_box(bm_frame, x0 - cw, x0 - 0.004, 0.0, ct, 0.0, h + cw, bevel_w=0.002)
    add_box(bm_frame, x1 + 0.004, x1 + cw, 0.0, ct, 0.0, h + cw, bevel_w=0.002)
    add_box(bm_frame, x0 - 0.004, x1 + 0.004, 0.0, ct, h + 0.004, h + cw, bevel_w=0.002)

    make_obj("Frame_Casings", bm_frame, mats["frame"], col)

    # Weatherstripping along jamb stop
    bm_seal = bmesh.new()
    add_box(bm_seal, x0 + jt + 0.001, x0 + jt + stop_t - 0.001, -0.101, -0.096, 0.012, h - jt - 0.002)
    add_box(bm_seal, x1 - jt - stop_t + 0.001, x1 - jt - 0.001, -0.101, -0.096, 0.012, h - jt - 0.002)
    add_box(bm_seal, x0 + jt + 0.002, x1 - jt - 0.002, -0.101, -0.096, h - jt - stop_t + 0.001, h - jt - 0.001)
    make_obj("Weatherstripping", bm_seal, mats["seal"], col)

    # Threshold: brushed aluminium ribbed sill + oak interior transition lip
    bm_alu = bmesh.new()
    add_box(bm_alu, x0, x1, -0.125, 0.025, -0.012, 0.010, bevel_w=0.002, bevel_seg=2)
    # 3 subtle anti-slip ribs on aluminium sill
    for ry in (-0.085, -0.050, -0.015):
        add_box(bm_alu, x0 + 0.01, x1 - 0.01, ry - 0.004, ry + 0.004, 0.010, 0.012, bevel_w=0.0008)
    make_obj("Threshold_Aluminium", bm_alu, mats["alu"], col)

    bm_oak_thr = bmesh.new()
    add_box(bm_oak_thr, x0, x1, -0.165, -0.123, -0.012, 0.009, bevel_w=0.003, bevel_seg=2)
    make_obj("Threshold_Oak", bm_oak_thr, mats["oak"], col)

    # Strike plate on left jamb (x0 + jt) at handle & deadbolt height
    bm_strike = bmesh.new()
    add_box(bm_strike, x0 + jt - 0.002, x0 + jt + 0.002, -0.130, -0.105, D["handle_z"] - 0.032, D["handle_z"] + 0.032, bevel_w=0.0005)
    add_box(bm_strike, x0 + jt - 0.002, x0 + jt + 0.002, -0.130, -0.105, D["handle_z"] + 0.105, D["handle_z"] + 0.160, bevel_w=0.0005)
    make_obj("Jamb_StrikePlates", bm_strike, mats["brass"], col)


def build_door_leaf_and_hardware(col: bpy.types.Collection, mats: dict[str, bpy.types.Material], door_cfg: dict) -> None:
    D = L.DOOR
    hx, hy, hz = door_cfg["hinge"]
    open_rad = math.radians(float(door_cfg["open_deg"]))

    # Pivot empty at exact hinge axis (0.47, -0.14, 0.0), rotated +95 deg around Z
    pivot = bpy.data.objects.new(PREFIX + "HingePivot", None)
    pivot.empty_display_type = "PLAIN_AXES"
    pivot.empty_display_size = 0.10
    pivot.location = (hx, hy, hz)
    pivot.rotation_euler = (0.0, 0.0, open_rad)
    col.objects.link(pivot)

    # Local door leaf coordinates relative to hinge (0.47, -0.14, 0.0):
    # Closed jamb opening is x in [-0.445, +0.445] => local x in [-0.915, -0.025]
    # Leave 2mm clearance on each side => lx0 = -0.913, lx1 = -0.027 (0.886m wide)
    lx0, lx1 = -0.913, -0.027
    ly0, ly1 = 0.000, 0.044  # 44mm thick leaf
    lz0, lz1 = 0.013, D["h"] - 0.029  # clears threshold & head jamb

    stile_w = 0.115
    bot_rail_h = 0.210
    mid_rail_z0, mid_rail_z1 = 0.855, 0.995
    top_rail_h = 0.120

    bm_leaf = bmesh.new()
    # Left & right stiles
    add_box(bm_leaf, lx0, lx0 + stile_w, ly0, ly1, lz0, lz1, bevel_w=0.0018)
    add_box(bm_leaf, lx1 - stile_w, lx1, ly0, ly1, lz0, lz1, bevel_w=0.0018)
    # Bottom, middle (lock), top rails
    ix0, ix1 = lx0 + stile_w, lx1 - stile_w
    add_box(bm_leaf, ix0, ix1, ly0, ly1, lz0, lz0 + bot_rail_h, bevel_w=0.0015)
    add_box(bm_leaf, ix0, ix1, ly0, ly1, mid_rail_z0, mid_rail_z1, bevel_w=0.0015)
    add_box(bm_leaf, ix0, ix1, ly0, ly1, lz1 - top_rail_h, lz1, bevel_w=0.0015)

    # Lower 2 recessed panels (left & right with center mullion)
    pz0, pz1 = lz0 + bot_rail_h, mid_rail_z0
    mc_x = (ix0 + ix1) * 0.5
    mul_w = 0.070
    add_box(bm_leaf, mc_x - mul_w * 0.5, mc_x + mul_w * 0.5, ly0, ly1, pz0, pz1, bevel_w=0.0015)
    for px0, px1 in ((ix0, mc_x - mul_w * 0.5), (mc_x + mul_w * 0.5, ix1)):
        # Recessed panel core
        add_box(bm_leaf, px0, px1, ly0 + 0.012, ly1 - 0.012, pz0, pz1)
        # Raised inner bevel panel (both faces)
        add_box(bm_leaf, px0 + 0.022, px1 - 0.022, ly0 + 0.006, ly1 - 0.006, pz0 + 0.024, pz1 - 0.024, bevel_w=0.006, bevel_seg=2)

    # Upper 6-pane window section (2 columns x 3 rows) with wood muntins
    gz0, gz1 = mid_rail_z1, lz1 - top_rail_h
    munt_w = 0.020
    # 1 vertical center muntin
    add_box(bm_leaf, mc_x - munt_w * 0.5, mc_x + munt_w * 0.5, ly0 + 0.006, ly1 - 0.006, gz0, gz1, bevel_w=0.0015)
    # 2 horizontal muntins
    gh = gz1 - gz0
    mz_list = [gz0 + gh / 3.0, gz0 + 2.0 * gh / 3.0]
    for mz in mz_list:
        add_box(bm_leaf, ix0, ix1, ly0 + 0.006, ly1 - 0.006, mz - munt_w * 0.5, mz + munt_w * 0.5, bevel_w=0.0015)

    # Glazing stop trim around glass perimeter
    add_box(bm_leaf, ix0, ix0 + 0.010, ly0 + 0.008, ly1 - 0.008, gz0, gz1, bevel_w=0.001)
    add_box(bm_leaf, ix1 - 0.010, ix1, ly0 + 0.008, ly1 - 0.008, gz0, gz1, bevel_w=0.001)
    add_box(bm_leaf, ix0, ix1, ly0 + 0.008, ly1 - 0.008, gz0, gz0 + 0.010, bevel_w=0.001)
    add_box(bm_leaf, ix0, ix1, ly0 + 0.008, ly1 - 0.008, gz1 - 0.010, gz1, bevel_w=0.001)

    leaf_obj = make_obj("Leaf_Wood", bm_leaf, mats["oak"], col)
    leaf_obj.parent = pivot

    # 6 Glass panes inside upper section
    bm_glass = bmesh.new()
    cols_x = [(ix0 + 0.008, mc_x - munt_w * 0.45), (mc_x + munt_w * 0.45, ix1 - 0.008)]
    rows_z = [(gz0 + 0.008, mz_list[0] - munt_w * 0.45), (mz_list[0] + munt_w * 0.45, mz_list[1] - munt_w * 0.45), (mz_list[1] + munt_w * 0.45, gz1 - 0.008)]
    for gx0, gx1 in cols_x:
        for rz0, rz1 in rows_z:
            add_box(bm_glass, gx0, gx1, (ly0 + ly1) * 0.5 - 0.003, (ly0 + ly1) * 0.5 + 0.003, rz0, rz1)
    glass_obj = make_obj("Leaf_Glass", bm_glass, mats["glass"], col)
    glass_obj.parent = pivot

    # Brass Lever Handle + Escutcheon + Deadbolt (at handle_x = -0.39 => local x = -0.86)
    bm_hw = bmesh.new()
    hlx = D["handle_x"] - hx  # -0.86
    hlz = D["handle_z"]       # 0.96

    # Escutcheon plates + Lever handles on both faces (ly0 interior, ly1 exterior)
    for face_y, sgn in ((ly0, -1.0), (ly1, 1.0)):
        # Main escutcheon plate
        add_box(bm_hw, hlx - 0.022, hlx + 0.022, face_y + (sgn * 0.006 if sgn > 0 else 0.0), face_y + (0.0 if sgn > 0 else sgn * 0.006), hlz - 0.055, hlz + 0.055, bevel_w=0.0015)
        # Spindle collar
        res_c = bmesh.ops.create_cone(bm_hw, cap_ends=True, cap_tris=False, segments=20, radius1=0.014, radius2=0.012, depth=0.030)
        for v in res_c["verts"]:
            v.co = Vector((hlx + v.co.x, face_y + sgn * (0.018 + v.co.z), hlz + v.co.y))
        # Curved lever bar extending toward hinge (+X)
        add_box(bm_hw, hlx - 0.008, hlx + 0.115, face_y + sgn * 0.034, face_y + sgn * 0.048, hlz - 0.009, hlz + 0.009, bevel_w=0.0035, bevel_seg=2)
        # Deadbolt rosette above handle (z = hlz + 0.135)
        dz = hlz + 0.135
        res_d = bmesh.ops.create_cone(bm_hw, cap_ends=True, cap_tris=False, segments=24, radius1=0.028, radius2=0.024, depth=0.012)
        for v in res_d["verts"]:
            v.co = Vector((hlx + v.co.x, face_y + sgn * (0.006 + v.co.z), dz + v.co.y))
        # Thumbturn on interior, keyhole cylinder on exterior
        if sgn < 0:
            add_box(bm_hw, hlx - 0.005, hlx + 0.005, face_y - 0.026, face_y - 0.010, dz - 0.015, dz + 0.015, bevel_w=0.002)
        else:
            res_k = bmesh.ops.create_cone(bm_hw, cap_ends=True, cap_tris=False, segments=20, radius1=0.014, radius2=0.014, depth=0.010)
            for v in res_k["verts"]:
                v.co = Vector((hlx + v.co.x, face_y + 0.014 + v.co.z, dz + v.co.y))

    # Latch faceplate on strike edge (lx0)
    add_box(bm_hw, lx0 - 0.002, lx0 + 0.002, (ly0 + ly1) * 0.5 - 0.011, (ly0 + ly1) * 0.5 + 0.011, hlz - 0.028, hlz + 0.028, bevel_w=0.0005)
    add_box(bm_hw, lx0 - 0.002, lx0 + 0.002, (ly0 + ly1) * 0.5 - 0.011, (ly0 + ly1) * 0.5 + 0.011, hlz + 0.110, hlz + 0.160, bevel_w=0.0005)

    hw_obj = make_obj("Hardware_HandleDeadbolt", bm_hw, mats["brass"], col)
    hw_obj.parent = pivot

    # 3 Brass Hinges (in world space centered right on hinge line (hx, hy))
    bm_hinges = bmesh.new()
    for h_z in (0.26, 1.03, 1.80):
        # Hinge pin & 3 knuckles at (hx, hy)
        res_pin = bmesh.ops.create_cone(bm_hinges, cap_ends=True, cap_tris=False, segments=20, radius1=0.0075, radius2=0.0075, depth=0.102)
        for v in res_pin["verts"]:
            v.co = Vector((hx + v.co.x, hy + v.co.y, h_z + v.co.z))
        # Jamb leaf wing (attached to +X jamb x = hx - 0.025)
        add_box(bm_hinges, hx - 0.027, hx - 0.002, hy, hy + 0.042, h_z - 0.046, h_z + 0.046, bevel_w=0.001)
    hinges_obj = make_obj("Hardware_Hinges", bm_hinges, mats["brass"], col)

    # Door-side hinge leaves parented to pivot
    bm_hleaf = bmesh.new()
    for h_z in (0.26, 1.03, 1.80):
        add_box(bm_hleaf, lx1 - 0.002, lx1 + 0.026, ly0, ly1, h_z - 0.046, h_z + 0.046, bevel_w=0.001)
    hleaf_obj = make_obj("Hardware_HingeLeaves", bm_hleaf, mats["brass"], col)
    hleaf_obj.parent = pivot


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene

    door_json_path = ROOT / "core" / "door.json"
    door_cfg = json.loads(door_json_path.read_text(encoding="utf-8"))

    col = bpy.data.collections.new("DOOR")
    sc.collection.children.link(col)

    mats = build_materials()
    build_frame_and_threshold(col, mats)
    build_door_leaf_and_hardware(col, mats, door_cfg)

    for kind in ("objects", "meshes", "materials", "images", "node_groups", "curves"):
        for db in getattr(bpy.data, kind, ()):
            if not db.name.startswith(PREFIX):
                db.name = PREFIX + db.name

    out = ROOT / "publish" / "DOOR.blend"
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp.blend")
    bpy.ops.wm.save_as_mainfile(filepath=str(tmp), compress=True, relative_remap=False)
    os.replace(tmp, out)
    print(f"Published {out} ({len(col.all_objects)} objects)")
    return 0


if __name__ == "__main__":
    os._exit(main())
