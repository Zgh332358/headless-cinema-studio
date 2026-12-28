"""Minimal headless Blender Cycles + OpenEXR smoke script for CI verification (macOS Apple Silicon / Windows / Linux).

Usage:
  ./venv/bin/python tools/q.py gpu -- blender -b -Y --factory-startup --python scripts/ci-blender-smoke.py -- /tmp/hc-mac-film
"""
from __future__ import annotations

import sys
from pathlib import Path

import bpy


def main() -> int:
    argv = sys.argv
    extra = argv[argv.index("--") + 1 :] if "--" in argv else []
    root = Path(extra[0]).resolve() if extra else Path.cwd()

    sys.path.insert(0, str(root / "core"))
    import settings  # noqa: E402

    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    settings.gpu(sc)
    settings.apply(sc, quality="draft", spp=8, blur=False)
    settings.exr(sc, layers=False)
    sc.render.resolution_x = 320
    sc.render.resolution_y = 180

    bpy.ops.mesh.primitive_cube_add(size=1.2, location=(0.0, 0.0, 0.6))
    bpy.ops.mesh.primitive_plane_add(size=6.0, location=(0.0, 0.0, 0.0))

    world = bpy.data.worlds.new("SmokeWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[1].default_value = 1.2
    sc.world = world

    cam_data = bpy.data.cameras.new("SmokeCam")
    cam = bpy.data.objects.new("SmokeCam", cam_data)
    sc.collection.objects.link(cam)
    cam.location = (2.6, -2.8, 1.8)
    cam.rotation_euler = (1.1, 0.0, 0.72)
    sc.camera = cam

    out_dir = root / "render" / "test_frames"
    out_dir.mkdir(parents=True, exist_ok=True)
    for f in (1, 2):
        sc.frame_set(f)
        sc.render.filepath = str(out_dir / f"f{f:04d}.exr")
        bpy.ops.render.render(write_still=True)

    print("CI_BLENDER_EXR_SMOKE_OK", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
