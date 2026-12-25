"""Scene-linear Half-Float OpenEXR I/O helper.
Uses the official OpenEXR 3.x Python API (full DWAA/ZIP/PIZ + float16/float32 + Unicode path support)
for EXR read/write, and OpenCV for display-coded PNG/JPG encoding.
"""
from __future__ import annotations

import os
from pathlib import Path

import cv2
import numpy as np
import OpenEXR


def read_exr(path: str | Path) -> np.ndarray:
    """Read a scene-linear EXR file into a contiguous (H, W, 3) float32 RGB array."""
    p = str(path)
    with OpenEXR.File(p) as f:
        ch = f.channels()
        if "RGB" in ch:
            rgb = ch["RGB"].pixels
        elif "RGBA" in ch:
            rgb = ch["RGBA"].pixels[..., :3]
        elif all(k in ch for k in ("R", "G", "B")):
            rgb = np.stack([ch["R"].pixels, ch["G"].pixels, ch["B"].pixels], axis=-1)
        else:
            # Multilayer EXR: pick first Combined / RGB channel group
            comb = next((k for k in ch if k.endswith(("Combined", "Combined.RGB", "RGB"))), None)
            if comb is not None:
                px = ch[comb].pixels
                rgb = px[..., :3] if px.ndim == 3 else np.repeat(px[..., None], 3, axis=-1)
            else:
                r_k = next((k for k in ch if k.endswith(".R")), None)
                g_k = next((k for k in ch if k.endswith(".G")), None)
                b_k = next((k for k in ch if k.endswith(".B")), None)
                if r_k and g_k and b_k:
                    rgb = np.stack([ch[r_k].pixels, ch[g_k].pixels, ch[b_k].pixels], axis=-1)
                else:
                    raise KeyError(f"Unsupported EXR channel layout in {p}: {list(ch.keys())}")
    rgb = np.nan_to_num(np.asarray(rgb, dtype=np.float32), nan=0.0, posinf=65000.0, neginf=0.0)
    return np.ascontiguousarray(np.maximum(rgb, 0.0))


def write_exr(path: str | Path, rgb: np.ndarray, half_float: bool = True) -> None:
    """Write a (H, W, 3) RGB array as an OpenEXR file (Unicode-path safe, atomic rename)."""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    arr = np.ascontiguousarray(rgb.astype(np.float16 if half_float else np.float32))
    header = {"compression": OpenEXR.ZIP_COMPRESSION, "type": OpenEXR.scanlineimage}
    tmp = p.with_suffix(p.suffix + f".{os.getpid()}.tmp")
    with OpenEXR.File(header, {"RGB": arr}) as out:
        out.write(str(tmp))
    os.replace(tmp, p)


def write_display_image(path: str | Path, rgb01: np.ndarray, quality: int = 94) -> None:
    """Write display-coded [0..1] RGB image to JPG or PNG (Unicode-path safe)."""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    u8 = np.clip(np.round(rgb01 * 255.0), 0, 255).astype(np.uint8)
    bgr = u8[:, :, ::-1]
    ext = p.suffix.lower() or ".png"
    params = [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)] if ext in (".jpg", ".jpeg") else []
    ok, buf = cv2.imencode(ext, bgr, params)
    if not ok:
        raise RuntimeError(f"OpenCV failed to encode image: {p}")
    tmp = p.with_suffix(p.suffix + f".{os.getpid()}.tmp")
    tmp.write_bytes(buf.tobytes())
    os.replace(tmp, p)
