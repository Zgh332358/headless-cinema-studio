"""Detailed geometry profile check for ArmChair_01, sofa_02, coffee_table_round_01, modern_ceiling_lamp_01, potted_plant_01."""
import os
from pathlib import Path
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent.parent.parent

def load_all(rel):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    with bpy.data.libraries.load(str(ROOT / rel), link=False) as (src, dst):
        dst.objects = list(src.objects)
    for o in dst.objects:
        if o:
            bpy.context.scene.collection.objects.link(o)
    bpy.context.view_layer.update()
    return bpy.context.evaluated_depsgraph_get()

# 1. ArmChair_01 & sofa_02: slice Y into 5 bins and print max Z in each bin
for rel in ("assets/ph/ArmChair_01/ArmChair_01_2k.blend", "assets/ph/sofa_02/sofa_02_2k.blend"):
    dg = load_all(rel)
    pts = []
    for o in bpy.data.objects:
        if o.type == "MESH":
            eo = o.evaluated_get(dg)
            me = eo.to_mesh()
            pts.extend(eo.matrix_world @ v.co for v in me.vertices)
            eo.to_mesh_clear()
    y0, y1 = min(p.y for p in pts), max(p.y for p in pts)
    print(f"=== {rel} Y[{y0:.3f}, {y1:.3f}] ===")
    bins = 6
    for i in range(bins):
        a = y0 + (y1 - y0) * i / bins
        b = y0 + (y1 - y0) * (i + 1) / bins
        sub = [p.z for p in pts if a <= p.y <= b]
        # Also check center X only (|x| < 0.25) so armrests don't confuse backrest!
        sub_c = [p.z for p in pts if a <= p.y <= b and abs(p.x) < 0.25]
        print(f"  Y[{a:+.3f},{b:+.3f}]: maxZ_all={max(sub):.3f}  maxZ_centerX={max(sub_c) if sub_c else -1:.3f}")

# 2. modern_ceiling_lamp_01: slice Z into 10 bins and print max radius
dg = load_all("assets/ph/modern_ceiling_lamp_01/modern_ceiling_lamp_01_2k.blend")
pts = []
for o in bpy.data.objects:
    if o.type == "MESH":
        eo = o.evaluated_get(dg)
        me = eo.to_mesh()
        pts.extend(eo.matrix_world @ v.co for v in me.vertices)
        eo.to_mesh_clear()
z0, z1 = min(p.z for p in pts), max(p.z for p in pts)
print(f"=== modern_ceiling_lamp_01 Z[{z0:.3f}, {z1:.3f}] ===")
for i in range(12):
    a = z0 + (z1 - z0) * i / 12
    b = z0 + (z1 - z0) * (i + 1) / 12
    sub = [math.hypot(p.x, p.y) for p in pts if a <= p.z <= b] if 'math' in dir() else [(p.x**2 + p.y**2)**0.5 for p in pts if a <= p.z <= b]
    print(f"  Z[{a:.3f},{b:.3f}]: count={len(sub):5d} maxR={max(sub) if sub else 0:.3f}")

# 3. coffee_table_round_01: check modifiers & top surface Z
dg = load_all("assets/ph/coffee_table_round_01/coffee_table_round_01_2k.blend")
for o in bpy.data.objects:
    if o.type == "MESH":
        print(f"=== coffee_table_round_01 mods={[(m.name, m.type, getattr(m, 'node_group', None)) for m in o.modifiers]} ===")
        eo = o.evaluated_get(dg)
        me = eo.to_mesh()
        pts = [eo.matrix_world @ v.co for v in me.vertices]
        eo.to_mesh_clear()
        z_hi = max(p.z for p in pts)
        top_zs = sorted(p.z for p in pts if p.z > z_hi - 0.05 and (p.x**2+p.y**2)**0.5 < 0.4)
        print(f"  minZ={min(p.z for p in pts):.4f} maxZ={z_hi:.4f} center-top medianZ={top_zs[len(top_zs)//2] if top_zs else -1:.4f} minCenterTop={min(top_zs) if top_zs else -1:.4f}")

# 4. potted_plant_01: check pebbles Z & leaves modifiers
dg = load_all("assets/ph/potted_plant_01/potted_plant_01_2k.blend")
for o in bpy.data.objects:
    if o.type == "MESH":
        eo = o.evaluated_get(dg)
        me = eo.to_mesh()
        pts = [eo.matrix_world @ v.co for v in me.vertices]
        eo.to_mesh_clear()
        print(f"=== potted_plant {o.name}: mods={[m.type for m in o.modifiers]} Z[{min(p.z for p in pts):.4f},{max(p.z for p in pts):.4f}] ===")

import sys
sys.stdout.flush()
os._exit(0)
