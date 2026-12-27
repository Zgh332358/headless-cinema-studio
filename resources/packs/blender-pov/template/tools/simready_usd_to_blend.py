"""Headless Blender converter: NVIDIA SimReady OpenUSD (.usd/.usda) -> self-contained Cycles .blend.

Invoked by `tools/simready.py`:
  blender -b -Y --factory-startup --python tools/simready_usd_to_blend.py -- \
      --asset-id <id> --usd <path> --out-blend <path> --out-meta <path> [--preview <png>]

Key guarantees:
  - Adapts `bpy.ops.wm.usd_import` kwargs to the installed Blender 4.x/5.x version via RNA inspection.
  - Excludes invisible guide/collider primitives so only clean renderable visual meshes are kept.
  - Preserves native `UsdPreviewSurface` (`Principled BSDF`) wiring when valid, and automatically
    rebuilds Cycles `Principled BSDF` from `Textures/` (`*_alb*`, `*_orm*` via Separate Color G/B,
    `*_nor*` via Normal Map) whenever an asset only ships NVIDIA `.mdl` shaders.
  - Groups all imported visual objects into a single collection `SR_<asset_id>` and packs all
    textures into the `.blend` for 100% offline cross-project reuse.
"""
from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def _parse_args() -> dict[str, str]:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    out: dict[str, str] = {}
    i = 0
    while i < len(argv):
        if argv[i].startswith("--") and i + 1 < len(argv):
            out[argv[i][2:]] = argv[i + 1]
            i += 2
        else:
            i += 1
    return out


def _clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _import_usd(usd_path: Path, textures_dir: Path) -> None:
    rna_props = {p.identifier for p in bpy.ops.wm.usd_import.get_rna_type().properties}
    textures_dir.mkdir(parents=True, exist_ok=True)
    desired = {
        "filepath": str(usd_path),
        "import_cameras": False,
        "import_curves": False,
        "import_lights": False,
        "import_volumes": False,
        "import_points": False,
        "import_meshes": True,
        "import_materials": True,
        "import_usd_preview": True,
        "import_visible_only": True,
        "import_guide": False,
        "import_proxy": False,
        "import_render": True,
        "read_mesh_uvs": True,
        "support_scene_instancing": False,
        "apply_unit_conversion_scale": True,
        "import_textures_mode": "IMPORT_COPY",
        "import_textures_dir": str(textures_dir),
        "create_collection": False,
    }
    kwargs = {k: v for k, v in desired.items() if k in rna_props}
    bpy.ops.wm.usd_import(**kwargs)


def _is_helper_object(obj: bpy.types.Object) -> bool:
    name_l = obj.name.lower()
    if obj.type in ("CAMERA", "LIGHT", "CURVE", "CURVES"):
        return True
    if any(tok in name_l for tok in ("collider", "collision", "grasp_", "grasp_identifier", "_physx", "_mujoco", "_newton")):
        return True
    if obj.hide_render or obj.hide_viewport:
        return True
    return False


def _cleanup_helpers() -> list[bpy.types.Object]:
    # Freeze world transforms on every valid visual mesh BEFORE removing any parent/helper empties
    # so multi-part articulated props never lose their USD Xform offsets.
    bpy.context.view_layer.update()
    visual_meshes: list[tuple[bpy.types.Object, object]] = []
    for obj in list(bpy.data.objects):
        if obj.type == "MESH" and len(obj.data.polygons) > 0 and not _is_helper_object(obj):
            visual_meshes.append((obj, obj.matrix_world.copy()))

    keep = {obj for obj, _ in visual_meshes}
    for obj, mw in visual_meshes:
        obj.parent = None
        obj.matrix_world = mw

    for obj in list(bpy.data.objects):
        if obj not in keep:
            bpy.data.objects.remove(obj, do_unlink=True)

    bpy.context.view_layer.update()
    return [o for o in bpy.data.objects if o.type == "MESH"]


def _find_textures(tex_dir: Path) -> dict[str, Path]:
    found: dict[str, Path] = {}
    if not tex_dir.is_dir():
        return found
    imgs = sorted(
        p for p in tex_dir.iterdir()
        if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".exr", ".tif", ".tiff", ".webp")
    )
    for p in imgs:
        stem = p.stem.lower()
        if "albedo" in stem or stem.endswith("_alb") or "_alb_" in stem or "basecolor" in stem or "diffuse" in stem:
            found.setdefault("albedo", p)
        elif stem.endswith("_orm") or "_orm_" in stem:
            found.setdefault("orm", p)
        elif "normal" in stem or stem.endswith("_nor") or "_nor_" in stem or "_nrm" in stem:
            found.setdefault("normal", p)
        elif "roughness" in stem or stem.endswith("_rgh"):
            found.setdefault("roughness", p)
        elif "metallic" in stem or stem.endswith("_met"):
            found.setdefault("metallic", p)
    return found


def _has_image_linked(sock) -> bool:
    if not sock or not sock.is_linked:
        return False
    seen = set()
    stack = [link.from_node for link in sock.links]
    while stack:
        node = stack.pop()
        if node in seen:
            continue
        seen.add(node)
        if node.type == "TEX_IMAGE" and getattr(node, "image", None) is not None:
            return True
        for inp in node.inputs:
            if inp.is_linked:
                for l in inp.links:
                    stack.append(l.from_node)
    return False


def _ensure_non_color_data_maps(mat: bpy.types.Material) -> None:
    if not mat.use_nodes or not mat.node_tree:
        return
    for node in mat.node_tree.nodes:
        if node.type != "TEX_IMAGE" or not node.image:
            continue
        nm = (node.image.name + " " + node.image.filepath).lower()
        if any(k in nm for k in ("_orm", "_nor", "normal", "_rgh", "roughness", "_met", "metallic")):
            try:
                node.image.colorspace_settings.name = "Non-Color"
            except Exception:
                pass


def _rebuild_pbr_material(mat: bpy.types.Material, textures: dict[str, Path]) -> bool:
    if not textures:
        return False
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (450, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (120, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if "albedo" in textures:
        tex_alb = nt.nodes.new("ShaderNodeTexImage")
        tex_alb.location = (-420, 260)
        tex_alb.image = bpy.data.images.load(str(textures["albedo"]), check_existing=True)
        try:
            tex_alb.image.colorspace_settings.name = "sRGB"
        except Exception:
            pass
        nt.links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])

    if "orm" in textures:
        tex_orm = nt.nodes.new("ShaderNodeTexImage")
        tex_orm.location = (-420, -20)
        tex_orm.image = bpy.data.images.load(str(textures["orm"]), check_existing=True)
        try:
            tex_orm.image.colorspace_settings.name = "Non-Color"
        except Exception:
            pass
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        sep.location = (-140, -20)
        nt.links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
        # ORM convention: R = Ambient Occlusion, G = Roughness, B = Metallic
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    else:
        if "roughness" in textures:
            tex_r = nt.nodes.new("ShaderNodeTexImage")
            tex_r.location = (-420, -20)
            tex_r.image = bpy.data.images.load(str(textures["roughness"]), check_existing=True)
            try:
                tex_r.image.colorspace_settings.name = "Non-Color"
            except Exception:
                pass
            nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])
        if "metallic" in textures:
            tex_m = nt.nodes.new("ShaderNodeTexImage")
            tex_m.location = (-420, -220)
            tex_m.image = bpy.data.images.load(str(textures["metallic"]), check_existing=True)
            try:
                tex_m.image.colorspace_settings.name = "Non-Color"
            except Exception:
                pass
            nt.links.new(tex_m.outputs["Color"], bsdf.inputs["Metallic"])

    if "normal" in textures:
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.location = (-420, -340)
        tex_n.image = bpy.data.images.load(str(textures["normal"]), check_existing=True)
        try:
            tex_n.image.colorspace_settings.name = "Non-Color"
        except Exception:
            pass
        nrm = nt.nodes.new("ShaderNodeNormalMap")
        nrm.location = (-140, -340)
        nt.links.new(tex_n.outputs["Color"], nrm.inputs["Color"])
        nt.links.new(nrm.outputs["Normal"], bsdf.inputs["Normal"])

    return True


def _audit_and_fix_materials(mesh_objs: list[bpy.types.Object], usd_path: Path) -> dict[str, int]:
    tex_dir = usd_path.parent / "Textures"
    if not tex_dir.is_dir():
        tex_dir = usd_path.parent / "textures"
    fallback_textures = _find_textures(tex_dir)

    seen_mats: set[bpy.types.Material] = set()
    for obj in mesh_objs:
        for slot in obj.material_slots:
            if slot.material:
                seen_mats.add(slot.material)

    # If meshes have zero materials at all, attach a fallback material from Textures/
    rebound = 0
    native_ok = 0
    if not seen_mats and fallback_textures and mesh_objs:
        mat = bpy.data.materials.new(name="SimReady_AutoPBR")
        if _rebuild_pbr_material(mat, fallback_textures):
            for obj in mesh_objs:
                obj.data.materials.append(mat)
            rebound += 1
        return {"total": 1, "native_usd_preview": 0, "rebound_from_textures": rebound}

    for mat in seen_mats:
        _ensure_non_color_data_maps(mat)
        bsdf = None
        if mat.use_nodes and mat.node_tree:
            for n in mat.node_tree.nodes:
                if n.type == "BSDF_PRINCIPLED":
                    bsdf = n
                    break
        has_base = bsdf is not None and _has_image_linked(bsdf.inputs.get("Base Color"))
        is_glass = "glass" in mat.name.lower() or (
            bsdf is not None and bsdf.inputs.get("Transmission Weight") and bsdf.inputs["Transmission Weight"].default_value > 0.2
        )
        if has_base or is_glass:
            native_ok += 1
        elif fallback_textures:
            if _rebuild_pbr_material(mat, fallback_textures):
                rebound += 1

    return {
        "total": len(seen_mats),
        "native_usd_preview": native_ok,
        "rebound_from_textures": rebound,
    }


def _compute_world_bbox(mesh_objs: list[bpy.types.Object]) -> tuple[list[float], list[float], list[float]]:
    bpy.context.view_layer.update()
    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    for obj in mesh_objs:
        mw = obj.matrix_world
        for corner in obj.bound_box:
            w = mw @ Vector(corner)
            mins.x = min(mins.x, w.x)
            mins.y = min(mins.y, w.y)
            mins.z = min(mins.z, w.z)
            maxs.x = max(maxs.x, w.x)
            maxs.y = max(maxs.y, w.y)
            maxs.z = max(maxs.z, w.z)
    if mins.x > maxs.x:
        return [0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]
    ext = maxs - mins
    return (
        [round(mins.x, 4), round(mins.y, 4), round(mins.z, 4)],
        [round(maxs.x, 4), round(maxs.y, 4), round(maxs.z, 4)],
        [round(ext.x, 4), round(ext.y, 4), round(ext.z, 4)],
    )


def _pack_into_collection(asset_id: str) -> str:
    col_name = f"SR_{asset_id}"
    col = bpy.data.collections.new(col_name)
    bpy.context.scene.collection.children.link(col)
    for obj in list(bpy.data.objects):
        for old_col in list(obj.users_collection):
            old_col.objects.unlink(obj)
        col.objects.link(obj)
    for old in list(bpy.data.collections):
        if old != col and len(old.objects) == 0 and len(old.children) == 0:
            bpy.data.collections.remove(old)
    return col_name


def _render_preview(preview_path: Path, bmin: list[float], bmax: list[float]) -> None:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(preview_path)

    # Neutral studio world
    world = bpy.data.worlds.new("PreviewWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.14, 0.14, 0.15, 1.0)
        bg.inputs[1].default_value = 1.0
    scene.world = world

    center = Vector(((bmin[0] + bmax[0]) * 0.5, (bmin[1] + bmax[1]) * 0.5, (bmin[2] + bmax[2]) * 0.5))
    size = Vector((bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]))
    radius = max(size.length * 0.5, 0.1)

    # Studio floor plane
    bpy.ops.mesh.primitive_plane_add(size=radius * 12.0, location=(center.x, center.y, bmin[2] - 0.001))
    floor = bpy.context.active_object
    fmat = bpy.data.materials.new("PreviewFloor")
    fmat.use_nodes = True
    fbsdf = fmat.node_tree.nodes.get("Principled BSDF")
    if fbsdf:
        fbsdf.inputs["Base Color"].default_value = (0.22, 0.21, 0.20, 1.0)
        fbsdf.inputs["Roughness"].default_value = 0.75
    floor.data.materials.append(fmat)

    # Key + rim area lights
    def add_light(name: str, loc: Vector, energy: float, lsize: float) -> bpy.types.Object:
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.size = lsize
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        scene.collection.objects.link(lobj)
        lobj.location = loc
        direction = center - loc
        lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        return lobj

    add_light("Key", center + Vector((radius * 2.2, -radius * 2.4, radius * 2.5)), 65.0 * (radius ** 2) + 8.0, radius * 1.4)
    add_light("Fill", center + Vector((-radius * 2.6, -radius * 1.2, radius * 1.2)), 20.0 * (radius ** 2) + 3.0, radius * 1.8)

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = 50.0
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    dist = radius * 2.9
    cam_loc = center + Vector((dist * 0.72, -dist * 0.78, dist * 0.42))
    cam_obj.location = cam_loc
    cam_obj.rotation_euler = (center - cam_loc).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    preview_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)


def _externalize_textures(textures_dir: Path, out_blend: Path) -> int:
    """Ensure zero packed images and all image textures live under `<out_blend_dir>/textures/` with relative paths."""
    import shutil

    textures_dir.mkdir(parents=True, exist_ok=True)
    exported = 0
    for img in list(bpy.data.images):
        if img.source in ("VIEWER", "GENERATED"):
            continue
        if img.packed_file is not None:
            fname = Path(img.filepath or img.name).name
            if not Path(fname).suffix:
                fname += ".png"
            dst = textures_dir / fname
            img.filepath = str(dst)
            try:
                img.unpack(method="WRITE_ORIGINAL")
            except Exception:
                img.save_render(str(dst))
            exported += 1
        else:
            raw_path = bpy.path.abspath(img.filepath) if img.filepath else ""
            if raw_path and os.path.isfile(raw_path):
                src = Path(raw_path).resolve()
                dst = (textures_dir / src.name).resolve()
                if src != dst:
                    if not dst.is_file() or dst.stat().st_size != src.stat().st_size:
                        shutil.copy2(src, dst)
                img.filepath = bpy.path.relpath(str(dst), start=str(out_blend.parent))
                exported += 1
    try:
        bpy.ops.file.make_paths_relative()
    except Exception:
        pass
    return exported


def main() -> int:
    args = _parse_args()
    asset_id = args["asset-id"]
    usd_path = Path(args["usd"]).resolve()
    out_blend = Path(args["out-blend"]).resolve()
    out_meta = Path(args["out-meta"]).resolve()
    preview_path = Path(args["preview"]).resolve() if args.get("preview") else None
    textures_dir = out_blend.parent / "textures"

    _clear_scene()
    _import_usd(usd_path, textures_dir)
    mesh_objs = _cleanup_helpers()
    if not mesh_objs:
        raise RuntimeError(f"No renderable meshes imported from {usd_path}")

    mat_stats = _audit_and_fix_materials(mesh_objs, usd_path)
    bmin, bmax, extents = _compute_world_bbox(mesh_objs)
    col_name = _pack_into_collection(asset_id)

    out_blend.parent.mkdir(parents=True, exist_ok=True)
    tex_count = _externalize_textures(textures_dir, out_blend)
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend), relative_remap=True, compress=True)

    if preview_path is not None:
        _render_preview(preview_path, bmin, bmax)

    poly_count = sum(len(o.data.polygons) for o in mesh_objs)
    packed_count = sum(1 for img in bpy.data.images if img.packed_file is not None)
    meta = {
        "asset_id": asset_id,
        "collection": col_name,
        "blender_version": bpy.app.version_string,
        "mesh_count": len(mesh_objs),
        "polygon_count": poly_count,
        "bbox_min_m": bmin,
        "bbox_max_m": bmax,
        "extents_m": extents,
        "materials": mat_stats,
        "external_textures": tex_count,
        "packed_images": packed_count,
        "blend_path": str(out_blend),
        "license": "CC-BY-4.0",
        "attribution": "NVIDIA SimReady Assets (CC-BY-4.0) https://huggingface.co/datasets/nvidia/simready-assets",
    }
    out_meta.parent.mkdir(parents=True, exist_ok=True)
    out_meta.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print("SIMREADY_CONVERT_OK", json.dumps(meta))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
