"""Cross-area BVH intersection & eye-clearance validator (zero GPU).
Builds the assembled scene via core/assemble.py and checks:
  1. Camera eye clearance from all solid scene geometry along camera.json (warns if < 12 cm).
  2. Mesh-to-mesh BVH intersections between DIFFERENT top-level collections (catches cross-agent overlaps).

Usage:
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python core\\clash.py -- [--frames 1,120,240,360] [--min-eye-cm 12]
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import assemble as A  # noqa: E402
import layout as L  # noqa: E402


def _aabb_overlap(a, b, pad: float = 0.002) -> bool:
    return (
        a[0] <= b[3] + pad and a[3] >= b[0] - pad
        and a[1] <= b[4] + pad and a[4] >= b[1] - pad
        and a[2] <= b[5] + pad and a[5] >= b[2] - pad
    )


def _world_bvh(ob, dg):
    ev = ob.evaluated_get(dg)
    me = ev.to_mesh()
    if not me or len(me.polygons) == 0:
        if me:
            ev.to_mesh_clear()
        return None, None
    M = ev.matrix_world
    verts = [M @ v.co for v in me.vertices]
    polys = [tuple(p.vertices) for p in me.polygons]
    ev.to_mesh_clear()
    xs = [v.x for v in verts]
    ys = [v.y for v in verts]
    zs = [v.z for v in verts]
    aabb = (min(xs), min(ys), min(zs), max(xs), max(ys), max(zs))
    return BVHTree.FromPolygons(verts, polys), aabb


def main() -> int:
    av = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    opt = lambda n, d=None: av[av.index("--" + n) + 1] if "--" + n in av else d
    min_eye_m = float(opt("min-eye-cm", "12.0")) / 100.0
    default_frames = [1, max(1, L.FRAMES // 3), max(1, (2 * L.FRAMES) // 3), max(1, L.FRAMES - 5)]
    frames = [int(x) for x in opt("frames", ",".join(map(str, default_frames))).split(",") if x.strip()]

    t0 = time.time()
    sc, cam_rows = A.build()

    # Map each object to its owning top-level area collection
    owner: dict[str, str] = {}
    for top in sc.collection.children:
        for ob in top.all_objects:
            owner[ob.name] = top.name
    for ob in sc.collection.objects:
        owner.setdefault(ob.name, "GREYBOX")

    eye_hits: list[str] = []
    cross_hits: list[str] = []

    for fr in frames:
        fr_c = max(1, min(len(cam_rows), fr))
        sc.frame_set(fr_c)
        dg = bpy.context.evaluated_depsgraph_get()
        eye_pos = Vector(cam_rows[fr_c - 1][:3])

        trees: list[tuple[str, str, BVHTree, tuple]] = []
        for ob in sc.objects:
            if ob.type != "MESH" or ob.hide_render:
                continue
            bvh, aabb = _world_bvh(ob, dg)
            if bvh is None:
                continue
            area = owner.get(ob.name, "ROOT")
            trees.append((area, ob.name, bvh, aabb))

            # 1. Eye clearance check
            loc, _, _, dist = bvh.find_nearest(eye_pos, min_eye_m)
            if loc is not None and dist is not None and dist < min_eye_m:
                eye_hits.append(
                    f"f{fr_c:04d}: EYE {dist * 100:.1f} cm from {area}/{ob.name} at ({loc.x:.2f},{loc.y:.2f},{loc.z:.2f})"
                )

        # 2. Cross-area pairwise BVH intersection check
        n = len(trees)
        for i in range(n):
            ai, ni, bi, abi = trees[i]
            for j in range(i + 1, n):
                aj, nj, bj, abj = trees[j]
                if ai == aj:
                    continue
                if not _aabb_overlap(abi, abj):
                    continue
                ov = bi.overlap(bj)
                if ov:
                    cross_hits.append(f"f{fr_c:04d}: {ai}/{ni} <-> {aj}/{nj} ({len(ov)} overlapping face pairs)")

    print(f"CLASH CHECK ({len(frames)} frames, {len(trees)} meshes, {time.time() - t0:.1f}s):")
    if not eye_hits and not cross_hits:
        print("  OK: 0 eye-clearance violations and 0 cross-area mesh overlaps.")
        return 0
    for h in eye_hits[:20]:
        print("  EYE-WARN:", h)
    for h in cross_hits[:20]:
        print("  OVERLAP:", h)
    if len(eye_hits) > 20 or len(cross_hits) > 20:
        print(f"  ... ({len(eye_hits)} eye alerts, {len(cross_hits)} cross-area overlaps total)")
    return 1 if eye_hits else 0


if __name__ == "__main__":
    os._exit(main())
