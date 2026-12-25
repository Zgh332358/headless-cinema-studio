"""Reusable 'anti-stock-asset' procedural grime/dust/smudge/wear Shader Node Group.
Inspired by backyard-pov's work/PROPS/grime.py: gives every agent a unified layer of top-facing dust,
roughness smudges, subtle micro-breakup, and slight edge darkening so scanned assets from different
sources (Poly Haven, ambientCG, GSO, Objaverse) look like they belong to the same lived-in world.

Usage as library inside any Blender build script:
  import grime_lib
  grime_lib.dress(mat, dust=0.25, smudge=0.45, breakup=0.30, seed=3.0)

Usage via CLI to generate reusable assets/shared/grime_lib.blend:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python tools\\grime_lib.py
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parent.parent
GROUP_NAME = "SHARED_GrimeDress"


def ensure_node_group() -> bpy.types.ShaderNodeTree:
    """Create (or return existing) procedural grime/dust/smudge ShaderNodeTree."""
    existing = bpy.data.node_groups.get(GROUP_NAME)
    if existing is not None:
        return existing

    ng = bpy.data.node_groups.new(GROUP_NAME, "ShaderNodeTree")
    I, N, K = ng.interface, ng.nodes, ng.links

    def inp(name, sock, default=None, lo=0.0, hi=1.0):
        s = I.new_socket(name, in_out="INPUT", socket_type=sock)
        if default is not None and hasattr(s, "default_value"):
            s.default_value = default
        if hasattr(s, "min_value") and sock == "NodeSocketFloat":
            s.min_value = lo
            s.max_value = hi
        return s

    inp("Base Color", "NodeSocketColor", (0.5, 0.5, 0.5, 1.0))
    inp("Roughness", "NodeSocketFloat", 0.5)
    inp("Dust", "NodeSocketFloat", 0.25)
    inp("Smudge", "NodeSocketFloat", 0.35)
    inp("Breakup", "NodeSocketFloat", 0.25)
    inp("Dust Color", "NodeSocketColor", (0.42, 0.40, 0.36, 1.0))
    inp("Seed", "NodeSocketFloat", 0.0, lo=-1000.0, hi=1000.0)

    I.new_socket("Base Color", in_out="OUTPUT", socket_type="NodeSocketColor")
    I.new_socket("Roughness", in_out="OUTPUT", socket_type="NodeSocketFloat")

    gi = N.new("NodeGroupInput")
    go = N.new("NodeGroupOutput")
    geo = N.new("ShaderNodeNewGeometry")

    # World-space seeded coordinate for macro/micro variation without UV seams
    seed_vec = N.new("ShaderNodeCombineXYZ")
    K.new(gi.outputs["Seed"], seed_vec.inputs["X"])
    K.new(gi.outputs["Seed"], seed_vec.inputs["Y"])
    pos_shift = N.new("ShaderNodeVectorMath")
    pos_shift.operation = "ADD"
    K.new(geo.outputs["Position"], pos_shift.inputs[0])
    K.new(seed_vec.outputs[0], pos_shift.inputs[1])

    # 1. Top-facing dust mask: normal.Z > 0.55 modulated by organic noise
    sep_n = N.new("ShaderNodeSeparateXYZ")
    K.new(geo.outputs["Normal"], sep_n.inputs[0])
    up_ramp = N.new("ShaderNodeMapRange")
    up_ramp.inputs["From Min"].default_value = 0.50
    up_ramp.inputs["From Max"].default_value = 0.92
    up_ramp.interpolation_type = "SMOOTHSTEP"
    K.new(sep_n.outputs["Z"], up_ramp.inputs["Value"])

    n_dust = N.new("ShaderNodeTexNoise")
    n_dust.inputs["Scale"].default_value = 6.5
    n_dust.inputs["Detail"].default_value = 5.0
    n_dust.inputs["Roughness"].default_value = 0.62
    K.new(pos_shift.outputs["Vector"], n_dust.inputs["Vector"])

    dust_var = N.new("ShaderNodeMapRange")
    dust_var.inputs["From Min"].default_value = 0.30
    dust_var.inputs["From Max"].default_value = 0.72
    K.new(n_dust.outputs["Fac"], dust_var.inputs["Value"])

    dust_m1 = N.new("ShaderNodeMath")
    dust_m1.operation = "MULTIPLY"
    K.new(up_ramp.outputs["Result"], dust_m1.inputs[0])
    K.new(dust_var.outputs["Result"], dust_m1.inputs[1])

    dust_fac = N.new("ShaderNodeMath")
    dust_fac.operation = "MULTIPLY"
    dust_fac.use_clamp = True
    K.new(dust_m1.outputs[0], dust_fac.inputs[0])
    K.new(gi.outputs["Dust"], dust_fac.inputs[1])

    # 2. Macro color breakup (subtle warm/cool and value drift across real surfaces)
    n_brk = N.new("ShaderNodeTexNoise")
    n_brk.inputs["Scale"].default_value = 2.4
    n_brk.inputs["Detail"].default_value = 3.0
    K.new(pos_shift.outputs["Vector"], n_brk.inputs["Vector"])

    brk_gain = N.new("ShaderNodeMapRange")
    brk_gain.inputs["From Min"].default_value = 0.25
    brk_gain.inputs["From Max"].default_value = 0.75
    brk_gain.inputs["To Min"].default_value = 0.84
    brk_gain.inputs["To Max"].default_value = 1.12
    K.new(n_brk.outputs["Fac"], brk_gain.inputs["Value"])

    col_mult = N.new("ShaderNodeMix")
    col_mult.data_type = "RGBA"
    col_mult.blend_type = "MULTIPLY"
    K.new(gi.outputs["Breakup"], col_mult.inputs["Factor"])
    K.new(gi.outputs["Base Color"], col_mult.inputs[6])
    K.new(brk_gain.outputs["Result"], col_mult.inputs[7])

    # Blend dust tint on top-facing areas
    col_dust = N.new("ShaderNodeMix")
    col_dust.data_type = "RGBA"
    K.new(dust_fac.outputs[0], col_dust.inputs["Factor"])
    K.new(col_mult.outputs[2], col_dust.inputs[6])
    K.new(gi.outputs["Dust Color"], col_dust.inputs[7])
    K.new(col_dust.outputs[2], go.inputs["Base Color"])

    # 3. Smudge & dust roughness variation (dust raises roughness toward ~0.88; smudges create patchy sheen)
    n_smg = N.new("ShaderNodeTexNoise")
    n_smg.inputs["Scale"].default_value = 14.0
    n_smg.inputs["Detail"].default_value = 6.0
    n_smg.inputs["Roughness"].default_value = 0.58
    K.new(pos_shift.outputs["Vector"], n_smg.inputs["Vector"])

    smg_delta = N.new("ShaderNodeMapRange")
    smg_delta.inputs["From Min"].default_value = 0.28
    smg_delta.inputs["From Max"].default_value = 0.72
    smg_delta.inputs["To Min"].default_value = -0.14
    smg_delta.inputs["To Max"].default_value = 0.20
    K.new(n_smg.outputs["Fac"], smg_delta.inputs["Value"])

    smg_scaled = N.new("ShaderNodeMath")
    smg_scaled.operation = "MULTIPLY"
    K.new(smg_delta.outputs["Result"], smg_scaled.inputs[0])
    K.new(gi.outputs["Smudge"], smg_scaled.inputs[1])

    r_add = N.new("ShaderNodeMath")
    r_add.operation = "ADD"
    r_add.use_clamp = True
    K.new(gi.outputs["Roughness"], r_add.inputs[0])
    K.new(smg_scaled.outputs[0], r_add.inputs[1])

    r_dust = N.new("ShaderNodeMix")
    r_dust.data_type = "FLOAT"
    K.new(dust_fac.outputs[0], r_dust.inputs["Factor"])
    K.new(r_add.outputs[0], r_dust.inputs[2])
    r_dust.inputs[3].default_value = 0.88
    K.new(r_dust.outputs[0], go.inputs["Roughness"])

    return ng


def dress(
    mat: bpy.types.Material,
    dust: float = 0.25,
    smudge: float = 0.35,
    breakup: float = 0.25,
    seed: float = 0.0,
) -> bool:
    """Splice SHARED_GrimeDress into a material's Principled BSDF Base Color & Roughness."""
    if not mat or not mat.node_tree:
        return False
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.bl_idname == "ShaderNodeBsdfPrincipled"), None)
    if bsdf is None:
        return False

    ng = ensure_node_group()
    g = nt.nodes.new("ShaderNodeGroup")
    g.node_tree = ng
    g.label = "GrimeDress"
    g.inputs["Dust"].default_value = float(dust)
    g.inputs["Smudge"].default_value = float(smudge)
    g.inputs["Breakup"].default_value = float(breakup)
    g.inputs["Seed"].default_value = float(seed)

    for sock_name in ("Base Color", "Roughness"):
        inp = bsdf.inputs[sock_name]
        if inp.is_linked:
            src = inp.links[0].from_socket
            nt.links.remove(inp.links[0])
            nt.links.new(src, g.inputs[sock_name])
        else:
            g.inputs[sock_name].default_value = inp.default_value
        nt.links.new(g.outputs[sock_name], inp)
    return True


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ng = ensure_node_group()
    ng.use_fake_user = True
    out = ROOT / "assets" / "shared" / "grime_lib.blend"
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp.blend")
    bpy.ops.wm.save_as_mainfile(filepath=str(tmp), compress=True)
    os.replace(tmp, out)
    print(f"built {out} (group '{GROUP_NAME}', {len(ng.nodes)} nodes)")
    return 0


if __name__ == "__main__":
    os._exit(main())
