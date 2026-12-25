"""Unified Cycles render settings (stills and final share identical light transport).
Compatible with Blender 4.x LTS and 5.x; reads hardware/film defaults from config.json.
"""
from __future__ import annotations

import json
from pathlib import Path

import bpy

_ROOT = Path(__file__).resolve().parent.parent
_CFG = json.loads((_ROOT / "config.json").read_text(encoding="utf-8")) if (_ROOT / "config.json").is_file() else {}
_DEFAULT_SPP = _CFG.get("film", {}).get("default_spp", {})

LOOK = dict(
    use_light_tree=True,
    caustics_reflective=False,
    caustics_refractive=False,
    blur_glossy=1.0,
    max_bounces=10,
    diffuse_bounces=5,
    glossy_bounces=4,
    transmission_bounces=8,
    transparent_max_bounces=32,
    volume_bounces=0,
    sample_clamp_direct=0.0,
    sample_clamp_indirect=10.0,
    light_sampling_threshold=0.01,
    use_adaptive_sampling=True,
    use_denoising=True,
    denoiser="OPENIMAGEDENOISE",
    denoising_use_gpu=True,
    denoising_input_passes="RGB_ALBEDO_NORMAL",
    denoising_prefilter="ACCURATE",
    denoising_quality="HIGH",
    pixel_filter_type="BLACKMAN_HARRIS",
    filter_width=1.5,
    use_auto_tile=False,
)

QUALITY = dict(
    draft=(int(_DEFAULT_SPP.get("draft", 32)), 0.05, 16),
    still=(int(_DEFAULT_SPP.get("still", 64)), 0.02, 32),
    final=(int(_DEFAULT_SPP.get("final", 48)), 0.02, 32),
)


def gpu(sc) -> None:
    """Configure Cycles GPU (prefers OPTIX -> CUDA -> CPU fallback)."""
    preferred = str(_CFG.get("hardware", {}).get("cycles_device", "OPTIX")).upper()
    prefs = bpy.context.preferences.addons["cycles"].preferences
    order = [preferred] + [d for d in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL") if d != preferred]

    enabled = []
    chosen = "CPU"
    for backend in order:
        if backend == "CPU":
            continue
        try:
            prefs.compute_device_type = backend
            prefs.refresh_devices()
            devs = [d for d in prefs.devices if d.type == backend]
            if devs:
                for d in prefs.devices:
                    d.use = d.type == backend
                enabled = [d.name for d in devs]
                chosen = backend
                break
        except Exception:
            continue

    sc.render.engine = "CYCLES"
    if enabled:
        sc.cycles.device = "GPU"
        print(f"RENDER DEVICE: GPU ({chosen}) {enabled}", flush=True)
    else:
        sc.cycles.device = "CPU"
        print("RENDER DEVICE: CPU fallback (no supported GPU compute device enabled)", flush=True)


def apply(sc, quality: str = "draft", spp: int | None = None, blur: bool = True) -> None:
    sc.render.engine = "CYCLES"
    c = sc.cycles
    for k, v in LOOK.items():
        if hasattr(c, k):
            try:
                setattr(c, k, v)
            except Exception:
                pass

    n, th, mn = QUALITY.get(quality, QUALITY["draft"])
    c.samples = int(spp or n)
    c.adaptive_threshold = th
    c.adaptive_min_samples = min(mn, c.samples)
    c.seed = 0
    c.use_animated_seed = True

    r = sc.render
    r.use_motion_blur = blur
    r.motion_blur_shutter = 0.5
    if hasattr(r, "motion_blur_position"):
        r.motion_blur_position = "CENTER"
    r.use_persistent_data = True
    r.use_compositing = False
    r.use_sequencer = False
    if hasattr(r, "hair_type"):
        r.hair_type = "STRAND"
    if hasattr(sc, "cycles_curves"):
        sc.cycles_curves.shape = "RIBBONS"
        sc.cycles_curves.subdivisions = 2
    if hasattr(r, "use_texture_cache"):
        r.use_texture_cache = False


def exr(sc, layers: bool = False) -> None:
    """Scene-linear Rec.709 Half-Float EXR handoff format for post/ eye pipeline."""
    i = sc.render.image_settings
    vl = sc.view_layers[0]
    if hasattr(vl, "cycles") and hasattr(vl.cycles, "denoising_store_passes"):
        vl.cycles.denoising_store_passes = layers
    if layers:
        if hasattr(i, "media_type"):
            i.media_type = "MULTI_LAYER_IMAGE"
        i.file_format = "OPEN_EXR_MULTILAYER"
    else:
        if hasattr(i, "media_type"):
            i.media_type = "IMAGE"
        i.file_format = "OPEN_EXR"
        i.color_mode = "RGB"
    i.color_depth = "16"
    i.exr_codec = "DWAA"
    i.quality = 95
    sc.render.film_transparent = False
    sc.render.dither_intensity = 0.0
