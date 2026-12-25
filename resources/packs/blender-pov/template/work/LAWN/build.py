"""Build publish/LAWN.blend atomically: displaced soil/thatch, 12 curved grass/clover/straw
prototypes instanced (~20k) via Geometry Nodes, ~300 fallen maple/beech leaves under HERO_TREE,
and keyframed wind sway sampled from core/wind.py (zero Simulation Zones).

Usage:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python work\\LAWN\\build.py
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
from mathutils import Vector

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "core"))
sys.path.insert(0, str(ROOT / "tools"))

import ground  # noqa: E402
import grime_lib  # noqa: E402
import layout as L  # noqa: E402
import wind  # noqa: E402

PREFIX = "LAWN_"
PUB_PATH = ROOT / "publish" / "LAWN.blend"
WORK_DIR = ROOT / "work" / "LAWN"


def _dist_to_polyline(x: float, y: float, pts: list[tuple[float, float]]) -> float:
    best2 = 1e9
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        dx, dy = bx - ax, by - ay
        denom = max(1e-9, dx * dx + dy * dy)
        k = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / denom))
        d2 = (x - ax - k * dx) ** 2 + (y - ay - k * dy) ** 2
        if d2 < best2:
            best2 = d2
    return math.sqrt(best2)


def _load_img(rel_under_assets: str, name: str, non_color: bool = False) -> bpy.types.Image:
    abs_path = ROOT / "assets" / rel_under_assets
    if not abs_path.is_file():
        raise FileNotFoundError(f"Missing texture: {abs_path}")
    img = bpy.data.images.load(str(abs_path), check_existing=False)
    img.name = PREFIX + name
    img.filepath = f"//../assets/{rel_under_assets.replace(os.sep, '/')}"
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    else:
        img.colorspace_settings.name = "sRGB"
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


def build_ground_material() -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + "mat_ground")
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    N, K = nt.nodes, nt.links
    N.clear()

    out = N.new("ShaderNodeOutputMaterial")
    out.location = (900, 0)
    bsdf = N.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (620, 0)
    bsdf.inputs["Specular IOR Level"].default_value = 0.25
    K.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_coord = N.new("ShaderNodeTexCoord")
    tex_coord.location = (-1200, 0)
    mapping = N.new("ShaderNodeMapping")
    mapping.location = (-1000, 0)
    mapping.inputs["Scale"].default_value = (1.0, 1.0, 1.0)
    K.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    # Attribute mask: soil vs thatch
    attr_soil = N.new("ShaderNodeAttribute")
    attr_soil.attribute_name = "LAWN_soil_mask"
    attr_soil.location = (-1000, 420)

    noise = N.new("ShaderNodeTexNoise")
    noise.location = (-1000, 220)
    noise.inputs["Scale"].default_value = 3.8
    noise.inputs["Detail"].default_value = 5.0
    noise.inputs["Roughness"].default_value = 0.65
    K.new(tex_coord.outputs["Object"], noise.inputs["Vector"])

    noise_map = N.new("ShaderNodeMapRange")
    noise_map.location = (-780, 220)
    noise_map.inputs["From Min"].default_value = 0.32
    noise_map.inputs["From Max"].default_value = 0.68
    noise_map.inputs["To Min"].default_value = -0.22
    noise_map.inputs["To Max"].default_value = 0.22
    K.new(noise.outputs["Fac"], noise_map.inputs["Value"])

    mask_add = N.new("ShaderNodeMath")
    mask_add.operation = "ADD"
    mask_add.use_clamp = True
    mask_add.location = (-560, 340)
    K.new(attr_soil.outputs["Fac"], mask_add.inputs[0])
    K.new(noise_map.outputs["Result"], mask_add.inputs[1])

    mask_ramp = N.new("ShaderNodeMapRange")
    mask_ramp.location = (-360, 340)
    mask_ramp.interpolation_type = "SMOOTHSTEP"
    mask_ramp.inputs["From Min"].default_value = 0.25
    mask_ramp.inputs["From Max"].default_value = 0.72
    K.new(mask_add.outputs["Value"], mask_ramp.inputs["Value"])

    def tex_node(rel: str, name: str, nc: bool, x: int, y: int):
        nd = N.new("ShaderNodeTexImage")
        nd.image = _load_img(rel, name, non_color=nc)
        nd.location = (x, y)
        K.new(mapping.outputs["Vector"], nd.inputs["Vector"])
        return nd

    soil_diff = tex_node("ph/farm_soil/farm_soil_Diffuse_2k.jpg", "soil_diff", False, -680, 40)
    soil_ao = tex_node("ph/farm_soil/farm_soil_AO_2k.jpg", "soil_ao", True, -680, -220)
    soil_rgh = tex_node("ph/farm_soil/farm_soil_Rough_2k.jpg", "soil_rgh", True, -680, -480)
    soil_nor = tex_node("ph/farm_soil/farm_soil_nor_gl_2k.jpg", "soil_nor", True, -680, -740)

    thatch_diff = tex_node("ph/withered_grass/withered_grass_Diffuse_2k.jpg", "thatch_diff", False, -380, 40)
    thatch_ao = tex_node("ph/withered_grass/withered_grass_AO_2k.jpg", "thatch_ao", True, -380, -220)
    thatch_rgh = tex_node("ph/withered_grass/withered_grass_Rough_2k.jpg", "thatch_rgh", True, -380, -480)
    thatch_nor = tex_node("ph/withered_grass/withered_grass_nor_gl_2k.jpg", "thatch_nor", True, -380, -740)

    # Slightly darken/olive-shift withered thatch so it blends beneath green/straw grass clumps
    thatch_hsv = N.new("ShaderNodeHueSaturation")
    thatch_hsv.location = (-120, 60)
    thatch_hsv.inputs["Hue"].default_value = 0.51
    thatch_hsv.inputs["Saturation"].default_value = 0.85
    thatch_hsv.inputs["Value"].default_value = 0.62
    K.new(thatch_diff.outputs["Color"], thatch_hsv.inputs["Color"])

    soil_hsv = N.new("ShaderNodeHueSaturation")
    soil_hsv.location = (-120, -120)
    soil_hsv.inputs["Saturation"].default_value = 0.90
    soil_hsv.inputs["Value"].default_value = 0.78
    K.new(soil_diff.outputs["Color"], soil_hsv.inputs["Color"])

    # AO subtle multiply
    mix_ao = N.new("ShaderNodeMix")
    mix_ao.data_type = "FLOAT"
    mix_ao.location = (60, -260)
    K.new(mask_ramp.outputs["Result"], mix_ao.inputs["Factor"])
    K.new(thatch_ao.outputs["Color"], mix_ao.inputs[2])
    K.new(soil_ao.outputs["Color"], mix_ao.inputs[3])

    mix_col = N.new("ShaderNodeMix")
    mix_col.data_type = "RGBA"
    mix_col.location = (100, 120)
    K.new(mask_ramp.outputs["Result"], mix_col.inputs["Factor"])
    K.new(thatch_hsv.outputs["Color"], mix_col.inputs[6])
    K.new(soil_hsv.outputs["Color"], mix_col.inputs[7])

    ao_mult = N.new("ShaderNodeMix")
    ao_mult.data_type = "RGBA"
    ao_mult.blend_type = "MULTIPLY"
    ao_mult.location = (320, 120)
    ao_mult.inputs["Factor"].default_value = 0.45
    K.new(mix_col.outputs[2], ao_mult.inputs[6])
    K.new(mix_ao.outputs[0], ao_mult.inputs[7])
    K.new(ao_mult.outputs[2], bsdf.inputs["Base Color"])

    mix_rgh = N.new("ShaderNodeMix")
    mix_rgh.data_type = "FLOAT"
    mix_rgh.location = (200, -440)
    K.new(mask_ramp.outputs["Result"], mix_rgh.inputs["Factor"])
    K.new(thatch_rgh.outputs["Color"], mix_rgh.inputs[2])
    K.new(soil_rgh.outputs["Color"], mix_rgh.inputs[3])
    K.new(mix_rgh.outputs[0], bsdf.inputs["Roughness"])

    mix_nor = N.new("ShaderNodeMix")
    mix_nor.data_type = "RGBA"
    mix_nor.location = (120, -680)
    K.new(mask_ramp.outputs["Result"], mix_nor.inputs["Factor"])
    K.new(thatch_nor.outputs["Color"], mix_nor.inputs[6])
    K.new(soil_nor.outputs["Color"], mix_nor.inputs[7])

    nmap = N.new("ShaderNodeNormalMap")
    nmap.location = (360, -680)
    nmap.inputs["Strength"].default_value = 0.85
    K.new(mix_nor.outputs[2], nmap.inputs["Color"])
    K.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    grime_lib.dress(mat, dust=0.10, smudge=0.32, breakup=0.35, seed=2.0)
    return mat


def build_ground_mesh(col: bpy.types.Collection) -> bpy.types.Object:
    x0, x1 = -8.2, 8.2
    y0, y1 = 3.35, 16.6
    nx, ny = 112, 92

    bm = bmesh.new()
    verts = []
    soil_vals = []
    dens_vals = []

    tx, ty = L.HERO_TREE["x"], L.HERO_TREE["y"]
    t2x, t2y = L.TREE2["x"], L.TREE2["y"]
    bl = L.BED_LEFT

    for j in range(ny + 1):
        fy = j / ny
        y = y0 + (y1 - y0) * fy
        for i in range(nx + 1):
            fx = i / nx
            x = x0 + (x1 - x0) * fx
            d_path = _dist_to_polyline(x, y, L.WALK_OUT)
            path_calm = 1.0 - math.exp(-(d_path / 0.45) ** 2)
            patio_calm = max(0.0, min(1.0, (y - 3.65) / 0.45))
            micro = 0.004 * math.sin(3.7 * x + 1.1 * y) * math.cos(2.9 * x - 4.1 * y) * path_calm * patio_calm
            z = float(ground.z(x, y)) + micro
            v = bm.verts.new((x, y, z))
            verts.append(v)

            # Soil mask: footpath wear + hero tree base + BED_LEFT mulch
            wear = 0.74 * math.exp(-(d_path / 0.28) ** 2)
            d_tree = math.hypot(x - tx, y - ty)
            root_bare = 0.90 * math.exp(-(d_tree / 1.35) ** 2)
            d_t2 = math.hypot(x - t2x, y - t2y)
            root_t2 = 0.78 * math.exp(-(d_t2 / 1.00) ** 2)
            in_bed = 1.0 if (bl["x0"] - 0.3 <= x <= bl["x1"] and bl["y0"] <= y <= bl["y1"]) else 0.0
            bed_soft = 0.92 * in_bed * max(0.0, min(1.0, (bl["x1"] + 0.15 - x) / 0.45))
            patch = 0.14 * (0.5 + 0.5 * math.sin(1.4 * x + 0.8 * y) * math.cos(0.9 * x - 1.7 * y))
            soil_vals.append(max(0.0, min(1.0, max(wear, root_bare, root_t2, bed_soft) + patch)))

            # Grass density: denser foreground y in [3.4, 9.5], sparser back, clear along center path & beds
            fg = 1.0 - 0.62 * max(0.0, min(1.0, (y - 9.2) / 7.3))
            path_cut = 1.0 - 0.72 * math.exp(-(d_path / 0.21) ** 2)
            tree_cut = (1.0 - 0.95 * math.exp(-(d_tree / 0.52) ** 2)) * (1.0 - 0.95 * math.exp(-(d_t2 / 0.42) ** 2))
            bed_cut = 0.0 if (x < bl["x1"] - 0.08 and bl["y0"] <= y <= bl["y1"]) else 1.0
            edge_x = max(0.0, min(1.0, min(x - (x0 + 0.14), (x1 - 0.14) - x) / 0.22))
            edge_y = max(0.0, min(1.0, min(y - (y0 + 0.06), (y1 - 0.14) - y) / 0.22))
            dens_vals.append(max(0.0, min(1.0, fg * path_cut * tree_cut * bed_cut * edge_x * edge_y)))

    bm.verts.ensure_lookup_table()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    for j in range(ny):
        for i in range(nx):
            v00 = verts[j * (nx + 1) + i]
            v10 = verts[j * (nx + 1) + i + 1]
            v11 = verts[(j + 1) * (nx + 1) + i + 1]
            v01 = verts[(j + 1) * (nx + 1) + i]
            f = bm.faces.new((v00, v10, v11, v01))
            f.smooth = True
            for lp in f.loops:
                co = lp.vert.co
                lp[uv_layer].uv = ((co.x - x0) / 1.55, (co.y - y0) / 1.55)

    me = bpy.data.meshes.new(PREFIX + "ground")
    bm.to_mesh(me)
    bm.free()

    a_soil = me.attributes.new("LAWN_soil_mask", "FLOAT", "POINT")
    a_soil.data.foreach_set("value", soil_vals)
    a_dens = me.attributes.new("LAWN_density", "FLOAT", "POINT")
    a_dens.data.foreach_set("value", dens_vals)

    me.materials.append(build_ground_material())
    ob = bpy.data.objects.new(PREFIX + "ground", me)
    col.objects.link(ob)
    return ob


def build_grass_material() -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + "mat_grass")
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    N, K = nt.nodes, nt.links
    N.clear()

    out = N.new("ShaderNodeOutputMaterial")
    out.location = (920, 0)

    mix_sh = N.new("ShaderNodeMixShader")
    mix_sh.location = (700, 0)
    K.new(mix_sh.outputs["Shader"], out.inputs["Surface"])

    bsdf = N.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (380, 120)
    bsdf.inputs["Roughness"].default_value = 0.60
    bsdf.inputs["Specular IOR Level"].default_value = 0.36
    K.new(bsdf.outputs["BSDF"], mix_sh.inputs[1])

    transl = N.new("ShaderNodeBsdfTranslucent")
    transl.location = (380, -180)
    K.new(transl.outputs["BSDF"], mix_sh.inputs[2])

    attr_t = N.new("ShaderNodeAttribute")
    attr_t.attribute_name = "blade_t"
    attr_t.location = (-680, 200)

    attr_straw = N.new("ShaderNodeAttribute")
    attr_straw.attribute_name = "is_straw"
    attr_straw.location = (-680, 20)

    obj_info = N.new("ShaderNodeObjectInfo")
    obj_info.location = (-680, -160)

    # Translucent weight higher near blade tips
    tr_mul = N.new("ShaderNodeMath")
    tr_mul.operation = "MULTIPLY"
    tr_mul.location = (160, 280)
    tr_mul.inputs[1].default_value = 0.24
    K.new(attr_t.outputs["Fac"], tr_mul.inputs[0])
    tr_add = N.new("ShaderNodeMath")
    tr_add.operation = "ADD"
    tr_add.location = (380, 300)
    tr_add.inputs[1].default_value = 0.05
    K.new(tr_mul.outputs["Value"], tr_add.inputs[0])
    K.new(tr_add.outputs["Value"], mix_sh.inputs["Fac"])

    # Natural muted olive -> warm olive-straw tip gradient (NEVER neon green)
    olive_dark = N.new("ShaderNodeMix")
    olive_dark.data_type = "RGBA"
    olive_dark.location = (-360, 260)
    olive_dark.inputs[6].default_value = (0.072, 0.105, 0.026, 1.0)
    olive_dark.inputs[7].default_value = (0.125, 0.148, 0.038, 1.0)
    K.new(obj_info.outputs["Random"], olive_dark.inputs["Factor"])

    # Clover tint when is_straw ~ 0.5
    clover_mix = N.new("ShaderNodeMix")
    clover_mix.data_type = "RGBA"
    clover_mix.location = (-160, 240)
    clover_mix.inputs[7].default_value = (0.058, 0.098, 0.028, 1.0)
    clover_fac = N.new("ShaderNodeMapRange")
    clover_fac.location = (-380, 40)
    clover_fac.inputs["From Min"].default_value = 0.2
    clover_fac.inputs["From Max"].default_value = 0.55
    K.new(attr_straw.outputs["Fac"], clover_fac.inputs["Value"])
    K.new(clover_fac.outputs["Result"], clover_mix.inputs["Factor"])
    K.new(olive_dark.outputs[2], clover_mix.inputs[6])

    # Dry straw blend when is_straw > 0.7
    straw_fac = N.new("ShaderNodeMapRange")
    straw_fac.location = (-380, -120)
    straw_fac.inputs["From Min"].default_value = 0.65
    straw_fac.inputs["From Max"].default_value = 0.95
    K.new(attr_straw.outputs["Fac"], straw_fac.inputs["Value"])

    straw_mix = N.new("ShaderNodeMix")
    straw_mix.data_type = "RGBA"
    straw_mix.location = (20, 160)
    straw_mix.inputs[7].default_value = (0.215, 0.165, 0.068, 1.0)
    K.new(straw_fac.outputs["Result"], straw_mix.inputs["Factor"])
    K.new(clover_mix.outputs[2], straw_mix.inputs[6])

    # Root darkening near ground
    root_ramp = N.new("ShaderNodeMapRange")
    root_ramp.location = (-160, 420)
    root_ramp.inputs["From Min"].default_value = 0.0
    root_ramp.inputs["From Max"].default_value = 0.35
    K.new(attr_t.outputs["Fac"], root_ramp.inputs["Value"])

    root_mix = N.new("ShaderNodeMix")
    root_mix.data_type = "RGBA"
    root_mix.location = (180, 120)
    root_mix.inputs[6].default_value = (0.036, 0.032, 0.017, 1.0)
    K.new(root_ramp.outputs["Result"], root_mix.inputs["Factor"])
    K.new(straw_mix.outputs[2], root_mix.inputs[7])

    K.new(root_mix.outputs[2], bsdf.inputs["Base Color"])

    # Warm backlit translucent color
    tr_tint = N.new("ShaderNodeMix")
    tr_tint.data_type = "RGBA"
    tr_tint.blend_type = "MULTIPLY"
    tr_tint.location = (180, -160)
    tr_tint.inputs["Factor"].default_value = 1.0
    tr_tint.inputs[7].default_value = (1.15, 1.18, 0.68, 1.0)
    K.new(root_mix.outputs[2], tr_tint.inputs[6])
    K.new(tr_tint.outputs[2], transl.inputs["Color"])

    return mat


def _build_wind_proto_ng(name: str, phase: float, amp_scale: float) -> bpy.types.GeometryNodeTree:
    """Create a Geometry Node group that bends prototype blades using keyframed ShaderNodeValue."""
    ng = bpy.data.node_groups.new(PREFIX + name, "GeometryNodeTree")
    N, K, I = ng.nodes, ng.links, ng.interface
    I.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    I.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    gi = N.new("NodeGroupInput")
    go = N.new("NodeGroupOutput")
    pos = N.new("GeometryNodeInputPosition")
    sep = N.new("ShaderNodeSeparateXYZ")
    K.new(pos.outputs["Position"], sep.inputs["Vector"])

    # Keyframed wind vector & flutter sampled from core/wind.py near yard center (-0.85, 7.2)
    v_wx = N.new("ShaderNodeValue")
    v_wx.name = "WindX"
    v_wy = N.new("ShaderNodeValue")
    v_wy.name = "WindY"
    v_fl = N.new("ShaderNodeValue")
    v_fl.name = "Flutter"

    frames = list(range(1, L.FRAMES + 1, 3))
    if frames[-1] != L.FRAMES:
        frames.append(L.FRAMES)
    wxs, wys, fls = [], [], []
    for fr in frames:
        t = (fr - 1) / L.FPS
        wx, wy = wind.vec(t + phase * 0.15, -0.85, 7.20)
        s = wind.at(t + phase * 0.15, -0.85, 7.20)
        fl = math.sin(t * 7.8 + phase) * (0.18 + 0.55 * s)
        wxs.append(wx * amp_scale)
        wys.append(wy * amp_scale)
        fls.append(fl * amp_scale)

    _write_keys(ng, f'nodes["{v_wx.name}"].outputs[0].default_value', frames, [tuple(wxs)])
    _write_keys(ng, f'nodes["{v_wy.name}"].outputs[0].default_value', frames, [tuple(wys)])
    _write_keys(ng, f'nodes["{v_fl.name}"].outputs[0].default_value', frames, [tuple(fls)])

    # Normalized height factor: clamp(z / 0.20, 0, 1)^1.6
    z_norm = N.new("ShaderNodeMapRange")
    z_norm.inputs["From Min"].default_value = 0.0
    z_norm.inputs["From Max"].default_value = 0.20
    K.new(sep.outputs["Z"], z_norm.inputs["Value"])

    z_pow = N.new("ShaderNodeMath")
    z_pow.operation = "POWER"
    z_pow.inputs[1].default_value = 1.65
    K.new(z_norm.outputs["Result"], z_pow.inputs[0])

    # Horizontal bend vector = (WindX + 0.25*Flutter, WindY - 0.18*Flutter, -0.18 * |bend|) * z_pow * 0.065
    fl_x = N.new("ShaderNodeMath")
    fl_x.operation = "MULTIPLY"
    fl_x.inputs[1].default_value = 0.22
    K.new(v_fl.outputs[0], fl_x.inputs[0])
    add_x = N.new("ShaderNodeMath")
    add_x.operation = "ADD"
    K.new(v_wx.outputs[0], add_x.inputs[0])
    K.new(fl_x.outputs[0], add_x.inputs[1])

    fl_y = N.new("ShaderNodeMath")
    fl_y.operation = "MULTIPLY"
    fl_y.inputs[1].default_value = -0.16
    K.new(v_fl.outputs[0], fl_y.inputs[0])
    add_y = N.new("ShaderNodeMath")
    add_y.operation = "ADD"
    K.new(v_wy.outputs[0], add_y.inputs[0])
    K.new(fl_y.outputs[0], add_y.inputs[1])

    comb_xy = N.new("ShaderNodeCombineXYZ")
    K.new(add_x.outputs[0], comb_xy.inputs["X"])
    K.new(add_y.outputs[0], comb_xy.inputs["Y"])

    # Slight droop in Z proportional to horizontal bend magnitude (no cycle!)
    len_v = N.new("ShaderNodeVectorMath")
    len_v.operation = "LENGTH"
    K.new(comb_xy.outputs["Vector"], len_v.inputs[0])

    droop = N.new("ShaderNodeMath")
    droop.operation = "MULTIPLY"
    droop.inputs[1].default_value = -0.22
    K.new(len_v.outputs["Value"], droop.inputs[0])

    comb = N.new("ShaderNodeCombineXYZ")
    K.new(add_x.outputs[0], comb.inputs["X"])
    K.new(add_y.outputs[0], comb.inputs["Y"])
    K.new(droop.outputs[0], comb.inputs["Z"])

    scale_fac = N.new("ShaderNodeMath")
    scale_fac.operation = "MULTIPLY"
    scale_fac.inputs[1].default_value = 0.068
    K.new(z_pow.outputs["Value"], scale_fac.inputs[0])

    offset_v = N.new("ShaderNodeVectorMath")
    offset_v.operation = "SCALE"
    K.new(comb.outputs["Vector"], offset_v.inputs[0])
    K.new(scale_fac.outputs[0], offset_v.inputs["Scale"])

    set_pos = N.new("GeometryNodeSetPosition")
    K.new(gi.outputs["Geometry"], set_pos.inputs["Geometry"])
    K.new(offset_v.outputs["Vector"], set_pos.inputs["Offset"])
    K.new(set_pos.outputs["Geometry"], go.inputs["Geometry"])
    return ng


def build_grass_prototypes(parent_col: bpy.types.Collection, mat_grass: bpy.types.Material) -> bpy.types.Collection:
    proto_col = bpy.data.collections.new(PREFIX + "protos")
    parent_col.children.link(proto_col)
    proto_col.hide_render = True
    proto_col.hide_viewport = True

    wind_ngs = [
        _build_wind_proto_ng("ng_proto_wind_0", 0.0, 1.00),
        _build_wind_proto_ng("ng_proto_wind_1", 1.7, 0.88),
        _build_wind_proto_ng("ng_proto_wind_2", 3.4, 1.12),
    ]

    for idx in range(12):
        rng = random.Random(1000 + idx * 37)
        bm = bmesh.new()
        blade_ts = []
        straw_vals = []

        is_straw = 1.0 if 7 <= idx <= 9 else (0.5 if idx >= 10 else 0.0)
        if idx <= 6:
            # Curved lush grass clump (16-20 blades)
            n_blades = rng.randint(15, 20)
            for _ in range(n_blades):
                r0 = rng.uniform(0.0, 0.065)
                ang0 = rng.uniform(0.0, math.tau)
                bx, by = r0 * math.cos(ang0), r0 * math.sin(ang0)
                yaw = ang0 + rng.uniform(-0.7, 0.7)
                h = rng.uniform(0.10, 0.21)
                w0 = rng.uniform(0.0055, 0.0085)
                lean = rng.uniform(0.045, 0.115)
                dx_dir, dy_dir = math.cos(yaw), math.sin(yaw)
                nx_dir, ny_dir = -dy_dir, dx_dir

                segs = 4
                ring_prev = None
                for s in range(segs + 1):
                    t = s / segs
                    arch = (t ** 1.7) * lean
                    z = h * t * (1.0 - 0.16 * (t ** 2.2))
                    cx = bx + dx_dir * arch
                    cy = by + dy_dir * arch
                    if s < segs:
                        hw = w0 * (1.0 - 0.72 * t)
                        vl = bm.verts.new((cx - nx_dir * hw, cy - ny_dir * hw, z))
                        vr = bm.verts.new((cx + nx_dir * hw, cy + ny_dir * hw, z))
                        blade_ts.extend((t, t))
                        straw_vals.extend((is_straw, is_straw))
                        if ring_prev is not None:
                            bm.faces.new((ring_prev[0], ring_prev[1], vr, vl)).smooth = True
                        ring_prev = (vl, vr)
                    else:
                        vt = bm.verts.new((cx, cy, z))
                        blade_ts.append(1.0)
                        straw_vals.append(is_straw)
                        bm.faces.new((ring_prev[0], ring_prev[1], vt)).smooth = True
        elif idx <= 9:
            # Taller dry straw / seed-stalk clump (11-14 slender blades)
            n_blades = rng.randint(11, 14)
            for _ in range(n_blades):
                r0 = rng.uniform(0.0, 0.055)
                ang0 = rng.uniform(0.0, math.tau)
                bx, by = r0 * math.cos(ang0), r0 * math.sin(ang0)
                yaw = ang0 + rng.uniform(-0.8, 0.8)
                h = rng.uniform(0.17, 0.27)
                w0 = rng.uniform(0.0040, 0.0062)
                lean = rng.uniform(0.07, 0.16)
                dx_dir, dy_dir = math.cos(yaw), math.sin(yaw)
                nx_dir, ny_dir = -dy_dir, dx_dir

                segs = 4
                ring_prev = None
                for s in range(segs + 1):
                    t = s / segs
                    arch = (t ** 1.9) * lean
                    z = h * t * (1.0 - 0.22 * (t ** 2.4))
                    cx = bx + dx_dir * arch
                    cy = by + dy_dir * arch
                    if s < segs:
                        hw = w0 * (1.0 - 0.78 * t)
                        vl = bm.verts.new((cx - nx_dir * hw, cy - ny_dir * hw, z))
                        vr = bm.verts.new((cx + nx_dir * hw, cy + ny_dir * hw, z))
                        blade_ts.extend((t, t))
                        straw_vals.extend((1.0, 1.0))
                        if ring_prev is not None:
                            bm.faces.new((ring_prev[0], ring_prev[1], vr, vl)).smooth = True
                        ring_prev = (vl, vr)
                    else:
                        vt = bm.verts.new((cx, cy, z))
                        blade_ts.append(1.0)
                        straw_vals.append(1.0)
                        bm.faces.new((ring_prev[0], ring_prev[1], vt)).smooth = True
        else:
            # Low clover clump (7-9 stems, each topped with 3 rounded leaflets)
            n_stems = rng.randint(7, 9)
            for _ in range(n_stems):
                r0 = rng.uniform(0.01, 0.07)
                ang0 = rng.uniform(0.0, math.tau)
                sx, sy = r0 * math.cos(ang0), r0 * math.sin(ang0)
                sz = rng.uniform(0.035, 0.075)
                # Tiny stem quad
                v0 = bm.verts.new((sx - 0.002, sy, 0.0))
                v1 = bm.verts.new((sx + 0.002, sy, 0.0))
                v2 = bm.verts.new((sx + 0.0015, sy, sz))
                v3 = bm.verts.new((sx - 0.0015, sy, sz))
                bm.faces.new((v0, v1, v2, v3))
                blade_ts.extend((0.0, 0.0, 0.85, 0.85))
                straw_vals.extend((0.5, 0.5, 0.5, 0.5))
                # 3 rounded leaflets around stem tip
                base_yaw = rng.uniform(0.0, math.tau)
                for k in range(3):
                    la = base_yaw + k * (math.tau / 3.0) + rng.uniform(-0.15, 0.15)
                    dx, dy = math.cos(la), math.sin(la)
                    nx_l, ny_l = -dy, dx
                    lr = rng.uniform(0.016, 0.023)
                    tilt = rng.uniform(-0.004, 0.006)
                    va = bm.verts.new((sx, sy, sz))
                    vb = bm.verts.new((sx + dx * lr * 0.55 - nx_l * lr * 0.45, sy + dy * lr * 0.55 - ny_l * lr * 0.45, sz + tilt * 0.5))
                    vc = bm.verts.new((sx + dx * lr, sy + dy * lr, sz + tilt))
                    vd = bm.verts.new((sx + dx * lr * 0.55 + nx_l * lr * 0.45, sy + dy * lr * 0.55 + ny_l * lr * 0.45, sz + tilt * 0.5))
                    bm.faces.new((va, vb, vc, vd)).smooth = True
                    blade_ts.extend((0.85, 0.95, 1.0, 0.95))
                    straw_vals.extend((0.5, 0.5, 0.5, 0.5))

        me = bpy.data.meshes.new(f"{PREFIX}proto_{idx:02d}")
        bm.to_mesh(me)
        bm.free()

        a_t = me.attributes.new("blade_t", "FLOAT", "POINT")
        a_t.data.foreach_set("value", blade_ts)
        a_s = me.attributes.new("is_straw", "FLOAT", "POINT")
        a_s.data.foreach_set("value", straw_vals)
        me.materials.append(mat_grass)

        ob = bpy.data.objects.new(f"{PREFIX}proto_{idx:02d}", me)
        proto_col.objects.link(ob)
        mod = ob.modifiers.new("WindBend", "NODES")
        mod.node_group = wind_ngs[idx % len(wind_ngs)]

    return proto_col


def build_fallen_leaf_material() -> bpy.types.Material:
    mat = bpy.data.materials.new(PREFIX + "mat_fallen_leaf")
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    N, K = nt.nodes, nt.links
    N.clear()

    out = N.new("ShaderNodeOutputMaterial")
    out.location = (840, 0)
    mix_sh = N.new("ShaderNodeMixShader")
    mix_sh.location = (640, 0)
    mix_sh.inputs["Fac"].default_value = 0.14
    K.new(mix_sh.outputs["Shader"], out.inputs["Surface"])

    bsdf = N.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (320, 80)
    K.new(bsdf.outputs["BSDF"], mix_sh.inputs[1])

    transl = N.new("ShaderNodeBsdfTranslucent")
    transl.location = (320, -240)
    K.new(transl.outputs["BSDF"], mix_sh.inputs[2])

    uv = N.new("ShaderNodeTexCoord")
    uv.location = (-780, 0)
    obj_info = N.new("ShaderNodeObjectInfo")
    obj_info.location = (-780, 260)

    def img_nd(fname: str, name: str, nc: bool, y: int):
        nd = N.new("ShaderNodeTexImage")
        nd.image = _load_img(f"acg/LeafSet024_2K/{fname}", name, non_color=nc)
        nd.location = (-500, y)
        K.new(uv.outputs["UV"], nd.inputs["Vector"])
        return nd

    c_img = img_nd("LeafSet024_2K-JPG_Color.jpg", "fallen_leaf_col", False, 200)
    r_img = img_nd("LeafSet024_2K-JPG_Roughness.jpg", "fallen_leaf_rgh", True, -60)
    n_img = img_nd("LeafSet024_2K-JPG_NormalGL.jpg", "fallen_leaf_nor", True, -320)
    a_img = img_nd("LeafSet024_2K-JPG_Opacity.jpg", "fallen_leaf_opa", True, -580)

    # Shift dried leaf color to warm amber/russet/olive-tan per instance
    hsv = N.new("ShaderNodeHueSaturation")
    hsv.location = (-200, 200)
    hsv.inputs["Saturation"].default_value = 0.72
    hsv.inputs["Value"].default_value = 0.65
    hue_map = N.new("ShaderNodeMapRange")
    hue_map.location = (-440, 380)
    hue_map.inputs["To Min"].default_value = 0.36  # golden-russet
    hue_map.inputs["To Max"].default_value = 0.48  # faded olive
    K.new(obj_info.outputs["Random"], hue_map.inputs["Value"])
    K.new(hue_map.outputs["Result"], hsv.inputs["Hue"])
    K.new(c_img.outputs["Color"], hsv.inputs["Color"])

    K.new(hsv.outputs["Color"], bsdf.inputs["Base Color"])
    K.new(hsv.outputs["Color"], transl.inputs["Color"])

    r_map = N.new("ShaderNodeMapRange")
    r_map.location = (-160, -60)
    r_map.inputs["To Min"].default_value = 0.48
    r_map.inputs["To Max"].default_value = 0.78
    K.new(r_img.outputs["Color"], r_map.inputs["Value"])
    K.new(r_map.outputs["Result"], bsdf.inputs["Roughness"])

    nmap = N.new("ShaderNodeNormalMap")
    nmap.location = (-140, -320)
    nmap.inputs["Strength"].default_value = 0.75
    K.new(n_img.outputs["Color"], nmap.inputs["Color"])
    K.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    alpha_cut = N.new("ShaderNodeMath")
    alpha_cut.operation = "GREATER_THAN"
    alpha_cut.location = (-140, -560)
    alpha_cut.inputs[1].default_value = 0.42
    K.new(a_img.outputs["Color"], alpha_cut.inputs[0])
    K.new(alpha_cut.outputs["Value"], bsdf.inputs["Alpha"])

    return mat


def build_fallen_leaf_prototypes(parent_col: bpy.types.Collection, mat_leaf: bpy.types.Material) -> bpy.types.Collection:
    leaf_col = bpy.data.collections.new(PREFIX + "leaf_protos")
    parent_col.children.link(leaf_col)
    leaf_col.hide_render = True
    leaf_col.hide_viewport = True

    cells = [(0, 2), (1, 2), (2, 1), (0, 0)]  # 3x3 grid cells of LeafSet024_2K
    for idx, (ci, cj) in enumerate(cells):
        bm = bmesh.new()
        uv_layer = bm.loops.layers.uv.new("UVMap")
        u0, u1 = ci / 3.0 + 0.015, (ci + 1) / 3.0 - 0.015
        v0, v1 = cj / 3.0 + 0.015, (cj + 1) / 3.0 - 0.015
        w, l = 0.044, 0.095
        curl = 0.011 * (1.0 if idx % 2 == 0 else -0.8)
        # 2x2 grid for cupped leaf
        grid = []
        for jj in range(3):
            vy = -l * 0.5 + l * (jj / 2.0)
            row = []
            for ii in range(3):
                vx = -w * 0.5 + w * (ii / 2.0)
                vz = curl * ((ii - 1) ** 2 + 0.4 * (jj - 1) ** 2)
                row.append(bm.verts.new((vx, vy, vz)))
            grid.append(row)
        for jj in range(2):
            for ii in range(2):
                f = bm.faces.new((grid[jj][ii], grid[jj][ii + 1], grid[jj + 1][ii + 1], grid[jj + 1][ii]))
                f.smooth = True
                for lp in f.loops:
                    co = lp.vert.co
                    fu = (co.x + w * 0.5) / w
                    fv = (co.y + l * 0.5) / l
                    lp[uv_layer].uv = (u0 + (u1 - u0) * fu, v0 + (v1 - v0) * fv)

        me = bpy.data.meshes.new(f"{PREFIX}fallen_leaf_{idx:02d}")
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mat_leaf)
        ob = bpy.data.objects.new(f"{PREFIX}fallen_leaf_{idx:02d}", me)
        leaf_col.objects.link(ob)

    return leaf_col


def build_scatter_object(
    col: bpy.types.Collection,
    ground_ob: bpy.types.Object,
    proto_col: bpy.types.Collection,
    leaf_col: bpy.types.Collection,
) -> bpy.types.Object:
    # Minimal placeholder mesh replaced completely inside Geometry Nodes
    me = bpy.data.meshes.new(PREFIX + "scatter")
    bm = bmesh.new()
    bm.verts.new((0, 0, 0))
    bm.to_mesh(me)
    bm.free()
    scatter_ob = bpy.data.objects.new(PREFIX + "scatter", me)
    col.objects.link(scatter_ob)

    ng = bpy.data.node_groups.new(PREFIX + "gn_scatter", "GeometryNodeTree")
    N, K, I = ng.nodes, ng.links, ng.interface
    I.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    I.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    go = N.new("NodeGroupOutput")
    obj_info = N.new("GeometryNodeObjectInfo")
    obj_info.inputs["Object"].default_value = ground_ob

    # --- 1. ~20,000 grass clump instances ---
    attr_dens = N.new("GeometryNodeInputNamedAttribute")
    attr_dens.data_type = "FLOAT"
    attr_dens.inputs["Name"].default_value = "LAWN_density"

    dist_grass = N.new("GeometryNodeDistributePointsOnFaces")
    dist_grass.distribute_method = "POISSON"
    dist_grass.inputs["Distance Min"].default_value = 0.044
    dist_grass.inputs["Density Max"].default_value = 185.0
    dist_grass.inputs["Seed"].default_value = 42
    K.new(obj_info.outputs["Geometry"], dist_grass.inputs["Mesh"])
    K.new(attr_dens.outputs["Attribute"], dist_grass.inputs["Density Factor"])

    col_protos = N.new("GeometryNodeCollectionInfo")
    col_protos.inputs["Collection"].default_value = proto_col
    col_protos.inputs["Separate Children"].default_value = True
    col_protos.inputs["Reset Children"].default_value = True

    rnd_rot_z = N.new("FunctionNodeRandomValue")
    rnd_rot_z.data_type = "FLOAT"
    rnd_rot_z.inputs["Min"].default_value = 0.0
    rnd_rot_z.inputs["Max"].default_value = math.tau
    rnd_rot_z.inputs["Seed"].default_value = 11

    rnd_tilt_x = N.new("FunctionNodeRandomValue")
    rnd_tilt_x.data_type = "FLOAT"
    rnd_tilt_x.inputs["Min"].default_value = -0.14
    rnd_tilt_x.inputs["Max"].default_value = 0.14
    rnd_tilt_x.inputs["Seed"].default_value = 12

    comb_rot = N.new("ShaderNodeCombineXYZ")
    K.new(rnd_tilt_x.outputs["Value"], comb_rot.inputs["X"])
    K.new(rnd_rot_z.outputs["Value"], comb_rot.inputs["Z"])

    # Scale: shorter near path (where density < 0.5), varied 0.78..1.28 elsewhere
    rnd_scl = N.new("FunctionNodeRandomValue")
    rnd_scl.data_type = "FLOAT"
    rnd_scl.inputs["Min"].default_value = 0.78
    rnd_scl.inputs["Max"].default_value = 1.28
    rnd_scl.inputs["Seed"].default_value = 13

    scl_path = N.new("ShaderNodeMapRange")
    scl_path.inputs["From Min"].default_value = 0.15
    scl_path.inputs["From Max"].default_value = 0.85
    scl_path.inputs["To Min"].default_value = 0.55
    scl_path.inputs["To Max"].default_value = 1.05
    K.new(attr_dens.outputs["Attribute"], scl_path.inputs["Value"])

    scl_mul = N.new("ShaderNodeMath")
    scl_mul.operation = "MULTIPLY"
    K.new(rnd_scl.outputs["Value"], scl_mul.inputs[0])
    K.new(scl_path.outputs["Result"], scl_mul.inputs[1])

    inst_grass = N.new("GeometryNodeInstanceOnPoints")
    inst_grass.inputs["Pick Instance"].default_value = True
    K.new(dist_grass.outputs["Points"], inst_grass.inputs["Points"])
    K.new(col_protos.outputs["Instances"], inst_grass.inputs["Instance"])
    K.new(comb_rot.outputs["Vector"], inst_grass.inputs["Rotation"])
    K.new(scl_mul.outputs["Value"], inst_grass.inputs["Scale"])

    # Traveling gust wave via RotateInstances driven by keyframed wind time & strength
    v_t = N.new("ShaderNodeValue")
    v_t.name = "GustTime"
    v_amp = N.new("ShaderNodeValue")
    v_amp.name = "GustAmp"
    frames = list(range(1, L.FRAMES + 1, 3))
    if frames[-1] != L.FRAMES:
        frames.append(L.FRAMES)
    ts_vals = [(fr - 1) / L.FPS for fr in frames]
    amp_vals = [wind.at(t, -0.85, 7.20) for t in ts_vals]
    _write_keys(ng, f'nodes["{v_t.name}"].outputs[0].default_value', frames, [tuple(ts_vals)])
    _write_keys(ng, f'nodes["{v_amp.name}"].outputs[0].default_value', frames, [tuple(amp_vals)])

    ipos = N.new("GeometryNodeInputPosition")
    dot_dir = N.new("ShaderNodeVectorMath")
    dot_dir.operation = "DOT_PRODUCT"
    dot_dir.inputs[1].default_value = (wind.DIR[0], wind.DIR[1], 0.0)
    K.new(ipos.outputs["Position"], dot_dir.inputs[0])

    t_travel = N.new("ShaderNodeMath")
    t_travel.operation = "MULTIPLY"
    t_travel.inputs[1].default_value = -wind.FRONT
    K.new(v_t.outputs[0], t_travel.inputs[0])

    phase_sum = N.new("ShaderNodeMath")
    phase_sum.operation = "ADD"
    K.new(dot_dir.outputs["Value"], phase_sum.inputs[0])
    K.new(t_travel.outputs["Value"], phase_sum.inputs[1])

    wave_sin = N.new("ShaderNodeMath")
    wave_sin.operation = "SINE"
    K.new(phase_sum.outputs["Value"], wave_sin.inputs[0])

    wave_tilt = N.new("ShaderNodeMath")
    wave_tilt.operation = "MULTIPLY"
    K.new(wave_sin.outputs["Value"], wave_tilt.inputs[0])
    K.new(v_amp.outputs[0], wave_tilt.inputs[1])

    tilt_rad = N.new("ShaderNodeMath")
    tilt_rad.operation = "MULTIPLY"
    tilt_rad.inputs[1].default_value = 0.16
    K.new(wave_tilt.outputs["Value"], tilt_rad.inputs[0])

    gust_rot_vec = N.new("ShaderNodeCombineXYZ")
    # Tilt perpendicular to wind direction (0.92, -0.39) -> axis (0.39, 0.92, 0)
    gust_rx = N.new("ShaderNodeMath")
    gust_rx.operation = "MULTIPLY"
    gust_rx.inputs[1].default_value = 0.39
    K.new(tilt_rad.outputs["Value"], gust_rx.inputs[0])
    gust_ry = N.new("ShaderNodeMath")
    gust_ry.operation = "MULTIPLY"
    gust_ry.inputs[1].default_value = 0.92
    K.new(tilt_rad.outputs["Value"], gust_ry.inputs[0])
    K.new(gust_rx.outputs["Value"], gust_rot_vec.inputs["X"])
    K.new(gust_ry.outputs["Value"], gust_rot_vec.inputs["Y"])

    rot_inst = N.new("GeometryNodeRotateInstances")
    rot_inst.inputs["Local Space"].default_value = False
    K.new(inst_grass.outputs["Instances"], rot_inst.inputs["Instances"])
    K.new(gust_rot_vec.outputs["Vector"], rot_inst.inputs["Rotation"])

    # --- 2. ~300 fallen leaves under HERO_TREE (-3.9, 9.2) ---
    p_ground = N.new("GeometryNodeInputPosition")
    tree_ctr = N.new("ShaderNodeVectorMath")
    tree_ctr.operation = "DISTANCE"
    tree_ctr.inputs[1].default_value = (L.HERO_TREE["x"], L.HERO_TREE["y"], ground.z(L.HERO_TREE["x"], L.HERO_TREE["y"]))
    K.new(p_ground.outputs["Position"], tree_ctr.inputs[0])

    leaf_mask = N.new("ShaderNodeMapRange")
    leaf_mask.interpolation_type = "SMOOTHSTEP"
    leaf_mask.inputs["From Min"].default_value = 0.55
    leaf_mask.inputs["From Max"].default_value = 4.20
    leaf_mask.inputs["To Min"].default_value = 1.0
    leaf_mask.inputs["To Max"].default_value = 0.0
    K.new(tree_ctr.outputs["Value"], leaf_mask.inputs["Value"])

    dist_leaves = N.new("GeometryNodeDistributePointsOnFaces")
    dist_leaves.distribute_method = "RANDOM"
    dist_leaves.inputs["Density"].default_value = 5.2
    dist_leaves.inputs["Seed"].default_value = 77
    K.new(obj_info.outputs["Geometry"], dist_leaves.inputs["Mesh"])
    K.new(leaf_mask.outputs["Result"], dist_leaves.inputs["Selection"])

    set_leaf_z = N.new("GeometryNodeSetPosition")
    set_leaf_z.inputs["Offset"].default_value = (0.0, 0.0, 0.012)
    K.new(dist_leaves.outputs["Points"], set_leaf_z.inputs["Geometry"])

    col_leaves = N.new("GeometryNodeCollectionInfo")
    col_leaves.inputs["Collection"].default_value = leaf_col
    col_leaves.inputs["Separate Children"].default_value = True
    col_leaves.inputs["Reset Children"].default_value = True

    rnd_leaf_rot = N.new("FunctionNodeRandomValue")
    rnd_leaf_rot.data_type = "FLOAT_VECTOR"
    rnd_leaf_rot.inputs["Min"].default_value = (-0.22, -0.22, 0.0)
    rnd_leaf_rot.inputs["Max"].default_value = (0.22, 0.22, math.tau)
    rnd_leaf_rot.inputs["Seed"].default_value = 88

    rnd_leaf_scl = N.new("FunctionNodeRandomValue")
    rnd_leaf_scl.data_type = "FLOAT"
    rnd_leaf_scl.inputs["Min"].default_value = 0.75
    rnd_leaf_scl.inputs["Max"].default_value = 1.35
    rnd_leaf_scl.inputs["Seed"].default_value = 89

    inst_leaves = N.new("GeometryNodeInstanceOnPoints")
    inst_leaves.inputs["Pick Instance"].default_value = True
    K.new(set_leaf_z.outputs["Geometry"], inst_leaves.inputs["Points"])
    K.new(col_leaves.outputs["Instances"], inst_leaves.inputs["Instance"])
    K.new(rnd_leaf_rot.outputs["Value"], inst_leaves.inputs["Rotation"])
    K.new(rnd_leaf_scl.outputs["Value"], inst_leaves.inputs["Scale"])

    join = N.new("GeometryNodeJoinGeometry")
    K.new(rot_inst.outputs["Instances"], join.inputs["Geometry"])
    K.new(inst_leaves.outputs["Instances"], join.inputs["Geometry"])
    K.new(join.outputs["Geometry"], go.inputs["Geometry"])

    mod = scatter_ob.modifiers.new("LawnScatter", "NODES")
    mod.node_group = ng
    return scatter_ob


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.fps = L.FPS
    sc.frame_end = L.FRAMES

    col = bpy.data.collections.new("LAWN")
    sc.collection.children.link(col)

    ground_ob = build_ground_mesh(col)
    mat_grass = build_grass_material()
    proto_col = build_grass_prototypes(col, mat_grass)
    mat_leaf = build_fallen_leaf_material()
    leaf_col = build_fallen_leaf_prototypes(col, mat_leaf)
    build_scatter_object(col, ground_ob, proto_col, leaf_col)

    # Verify instance counts via evaluated depsgraph
    sc.frame_set(1)
    dg = bpy.context.evaluated_depsgraph_get()
    n_grass = sum(1 for it in dg.object_instances if it.object.name.startswith(PREFIX + "proto_"))
    n_leaves = sum(1 for it in dg.object_instances if it.object.name.startswith(PREFIX + "fallen_leaf_"))
    print(f"[LAWN] Evaluated instances at f1: grass_clumps={n_grass}, fallen_leaves={n_leaves}", flush=True)

    # Ensure zero cameras/lights and save atomically
    for o in list(bpy.data.objects):
        if o.type in ("CAMERA", "LIGHT"):
            bpy.data.objects.remove(o, do_unlink=True)

    pub_dir = ROOT / "publish"
    pub_dir.mkdir(parents=True, exist_ok=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    if PUB_PATH.is_file():
        shutil.copy2(PUB_PATH, WORK_DIR / "LAWN_prev.blend")

    tmp_path = pub_dir / f".LAWN.{os.getpid()}.tmp.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(tmp_path), compress=True, relative_remap=False)
    os.replace(tmp_path, PUB_PATH)
    print(f"[LAWN] Published {PUB_PATH} ({PUB_PATH.stat().st_size / 1024:.1f} KB)", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
