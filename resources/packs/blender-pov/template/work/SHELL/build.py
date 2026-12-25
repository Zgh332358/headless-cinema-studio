"""Build publish/SHELL.blend — Light-tight interior shell, staggered oak floorboards,
dim hallway alcove with closed far door, windows with shadow-transparent Cycles glass,
sills, casings, baseboards, and light switch plate.

Run:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python work\\SHELL\\build.py
"""
from __future__ import annotations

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

PREFIX = "SHELL_"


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

    # Shared textures
    oak_diff = load_tex("assets/ph/oak_veneer_01/oak_veneer_01_Diffuse_2k.jpg", "sRGB")
    oak_rough = load_tex("assets/ph/oak_veneer_01/oak_veneer_01_Rough_2k.jpg", "Non-Color")
    oak_nor = load_tex("assets/ph/oak_veneer_01/oak_veneer_01_nor_gl_2k.jpg", "Non-Color")
    oak_ao = load_tex("assets/ph/oak_veneer_01/oak_veneer_01_AO_2k.jpg", "Non-Color")

    pl_rough = load_tex("assets/ph/plastered_wall/plastered_wall_Rough_2k.jpg", "Non-Color")
    pl_nor = load_tex("assets/ph/plastered_wall/plastered_wall_nor_gl_2k.jpg", "Non-Color")
    pl_ao = load_tex("assets/ph/plastered_wall/plastered_wall_AO_2k.jpg", "Non-Color")

    imp_op = load_tex("assets/acg/SurfaceImperfections003_2K/SurfaceImperfections003_2K-JPG_Opacity.jpg", "Non-Color")
    imp_nor = load_tex("assets/acg/SurfaceImperfections003_2K/SurfaceImperfections003_2K-JPG_NormalGL.jpg", "Non-Color")

    # 1. Oak Floorboards (UV-mapped per board + board_var vertex color attribute)
    m_floor = bpy.data.materials.new(PREFIX + "Mat_OakFloor")
    m_floor.use_nodes = True
    nt = m_floor.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Specular IOR Level"].default_value = 0.45
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.0, 1.0, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    t_diff = nt.nodes.new("ShaderNodeTexImage")
    t_diff.image = oak_diff
    nt.links.new(mp.outputs["Vector"], t_diff.inputs["Vector"])

    t_ao = nt.nodes.new("ShaderNodeTexImage")
    t_ao.image = oak_ao
    nt.links.new(mp.outputs["Vector"], t_ao.inputs["Vector"])

    ao_mix = nt.nodes.new("ShaderNodeMix")
    ao_mix.data_type = "RGBA"
    ao_mix.blend_type = "MULTIPLY"
    ao_mix.inputs["Factor"].default_value = 0.35
    nt.links.new(t_diff.outputs["Color"], ao_mix.inputs[6])
    nt.links.new(t_ao.outputs["Color"], ao_mix.inputs[7])

    attr = nt.nodes.new("ShaderNodeAttribute")
    attr.attribute_name = "board_var"
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(attr.outputs["Color"], sep.inputs["Color"])

    # Map R [0..1] -> Value [0.82..1.16], G -> Hue [0.492..0.508]
    val_map = nt.nodes.new("ShaderNodeMapRange")
    val_map.inputs["To Min"].default_value = 0.80
    val_map.inputs["To Max"].default_value = 1.16
    nt.links.new(sep.outputs["Red"], val_map.inputs["Value"])

    hue_map = nt.nodes.new("ShaderNodeMapRange")
    hue_map.inputs["To Min"].default_value = 0.492
    hue_map.inputs["To Max"].default_value = 0.508
    nt.links.new(sep.outputs["Green"], hue_map.inputs["Value"])

    hsv = nt.nodes.new("ShaderNodeHueSaturation")
    hsv.inputs["Saturation"].default_value = 0.94
    nt.links.new(hue_map.outputs["Result"], hsv.inputs["Hue"])
    nt.links.new(val_map.outputs["Result"], hsv.inputs["Value"])
    nt.links.new(ao_mix.outputs[2], hsv.inputs["Color"])
    nt.links.new(hsv.outputs["Color"], bsdf.inputs["Base Color"])

    t_rough = nt.nodes.new("ShaderNodeTexImage")
    t_rough.image = oak_rough
    nt.links.new(mp.outputs["Vector"], t_rough.inputs["Vector"])

    r_map = nt.nodes.new("ShaderNodeMapRange")
    r_map.inputs["From Min"].default_value = 0.0
    r_map.inputs["From Max"].default_value = 1.0
    r_map.inputs["To Min"].default_value = 0.24
    r_map.inputs["To Max"].default_value = 0.52
    nt.links.new(t_rough.outputs["Color"], r_map.inputs["Value"])

    rb_map = nt.nodes.new("ShaderNodeMapRange")
    rb_map.inputs["To Min"].default_value = -0.05
    rb_map.inputs["To Max"].default_value = 0.05
    nt.links.new(sep.outputs["Blue"], rb_map.inputs["Value"])

    r_add = nt.nodes.new("ShaderNodeMath")
    r_add.operation = "ADD"
    r_add.use_clamp = True
    nt.links.new(r_map.outputs["Result"], r_add.inputs[0])
    nt.links.new(rb_map.outputs["Result"], r_add.inputs[1])
    nt.links.new(r_add.outputs["Value"], bsdf.inputs["Roughness"])

    t_nor = nt.nodes.new("ShaderNodeTexImage")
    t_nor.image = oak_nor
    nt.links.new(mp.outputs["Vector"], t_nor.inputs["Vector"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.55
    nt.links.new(t_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(m_floor, dust=0.14, smudge=0.34, breakup=0.22, seed=11.0)
    mats["floor"] = m_floor

    # 2. Oak Window Sill (Box projected object coords)
    m_sill = bpy.data.materials.new(PREFIX + "Mat_OakSill")
    m_sill.use_nodes = True
    nt = m_sill.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.6, 1.6, 1.6)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])

    for img, sock, box_b in ((oak_diff, None, 0.2), (oak_rough, "Roughness", 0.2), (oak_nor, None, 0.2)):
        ti = nt.nodes.new("ShaderNodeTexImage")
        ti.image = img
        ti.projection = "BOX"
        ti.projection_blend = box_b
        nt.links.new(mp.outputs["Vector"], ti.inputs["Vector"])
        if img == oak_diff:
            hsv_s = nt.nodes.new("ShaderNodeHueSaturation")
            hsv_s.inputs["Value"].default_value = 0.92
            nt.links.new(ti.outputs["Color"], hsv_s.inputs["Color"])
            nt.links.new(hsv_s.outputs["Color"], bsdf.inputs["Base Color"])
        elif sock:
            rm = nt.nodes.new("ShaderNodeMapRange")
            rm.inputs["To Min"].default_value = 0.28
            rm.inputs["To Max"].default_value = 0.50
            nt.links.new(ti.outputs["Color"], rm.inputs["Value"])
            nt.links.new(rm.outputs["Result"], bsdf.inputs[sock])
        else:
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nm.inputs["Strength"].default_value = 0.45
            nt.links.new(ti.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(m_sill, dust=0.28, smudge=0.30, breakup=0.18, seed=22.0)
    mats["sill"] = m_sill

    # 3. Warm Matte Off-White Plaster Wall (~0.58 linear)
    def make_plaster(name: str, base_rgb: tuple[float, float, float], nor_str: float, r_lo: float, r_hi: float, dust: float, seed: float):
        mat = bpy.data.materials.new(PREFIX + name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Specular IOR Level"].default_value = 0.35
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

        tc = nt.nodes.new("ShaderNodeTexCoord")
        mp = nt.nodes.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (0.7, 0.7, 0.7)
        nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])

        t_ao_p = nt.nodes.new("ShaderNodeTexImage")
        t_ao_p.image = pl_ao
        t_ao_p.projection = "BOX"
        t_ao_p.projection_blend = 0.25
        nt.links.new(mp.outputs["Vector"], t_ao_p.inputs["Vector"])

        cmix = nt.nodes.new("ShaderNodeMix")
        cmix.data_type = "RGBA"
        cmix.blend_type = "MULTIPLY"
        cmix.inputs["Factor"].default_value = 0.14
        cmix.inputs[6].default_value = (*base_rgb, 1.0)
        nt.links.new(t_ao_p.outputs["Color"], cmix.inputs[7])
        nt.links.new(cmix.outputs[2], bsdf.inputs["Base Color"])

        t_r_p = nt.nodes.new("ShaderNodeTexImage")
        t_r_p.image = pl_rough
        t_r_p.projection = "BOX"
        t_r_p.projection_blend = 0.25
        nt.links.new(mp.outputs["Vector"], t_r_p.inputs["Vector"])
        rm = nt.nodes.new("ShaderNodeMapRange")
        rm.inputs["To Min"].default_value = r_lo
        rm.inputs["To Max"].default_value = r_hi
        nt.links.new(t_r_p.outputs["Color"], rm.inputs["Value"])
        nt.links.new(rm.outputs["Result"], bsdf.inputs["Roughness"])

        t_n_p = nt.nodes.new("ShaderNodeTexImage")
        t_n_p.image = pl_nor
        t_n_p.projection = "BOX"
        t_n_p.projection_blend = 0.25
        nt.links.new(mp.outputs["Vector"], t_n_p.inputs["Vector"])
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = nor_str
        nt.links.new(t_n_p.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])

        grime_lib.dress(mat, dust=dust, smudge=0.16, breakup=0.18, seed=seed)
        return mat

    mats["wall"] = make_plaster("Mat_WallPlaster", (0.58, 0.555, 0.51), nor_str=0.22, r_lo=0.72, r_hi=0.88, dust=0.08, seed=31.0)
    mats["ceil"] = make_plaster("Mat_Ceiling", (0.61, 0.59, 0.55), nor_str=0.12, r_lo=0.78, r_hi=0.92, dust=0.03, seed=32.0)

    # 4. Satin Off-White Trim / Baseboards / Window Frames / Far Hall Door
    m_trim = bpy.data.materials.new(PREFIX + "Mat_TrimPaint")
    m_trim.use_nodes = True
    nt = m_trim.node_tree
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
    rm = nt.nodes.new("ShaderNodeMapRange")
    rm.inputs["To Min"].default_value = 0.32
    rm.inputs["To Max"].default_value = 0.48
    nt.links.new(t_imp_r.outputs["Color"], rm.inputs["Value"])
    nt.links.new(rm.outputs["Result"], bsdf.inputs["Roughness"])

    t_imp_n = nt.nodes.new("ShaderNodeTexImage")
    t_imp_n.image = imp_nor
    t_imp_n.projection = "BOX"
    t_imp_n.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_imp_n.inputs["Vector"])
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.08
    nt.links.new(t_imp_n.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(m_trim, dust=0.22, smudge=0.28, breakup=0.14, seed=44.0)
    mats["trim"] = m_trim

    # 5. Light Switch Plate (warm ivory polycarbonate) + Brass accents
    m_sw = bpy.data.materials.new(PREFIX + "Mat_SwitchPlate")
    m_sw.use_nodes = True
    bsdf_sw = m_sw.node_tree.nodes["Principled BSDF"]
    bsdf_sw.inputs["Base Color"].default_value = (0.64, 0.62, 0.56, 1.0)
    bsdf_sw.inputs["Roughness"].default_value = 0.28
    grime_lib.dress(m_sw, dust=0.10, smudge=0.35, breakup=0.10, seed=55.0)
    mats["switch"] = m_sw

    m_brass = bpy.data.materials.new(PREFIX + "Mat_Brass")
    m_brass.use_nodes = True
    bsdf_br = m_brass.node_tree.nodes["Principled BSDF"]
    bsdf_br.inputs["Base Color"].default_value = (0.58, 0.43, 0.18, 1.0)
    bsdf_br.inputs["Metallic"].default_value = 0.94
    bsdf_br.inputs["Roughness"].default_value = 0.34
    grime_lib.dress(m_brass, dust=0.12, smudge=0.45, breakup=0.22, seed=66.0)
    mats["brass"] = m_brass

    # 6. Shadow-Transparent Cycles Window Glass
    m_glass = bpy.data.materials.new(PREFIX + "Mat_WindowGlass")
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
    mp.inputs["Scale"].default_value = (1.2, 1.2, 1.2)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    t_imp_g = nt.nodes.new("ShaderNodeTexImage")
    t_imp_g.image = imp_op
    t_imp_g.projection = "BOX"
    t_imp_g.projection_blend = 0.2
    nt.links.new(mp.outputs["Vector"], t_imp_g.inputs["Vector"])
    rm_g = nt.nodes.new("ShaderNodeMapRange")
    rm_g.inputs["To Min"].default_value = 0.015
    rm_g.inputs["To Max"].default_value = 0.08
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

    # 7. Subfloor dark structural backing (prevents bottom light leak)
    m_sub = bpy.data.materials.new(PREFIX + "Mat_Subfloor")
    m_sub.use_nodes = True
    bsdf_sub = m_sub.node_tree.nodes["Principled BSDF"]
    bsdf_sub.inputs["Base Color"].default_value = (0.06, 0.05, 0.04, 1.0)
    bsdf_sub.inputs["Roughness"].default_value = 0.92
    mats["subfloor"] = m_sub

    return mats


def build_floorboards(col: bpy.types.Collection, mat_floor: bpy.types.Material, mat_sub: bpy.types.Material) -> None:
    R, H = L.ROOM, L.HALL
    rng = random.Random(42)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("board_var")

    plank_w = 0.145
    gap = 0.0005  # 0.5 mm gap
    bevel = 0.0008  # 0.8 mm edge bevel
    thick = 0.018

    def lay_zone(x_start: float, x_end: float, y_start: float, y_end: float, row_seed_offset: int = 0) -> None:
        x = x_start
        row = row_seed_offset
        while x < x_end - 0.01:
            nx = min(x_end, x + plank_w)
            px0 = x + gap * 0.5
            px1 = nx - gap * 0.5
            if px1 - px0 < 0.02:
                break
            # Stagger starting Y cut per row
            stagger = ((row * 0.6180339887) % 1.0) * 1.4
            y = y_start
            first_len = 0.65 + stagger
            seg_idx = 0
            while y < y_end - 0.01:
                plen = first_len if seg_idx == 0 else rng.uniform(1.15, 2.05)
                ny = min(y_end, y + plen)
                if y_end - ny < 0.35:
                    ny = y_end
                py0 = y + gap * 0.5
                py1 = ny - gap * 0.5
                faces = add_box(bm, px0, px1, py0, py1, -thick, 0.0, bevel_w=bevel, bevel_seg=1)

                # Per-board color variation & UV offset
                c_val = rng.uniform(0.15, 0.85)
                c_hue = rng.uniform(0.20, 0.80)
                c_rgh = rng.uniform(0.15, 0.85)
                board_col = (c_val, c_hue, c_rgh, 1.0)
                u_off = rng.uniform(0.0, 2.0)
                v_off = rng.uniform(0.0, 2.0)
                flip_u = rng.choice((1.0, -1.0))
                uv_scale = 0.85
                for f in faces:
                    for lp in f.loops:
                        co = lp.vert.co
                        lp[col_layer] = board_col
                        # Map plank length (Y) along V, width (X) + Z along U
                        u = ((co.x - px0) * flip_u + abs(co.z) * 0.5) * uv_scale + u_off
                        v = (co.y - py0 + abs(co.z) * 0.5) * uv_scale + v_off
                        lp[uv_layer].uv = (u, v)

                y = ny
                seg_idx += 1
            x = nx
            row += 1

    # Main living room floor (y0=-5.4 to y1=-0.16)
    lay_zone(R["x0"], R["x1"], R["y0"], R["y1"], row_seed_offset=0)
    # Hallway floor (y in [-7.6, -5.4], x in [1.2, 2.2])
    lay_zone(H["x0"], H["x1"], R["y0"] - H["depth"], R["y0"], row_seed_offset=7)

    make_obj("Floor_Oak", bm, mat_floor, col)

    # Light-tight dark subfloor underneath both room and hallway
    bm_sub = bmesh.new()
    add_box(bm_sub, R["x0"] - 0.16, R["x1"] + 0.16, R["y0"] - 0.16, -0.02, -0.14, -0.017)
    add_box(bm_sub, H["x0"] - 0.16, H["x1"] + 0.16, R["y0"] - H["depth"] - 0.16, R["y0"] + 0.02, -0.14, -0.017)
    make_obj("Subfloor", bm_sub, mat_sub, col)


def build_walls_and_ceiling(col: bpy.types.Collection, mats: dict[str, bpy.types.Material]) -> None:
    R, D, WL, WR, H = L.ROOM, L.DOOR, L.WIN_LEFT, L.WIN_RIGHT, L.HALL
    t = 0.16

    bm_wall = bmesh.new()
    # Left wall (x0)
    add_box(bm_wall, R["x0"] - t, R["x0"], R["y0"] - t, 0.0, -0.12, R["ceil"] + 0.14)
    # Right wall (x1)
    add_box(bm_wall, R["x1"], R["x1"] + t, R["y0"] - t, 0.0, -0.12, R["ceil"] + 0.14)

    # Far wall (y0 = -5.4) with HALL portal cutout (x in [1.2, 2.2], z in [0, 2.06])
    add_box(bm_wall, R["x0"] - t, H["x0"], R["y0"] - t, R["y0"], -0.12, R["ceil"] + 0.14)
    add_box(bm_wall, H["x1"], R["x1"] + t, R["y0"] - t, R["y0"], -0.12, R["ceil"] + 0.14)
    add_box(bm_wall, H["x0"], H["x1"], R["y0"] - t, R["y0"], H["h"], R["ceil"] + 0.14)

    # Hallway walls (light-tight box from y0=-5.4 to y0-depth=-7.6, ceiling at z=2.38)
    hy0 = R["y0"] - H["depth"]
    h_ceil = 2.38
    add_box(bm_wall, H["x0"] - t, H["x0"], hy0 - t, R["y0"] + 0.01, -0.12, h_ceil + 0.14)
    add_box(bm_wall, H["x1"], H["x1"] + t, hy0 - t, R["y0"] + 0.01, -0.12, h_ceil + 0.14)
    add_box(bm_wall, H["x0"] - t, H["x1"] + t, hy0 - t, hy0, -0.12, h_ceil + 0.14)

    # Back wall (y in [-0.16, -0.002] to avoid z-fighting EXTERIOR at y=0.0)
    by0, by1 = R["y1"], -0.002
    xs = [
        R["x0"],
        WL["x"] - WL["w"] * 0.5, WL["x"] + WL["w"] * 0.5,
        D["x"] - D["w"] * 0.5, D["x"] + D["w"] * 0.5,
        WR["x"] - WR["w"] * 0.5, WR["x"] + WR["w"] * 0.5,
        R["x1"],
    ]
    for i in (0, 2, 4, 6):
        add_box(bm_wall, xs[i], xs[i + 1], by0, by1, -0.12, R["ceil"] + 0.14)
    for wspec, idx in ((WL, 1), (WR, 5)):
        add_box(bm_wall, xs[idx], xs[idx + 1], by0, by1, -0.12, wspec["z0"])
        add_box(bm_wall, xs[idx], xs[idx + 1], by0, by1, wspec["z1"], R["ceil"] + 0.14)
    add_box(bm_wall, xs[3], xs[4], by0, by1, D["h"], R["ceil"] + 0.14)

    make_obj("Walls", bm_wall, mats["wall"], col)

    # Ceiling (main room + hallway alcove)
    bm_ceil = bmesh.new()
    add_box(bm_ceil, R["x0"] - t, R["x1"] + t, R["y0"] - t, 0.0, R["ceil"], R["ceil"] + 0.14)
    add_box(bm_ceil, H["x0"] - t, H["x1"] + t, hy0 - t, R["y0"] + 0.01, h_ceil, h_ceil + 0.14)
    make_obj("Ceiling", bm_ceil, mats["ceil"], col)


def build_baseboards_and_hall_door(col: bpy.types.Collection, mats: dict[str, bpy.types.Material]) -> None:
    R, D, H = L.ROOM, L.DOOR, L.HALL
    bb_h = 0.105
    bb_t = 0.016
    hy0 = R["y0"] - H["depth"]

    bm_trim = bmesh.new()
    # Room baseboards (1.5mm top bevel)
    add_box(bm_trim, R["x0"], R["x0"] + bb_t, R["y0"], R["y1"], 0.0, bb_h, bevel_w=0.002)
    add_box(bm_trim, R["x1"] - bb_t, R["x1"], R["y0"], R["y1"], 0.0, bb_h, bevel_w=0.002)
    # Far wall baseboards flanking HALL
    add_box(bm_trim, R["x0"], H["x0"], R["y0"], R["y0"] + bb_t, 0.0, bb_h, bevel_w=0.002)
    add_box(bm_trim, H["x1"], R["x1"], R["y0"], R["y0"] + bb_t, 0.0, bb_h, bevel_w=0.002)
    # Back wall baseboards (leaving 7.5cm margin on both sides of DOOR for DOOR's interior casing!)
    door_x0 = D["x"] - D["w"] * 0.5 - 0.075
    door_x1 = D["x"] + D["w"] * 0.5 + 0.075
    add_box(bm_trim, R["x0"], door_x0, R["y1"] - bb_t, R["y1"], 0.0, bb_h, bevel_w=0.002)
    add_box(bm_trim, door_x1, R["x1"], R["y1"] - bb_t, R["y1"], 0.0, bb_h, bevel_w=0.002)

    # Hallway portal casing at y0=-5.4
    cw, ct = 0.07, 0.016
    add_box(bm_trim, H["x0"] - cw, H["x0"], R["y0"], R["y0"] + ct, 0.0, H["h"] + cw, bevel_w=0.002)
    add_box(bm_trim, H["x1"], H["x1"] + cw, R["y0"], R["y0"] + ct, 0.0, H["h"] + cw, bevel_w=0.002)
    add_box(bm_trim, H["x0"], H["x1"], R["y0"], R["y0"] + ct, H["h"], H["h"] + cw, bevel_w=0.002)
    # Portal jamb liner
    add_box(bm_trim, H["x0"], H["x0"] + 0.02, R["y0"] - 0.16, R["y0"], 0.0, H["h"])
    add_box(bm_trim, H["x1"] - 0.02, H["x1"], R["y0"] - 0.16, R["y0"], 0.0, H["h"])
    add_box(bm_trim, H["x0"], H["x1"], R["y0"] - 0.16, R["y0"], H["h"] - 0.02, H["h"])

    # Hallway baseboards
    add_box(bm_trim, H["x0"], H["x0"] + bb_t, hy0, R["y0"] - 0.16, 0.0, bb_h, bevel_w=0.002)
    add_box(bm_trim, H["x1"] - bb_t, H["x1"], hy0, R["y0"] - 0.16, 0.0, bb_h, bevel_w=0.002)

    # Closed far door at end of hallway (hy0 = -7.6)
    fd_x0, fd_x1 = H["x0"] + 0.10, H["x1"] - 0.10
    fd_h = 2.02
    # Frame
    add_box(bm_trim, fd_x0 - 0.05, fd_x0, hy0, hy0 + 0.03, 0.0, fd_h + 0.05, bevel_w=0.002)
    add_box(bm_trim, fd_x1, fd_x1 + 0.05, hy0, hy0 + 0.03, 0.0, fd_h + 0.05, bevel_w=0.002)
    add_box(bm_trim, fd_x0, fd_x1, hy0, hy0 + 0.03, fd_h, fd_h + 0.05, bevel_w=0.002)
    # Door slab + raised stiles/rails (gives nice 2-panel relief in dim light)
    add_box(bm_trim, fd_x0, fd_x1, hy0, hy0 + 0.025, 0.005, fd_h)
    add_box(bm_trim, fd_x0, fd_x0 + 0.10, hy0 + 0.025, hy0 + 0.038, 0.005, fd_h, bevel_w=0.002)
    add_box(bm_trim, fd_x1 - 0.10, fd_x1, hy0 + 0.025, hy0 + 0.038, 0.005, fd_h, bevel_w=0.002)
    add_box(bm_trim, fd_x0 + 0.10, fd_x1 - 0.10, hy0 + 0.025, hy0 + 0.038, 0.005, 0.18, bevel_w=0.002)
    add_box(bm_trim, fd_x0 + 0.10, fd_x1 - 0.10, hy0 + 0.025, hy0 + 0.038, 0.86, 1.02, bevel_w=0.002)
    add_box(bm_trim, fd_x0 + 0.10, fd_x1 - 0.10, hy0 + 0.025, hy0 + 0.038, fd_h - 0.12, fd_h, bevel_w=0.002)

    make_obj("Trim_Baseboards_HallDoor", bm_trim, mats["trim"], col)

    # Brass doorknob on closed hallway door
    bm_knob = bmesh.new()
    kx, ky, kz = fd_x1 - 0.07, hy0 + 0.04, 0.94
    res_p = bmesh.ops.create_cone(bm_knob, cap_ends=True, cap_tris=False, segments=20, radius1=0.030, radius2=0.026, depth=0.012)
    for v in res_p["verts"]:
        v.co = Vector((kx + v.co.x, ky + v.co.z, kz + v.co.y))
    res_s = bmesh.ops.create_cone(bm_knob, cap_ends=True, cap_tris=False, segments=16, radius1=0.010, radius2=0.010, depth=0.035)
    for v in res_s["verts"]:
        v.co = Vector((kx + v.co.x, ky + 0.02 + v.co.z, kz + v.co.y))
    res_k = bmesh.ops.create_uvsphere(bm_knob, u_segments=20, v_segments=12, radius=0.026)
    for v in res_k["verts"]:
        v.co = Vector((kx + v.co.x, ky + 0.045 + v.co.y * 0.65, kz + v.co.z))
    make_obj("HallDoor_Knob", bm_knob, mats["brass"], col)


def build_windows(col: bpy.types.Collection, mats: dict[str, bpy.types.Material]) -> None:
    bm_frame = bmesh.new()
    bm_sill = bmesh.new()
    bm_glass = bmesh.new()

    for wspec in (L.WIN_LEFT, L.WIN_RIGHT):
        x0 = wspec["x"] - wspec["w"] * 0.5
        x1 = wspec["x"] + wspec["w"] * 0.5
        z0 = wspec["z0"]
        z1 = wspec["z1"]
        cx = wspec["x"]

        # Oak interior sill (protrudes to y=-0.195, overhangs 3.5cm each side)
        add_box(bm_sill, x0 - 0.04, x1 + 0.04, -0.195, 0.005, z0 - 0.026, z0 + 0.004, bevel_w=0.003, bevel_seg=2)

        # Outer jambs + head
        jt = 0.032
        add_box(bm_frame, x0, x0 + jt, -0.162, 0.005, z0 + 0.004, z1)
        add_box(bm_frame, x1 - jt, x1, -0.162, 0.005, z0 + 0.004, z1)
        add_box(bm_frame, x0, x1, -0.162, 0.005, z1 - jt, z1)

        # Interior casings (left, right, head) and exterior casings
        cw, ct = 0.068, 0.015
        for cy0, cy1 in ((-0.16 - ct, -0.16), (-0.002, 0.014)):
            add_box(bm_frame, x0 - cw, x0 + 0.006, cy0, cy1, z0 - 0.026, z1 + cw, bevel_w=0.002)
            add_box(bm_frame, x1 - 0.006, x1 + cw, cy0, cy1, z0 - 0.026, z1 + cw, bevel_w=0.002)
            add_box(bm_frame, x0 + 0.006, x1 - 0.006, cy0, cy1, z1 - 0.006, z1 + cw, bevel_w=0.002)

        # Center vertical mullion dividing window into 2 casement sashes
        mw = 0.046
        add_box(bm_frame, cx - mw * 0.5, cx + mw * 0.5, -0.115, -0.045, z0 + 0.004, z1 - jt, bevel_w=0.002)

        # Two sash sub-frames & subtle muntins
        sw = 0.034
        for sx0, sx1 in ((x0 + jt, cx - mw * 0.5), (cx + mw * 0.5, x1 - jt)):
            sz0, sz1 = z0 + 0.004, z1 - jt
            add_box(bm_frame, sx0, sx0 + sw, -0.105, -0.055, sz0, sz1, bevel_w=0.0015)
            add_box(bm_frame, sx1 - sw, sx1, -0.105, -0.055, sz0, sz1, bevel_w=0.0015)
            add_box(bm_frame, sx0 + sw, sx1 - sw, -0.105, -0.055, sz0, sz0 + sw, bevel_w=0.0015)
            add_box(bm_frame, sx0 + sw, sx1 - sw, -0.105, -0.055, sz1 - sw, sz1, bevel_w=0.0015)
            # Horizontal muntin bar across each sash
            mz = (sz0 + sz1) * 0.5 + 0.04
            add_box(bm_frame, sx0 + sw, sx1 - sw, -0.090, -0.070, mz - 0.010, mz + 0.010, bevel_w=0.001)
            # Glass panes (upper and lower)
            add_box(bm_glass, sx0 + sw - 0.002, sx1 - sw + 0.002, -0.083, -0.077, sz0 + sw - 0.002, mz - 0.009)
            add_box(bm_glass, sx0 + sw - 0.002, sx1 - sw + 0.002, -0.083, -0.077, mz + 0.009, sz1 - sw + 0.002)

    make_obj("Window_Frames", bm_frame, mats["trim"], col)
    make_obj("Window_Sills", bm_sill, mats["sill"], col)
    make_obj("Window_Glass", bm_glass, mats["glass"], col)


def build_light_switch(col: bpy.types.Collection, mats: dict[str, bpy.types.Material]) -> None:
    # Positioned on the handle/latch side of the back door (Pier 1: x in [-1.325, -0.47])
    sx, sy, sz = -0.64, -0.16, 1.15
    bm_sw = bmesh.new()
    # Wall plate
    add_box(bm_sw, sx - 0.038, sx + 0.038, sy - 0.007, sy + 0.001, sz - 0.060, sz + 0.060, bevel_w=0.002, bevel_seg=2)
    # Recessed bezel
    add_box(bm_sw, sx - 0.017, sx + 0.017, sy - 0.009, sy - 0.006, sz - 0.034, sz + 0.034, bevel_w=0.001)
    # Tilted rocker paddle (switched ON)
    verts_r = add_box(bm_sw, sx - 0.014, sx + 0.014, sy - 0.014, sy - 0.007, sz - 0.028, sz + 0.028, bevel_w=0.001)
    # Tilt top inward (light is off in bright daytime / or toggled slightly)
    for f in verts_r:
        for v in f.verts:
            if v.co.z > sz:
                v.co.y -= 0.003
    make_obj("LightSwitch_Plate", bm_sw, mats["switch"], col)


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene

    col = bpy.data.collections.new("SHELL")
    sc.collection.children.link(col)

    mats = build_materials()
    build_floorboards(col, mats["floor"], mats["subfloor"])
    build_walls_and_ceiling(col, mats)
    build_baseboards_and_hall_door(col, mats)
    build_windows(col, mats)
    build_light_switch(col, mats)

    # Enforce SHELL_ prefix on all datablocks
    for kind in ("objects", "meshes", "materials", "images", "node_groups", "curves"):
        for db in getattr(bpy.data, kind, ()):
            if not db.name.startswith(PREFIX):
                db.name = PREFIX + db.name

    out = ROOT / "publish" / "SHELL.blend"
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp.blend")
    bpy.ops.wm.save_as_mainfile(filepath=str(tmp), compress=True, relative_remap=False)
    os.replace(tmp, out)
    print(f"Published {out} ({len(col.all_objects)} objects)")
    return 0


if __name__ == "__main__":
    os._exit(main())
