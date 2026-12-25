"""Verify that LIGHT_world's HDRI bright sun quadrant aligns with LIGHT_sun direction.
Renders two fast 480x270 views into work/LIGHT/:
  1) verify_toward_sun.jpg: camera pointed straight along LIGHT_sun (+local Z) with a bright target ring at dead center.
  2) verify_toward_house.jpg: camera pointed toward -Y (house back facade direction, pitch +12 deg) showing sky behind house.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Quaternion, Vector

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "core"))
import check  # noqa: E402
import layout as L  # noqa: E402
import settings  # noqa: E402


def point_camera(cam_obj: bpy.types.Object, direction: Vector) -> None:
    # Camera looks along -Z, up is +Y
    rot_quat = direction.normalized().to_track_quat("-Z", "Y")
    cam_obj.rotation_mode = "QUATERNION"
    cam_obj.rotation_quaternion = rot_quat


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    col, world, _ = check.link("LIGHT", str(ROOT / "publish" / "LIGHT.blend"))
    sc.collection.children.link(col)
    sc.world = world

    sun_obj = [o for o in col.all_objects if o.type == "LIGHT" and o.data.type == "SUN"][0]
    bpy.context.view_layer.update()
    to_sun = (sun_obj.matrix_world.to_3x3() @ Vector((0.0, 0.0, 1.0))).normalized()

    # Add a thin dark crosshair ring in the exact sun direction at distance 20m so center is unmistakable
    bpy.ops.mesh.primitive_torus_add(major_radius=0.8, minor_radius=0.05, location=to_sun * 20.0)
    ring = bpy.context.active_object
    ring.rotation_mode = "QUATERNION"
    ring.rotation_quaternion = to_sun.to_track_quat("Z", "Y")
    mat = bpy.data.materials.new("ring_mat")
    mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (1.0, 0.05, 0.05, 1.0)
    ring.data.materials.append(mat)

    cam_data = bpy.data.cameras.new("verify_cam")
    cam_data.angle = math.radians(90.0)
    cam_obj = bpy.data.objects.new("verify_cam", cam_data)
    cam_obj.location = (0.0, 0.0, 0.0)
    sc.collection.objects.link(cam_obj)
    sc.camera = cam_obj

    settings.gpu(sc)
    settings.apply(sc, "draft", spp=16, blur=False)
    sc.render.resolution_x = 480
    sc.render.resolution_y = 270
    sc.render.resolution_percentage = 100
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.exposure = -2.2
    sc.render.image_settings.file_format = "JPEG"
    sc.render.image_settings.quality = 90

    out_dir = ROOT / "work" / "LIGHT"
    point_camera(cam_obj, to_sun)
    sc.render.filepath = str(out_dir / "verify_toward_sun.jpg")
    bpy.ops.render.render(write_still=True)

    # Second view: looking toward -Y (behind house, pitch +10 deg)
    ring.hide_render = True
    house_dir = Vector((0.0, -math.cos(math.radians(10.0)), math.sin(math.radians(10.0))))
    point_camera(cam_obj, house_dir)
    sc.render.filepath = str(out_dir / "verify_toward_house.jpg")
    bpy.ops.render.render(write_still=True)

    print(f"[VERIFY] to_sun={tuple(round(x,4) for x in to_sun)} rendered ok", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
