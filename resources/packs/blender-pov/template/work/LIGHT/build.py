"""Build publish/LIGHT.blend atomically: 4K PureSky late-afternoon World + physical Cycles Sun.

Usage (via queue):
  .\\venv\\Scripts\\python.exe tools\\q.py cpu -- blender -b -Y --factory-startup --python work\\LIGHT\\build.py

Contract compliance:
  - Single top-level collection `LIGHT` + single World `LIGHT_world`.
  - All datablocks prefixed `LIGHT_`.
  - External HDRI referenced via relative path `//../assets/hdri/citrus_orchard_road_puresky_4k.exr` (never packed).
  - Atomic save in publish/ via temp file + os.replace; previous publish backed up to work/LIGHT/LIGHT_prev.blend.
"""
from __future__ import annotations

import math
import os
import shutil
import sys
from pathlib import Path

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "core"))
import layout as L  # noqa: E402

# ---------------------------------------------------------------------------
# Calibrated late-afternoon lighting parameters (v2)
# ---------------------------------------------------------------------------
HDRI_FILENAME = "citrus_orchard_road_puresky_4k.exr"
HDRI_REL_PATH = f"//../assets/hdri/{HDRI_FILENAME}"
HDRI_ABS_PATH = ROOT / "assets" / "hdri" / HDRI_FILENAME

# Measured from citrus_orchard_road_puresky_4k.exr (4096x2048):
# Bright warm cloud-break sun aureole & horizon glow sit cleanly at u = 0.580.
# Blender Cycles equirectangular mapping: u = 0.5 - atan2(dir.y, dir.x) / (2*pi)
# => native polar angle of HDRI sun quadrant: phi_hdri = (0.5 - u_sun) * 360 deg = -28.8 deg.
# Scene sun direction from layout.SUN: azimuth_deg_left_of_Y = +36 deg CCW from +Y (+90 deg)
# => world polar angle of scene sun: phi_sun = 90 + 36 = 126.0 deg.
# Mapping (vector_type='POINT') applies Rz(rz) to world ray dir before equirect lookup:
# phi' = phi_sun + rz == phi_hdri  =>  rz = phi_hdri - phi_sun = -154.8 deg (+205.2 deg).
HDRI_SUN_U = 0.580

SKY_STRENGTH = 2.4          # Horizontal sky irradiance = 4.11 * 2.4 = 9.86 W/m^2; airy luminous clouds behind roof
SKY_CLAMP_MAX = 25.0        # Clamps only 5 stray horizon pixels (R>100) to prevent glossy fireflies

SUN_ELEV_DEG = float(L.SUN["elevation_deg"])                 # 26.0 deg (airmass ~ 2.28)
SUN_AZIM_LEFT_Y_DEG = float(L.SUN["azimuth_deg_left_of_Y"])  # 36.0 deg left of +Y
SUN_ANGLE_DEG = 0.53        # Physical solar disc angular diameter (~0.00925 rad)
SUN_COLOR = (1.0, 0.86, 0.68)  # Physical ~4250 K late-afternoon direct sunlight (pure cool-sky contrast)
SUN_ENERGY = 58.0           # Normal irradiance; horiz direct = 58*0.877*sin(26) = 22.3 (sun/sky = 2.26)


def compute_hdri_z_rotation_deg() -> float:
    """Compute Mapping (POINT) Rotation Z in degrees aligning HDRI bright quadrant with layout.SUN."""
    phi_hdri_deg = (0.5 - HDRI_SUN_U) * 360.0
    phi_sun_deg = 90.0 + SUN_AZIM_LEFT_Y_DEG
    rz_deg = (phi_hdri_deg - phi_sun_deg + 180.0) % 360.0 - 180.0
    return rz_deg


def build_world() -> bpy.types.World:
    if not HDRI_ABS_PATH.is_file():
        raise FileNotFoundError(f"Missing HDRI asset: {HDRI_ABS_PATH}")

    w = bpy.data.worlds.new("LIGHT_world")
    if w.node_tree is None:
        w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()

    # Load HDRI from absolute path first so Blender validates dimensions/colorspace,
    # then assign exact relative path relative to publish/LIGHT.blend.
    img = bpy.data.images.load(str(HDRI_ABS_PATH), check_existing=False)
    img.name = "LIGHT_hdri_citrus_orchard_4k"
    img.filepath = HDRI_REL_PATH
    try:
        img.colorspace_settings.name = "Linear Rec.709"
    except Exception:
        pass

    n_coord = nt.nodes.new("ShaderNodeTexCoord")
    n_coord.name = "LIGHT_tex_coord"
    n_coord.location = (-900, 0)

    n_map = nt.nodes.new("ShaderNodeMapping")
    n_map.name = "LIGHT_hdri_mapping"
    n_map.vector_type = "POINT"
    rz_deg = compute_hdri_z_rotation_deg()
    n_map.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(rz_deg))
    n_map.location = (-700, 0)

    n_env = nt.nodes.new("ShaderNodeTexEnvironment")
    n_env.name = "LIGHT_hdri_env"
    n_env.image = img
    n_env.projection = "EQUIRECTANGULAR"
    n_env.interpolation = "Linear"
    n_env.location = (-460, 0)

    # Gently clamp only the handful of stray red horizon pixels (lum > 25) so sky dome
    # clouds remain 100% untouched while eliminating glossy micro-fireflies.
    n_clamp = nt.nodes.new("ShaderNodeVectorMath")
    n_clamp.name = "LIGHT_hdri_spike_clamp"
    n_clamp.operation = "MINIMUM"
    n_clamp.inputs[1].default_value = (SKY_CLAMP_MAX, SKY_CLAMP_MAX, SKY_CLAMP_MAX)
    n_clamp.location = (-200, 0)

    n_bg = nt.nodes.new("ShaderNodeBackground")
    n_bg.name = "LIGHT_background"
    n_bg.inputs["Strength"].default_value = SKY_STRENGTH
    n_bg.location = (40, 0)

    n_out = nt.nodes.new("ShaderNodeOutputWorld")
    n_out.name = "LIGHT_world_output"
    n_out.location = (260, 0)

    nt.links.new(n_coord.outputs["Generated"], n_map.inputs["Vector"])
    nt.links.new(n_map.outputs["Vector"], n_env.inputs["Vector"])
    nt.links.new(n_env.outputs["Color"], n_clamp.inputs[0])
    nt.links.new(n_clamp.outputs["Vector"], n_bg.inputs["Color"])
    nt.links.new(n_bg.outputs["Background"], n_out.inputs["Surface"])

    # World MIS settings for clean 4K HDRI sampling
    if hasattr(w, "cycles"):
        if hasattr(w.cycles, "sampling_method"):
            w.cycles.sampling_method = "AUTOMATIC"
        if hasattr(w.cycles, "sample_map_resolution"):
            w.cycles.sample_map_resolution = 2048

    print(
        f"[LIGHT] World={w.name} HDRI={HDRI_REL_PATH} rz={rz_deg:.2f} deg "
        f"strength={SKY_STRENGTH:.2f} clamp={SKY_CLAMP_MAX:.1f}",
        flush=True,
    )
    return w


def build_sun(col: bpy.types.Collection) -> bpy.types.Object:
    sun_data = bpy.data.lights.new("LIGHT_sun", type="SUN")
    sun_data.energy = SUN_ENERGY
    sun_data.angle = math.radians(SUN_ANGLE_DEG)
    sun_data.color = SUN_COLOR
    if hasattr(sun_data, "use_shadow"):
        sun_data.use_shadow = True
    if hasattr(sun_data, "cycles") and hasattr(sun_data.cycles, "use_multiple_importance_sampling"):
        sun_data.cycles.use_multiple_importance_sampling = True

    sun_obj = bpy.data.objects.new("LIGHT_sun", sun_data)
    sun_obj.location = (0.0, 0.0, 12.0)
    sun_obj.rotation_mode = "XYZ"
    sun_obj.rotation_euler = (
        math.radians(-(90.0 - SUN_ELEV_DEG)),
        0.0,
        math.radians(SUN_AZIM_LEFT_Y_DEG),
    )
    col.objects.link(sun_obj)

    # Verify direction vector TO sun (+local Z in world space)
    bpy.context.view_layer.update()
    to_sun = (sun_obj.matrix_world.to_3x3() @ Vector((0.0, 0.0, 1.0))).normalized()
    elev_check = math.degrees(math.asin(max(-1.0, min(1.0, to_sun.z))))
    phi_check = math.degrees(math.atan2(to_sun.y, to_sun.x))
    az_left_y = phi_check - 90.0
    print(
        f"[LIGHT] Sun={sun_obj.name} to_sun=({to_sun.x:.4f},{to_sun.y:.4f},{to_sun.z:.4f}) "
        f"elev={elev_check:.2f} deg az_left_of_Y={az_left_y:.2f} deg "
        f"energy={SUN_ENERGY:.1f} angle={SUN_ANGLE_DEG:.2f} deg color={SUN_COLOR}",
        flush=True,
    )
    return sun_obj


def main() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene

    col = bpy.data.collections.new("LIGHT")
    sc.collection.children.link(col)

    world = build_world()
    sc.world = world
    build_sun(col)

    # Ensure no stray worlds/objects/cameras exist
    for w in list(bpy.data.worlds):
        if w != world:
            bpy.data.worlds.remove(w)

    pub_dir = ROOT / "publish"
    pub_dir.mkdir(parents=True, exist_ok=True)
    pub_path = pub_dir / "LIGHT.blend"

    # Keep backup of previous published version inside work/LIGHT/
    work_dir = ROOT / "work" / "LIGHT"
    work_dir.mkdir(parents=True, exist_ok=True)
    if pub_path.is_file():
        shutil.copy2(pub_path, work_dir / "LIGHT_prev.blend")

    # Atomic save inside publish/ so relative path //../assets/hdri/... matches publish/LIGHT.blend
    tmp_path = pub_dir / f".LIGHT.{os.getpid()}.tmp.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(tmp_path), compress=True, relative_remap=False)
    os.replace(tmp_path, pub_path)
    print(f"[LIGHT] Published atomically to {pub_path} ({pub_path.stat().st_size / 1024:.1f} KB)", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
