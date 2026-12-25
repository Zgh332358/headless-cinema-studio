"""Inspect all Poly Haven .blend assets needed by LIVING to verify exact dimensions, facing, materials, and image paths."""
import os
import sys
from pathlib import Path
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent.parent.parent
BLENDS = [
    "assets/ph/ArmChair_01/ArmChair_01_2k.blend",
    "assets/ph/sofa_02/sofa_02_2k.blend",
    "assets/ph/coffee_table_round_01/coffee_table_round_01_2k.blend",
    "assets/ph/potted_plant_01/potted_plant_01_2k.blend",
    "assets/ph/brass_vase_01/brass_vase_01_2k.blend",
    "assets/ph/modern_ceiling_lamp_01/modern_ceiling_lamp_01_2k.blend",
]

for rel in BLENDS:
    p = ROOT / rel
    bpy.ops.wm.read_factory_settings(use_empty=True)
    with bpy.data.libraries.load(str(p), link=False) as (src, dst):
        print("=" * 72)
        print(f"ASSET: {rel}")
        print(f"  collections={list(src.collections)} objects={list(src.objects)} materials={list(src.materials)} images={list(src.images)}")
        dst.objects = list(src.objects)
    sc = bpy.context.scene
    for o in dst.objects:
        if o:
            sc.collection.objects.link(o)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    all_pts = []
    for o in bpy.data.objects:
        eo = o.evaluated_get(dg)
        print(f"  OBJ {o.name!r} type={o.type} parent={o.parent.name if o.parent else None} loc={[round(v,3) for v in o.location]} rot={[round(v,3) for v in o.rotation_euler]} scale={[round(v,3) for v in o.scale]} mods={[m.type for m in o.modifiers]}")
        if o.type == "MESH" and eo.bound_box:
            pts = [eo.matrix_world @ Vector(c) for c in eo.bound_box]
            all_pts.extend(pts)
            lo = [min(c[i] for c in pts) for i in range(3)]
            hi = [max(c[i] for c in pts) for i in range(3)]
            print(f"    bbox X[{lo[0]:.3f},{hi[0]:.3f}] Y[{lo[1]:.3f},{hi[1]:.3f}] Z[{lo[2]:.3f},{hi[2]:.3f}] size=({hi[0]-lo[0]:.3f},{hi[1]-lo[1]:.3f},{hi[2]-lo[2]:.3f}) tris={max(0, len(eo.data.loops)-2*len(eo.data.polygons))}")
            # Also check centroid of highest-Z vertices to determine back vs front of chair/sofa!
            me = eo.data
            if len(me.vertices) > 0:
                wpts = [eo.matrix_world @ v.co for v in me.vertices]
                z_top = lo[2] + 0.75 * (hi[2] - lo[2])
                top_pts = [v for v in wpts if v.z >= z_top]
                if top_pts:
                    cx = sum(v.x for v in top_pts) / len(top_pts)
                    cy = sum(v.y for v in top_pts) / len(top_pts)
                    midx = 0.5 * (lo[0] + hi[0])
                    midy = 0.5 * (lo[1] + hi[1])
                    print(f"    top25% centroid offset from bbox center: dx={cx-midx:+.3f}, dy={cy-midy:+.3f} (backrest is in this direction!)")
    if all_pts:
        lo = [min(c[i] for c in all_pts) for i in range(3)]
        hi = [max(c[i] for c in all_pts) for i in range(3)]
        print(f"  TOTAL BBOX: X[{lo[0]:.3f},{hi[0]:.3f}] Y[{lo[1]:.3f},{hi[1]:.3f}] Z[{lo[2]:.3f},{hi[2]:.3f}] size=({hi[0]-lo[0]:.3f},{hi[1]-lo[1]:.3f},{hi[2]-lo[2]:.3f})")
    for m in bpy.data.materials:
        print(f"  MAT {m.name!r} nodes={[n.bl_idname for n in m.node_tree.nodes] if m.node_tree else []}")
        if m.node_tree:
            for n in m.node_tree.nodes:
                if n.bl_idname == "ShaderNodeTexImage":
                    im = n.image
                    print(f"    TEX node={n.name!r} img={im.name if im else None} path={im.filepath if im else None} cs={im.colorspace_settings.name if im else None} packed={bool(im.packed_file) if im else None}")
                elif n.bl_idname == "ShaderNodeBsdfPrincipled":
                    em = n.inputs.get("Emission Strength")
                    if em:
                        print(f"    BSDF emission_strength={em.default_value} linked={em.is_linked}")
sys.stdout.flush()
os._exit(0)
