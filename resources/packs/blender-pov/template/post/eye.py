"""THE EYE — deterministic single-frame physiological optical pipeline.
Converts one clean scene-linear Rec.709 Half-Float EXR + frame state into display-coded sRGB [0..1].
Pure function of its inputs: identical pixels in any rendering order on any machine.

Pipeline order:
  1. CIE general disability glare (2D FFT convolution scatter inside the eye)
  2. Exposure from temporal adaptation state (`ev`, `lag`)
  3. Subtle peripheral softening away from gaze center + tiny corner lateral chromatic aberration
  4. Halo-free guided-filter local adaptation (bright windows readable, shadows preserved)
  5. Soft eyelid shadow transmittance with out-of-focus lash modulation (`blink` 0..1)
  6. Naka-Rushton cone response tone curve + warm highlight roll-off + CG-green restraint
  7. Mild micro-sharpening + deterministic luminance-dependent fine grain
"""
from __future__ import annotations

import functools
import math
from typing import Any

import cv2
import numpy as np
import scipy.fft as sfft

LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)

DEFAULT_P: dict[str, Any] = dict(
    glare=0.45,
    glare_warm=(1.04, 1.00, 0.94),
    vignette=0.05,
    fringe=0.00018,
    blur0=18.0,
    blur1=48.0,
    blur_sigma=1.35,
    la_hi=0.60,
    la_lo=0.42,
    la_a=1.35,
    la_b=-1.65,
    n=1.18,
    mid=0.472,
    black=0.007,
    white=0.962,
    inset=0.06,
    leaf_shift=0.065,
    sat=1.18,
    warm=(1.010, 1.000, 0.986),
    hue_mix=0.55,
    sharp=0.16,
    noise=0.0030,
    chroma_noise=0.50,
    lid_red=(0.045, 0.010, 0.007),
)


def _ss(a: float, b: float, x: np.ndarray | float):
    t = np.clip((x - a) / max(1e-6, b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _lum(rgb: np.ndarray) -> np.ndarray:
    return cv2.transform(rgb, LUMA.reshape(1, 3))


def _gb(a: np.ndarray, sigma: float) -> np.ndarray:
    return cv2.GaussianBlur(a, (0, 0), sigma, borderType=cv2.BORDER_REPLICATE) if sigma > 0.05 else a


def _focal(w: int, hfov: float) -> float:
    return w * 0.5 / math.tan(math.radians(hfov * 0.5))


@functools.lru_cache(8)
def _view_grid(w: int, h: int, hfov: float):
    f = _focal(w, hfov)
    x, y = np.meshgrid(
        (np.arange(w, dtype=np.float32) + 0.5 - w * 0.5) / f,
        -(np.arange(h, dtype=np.float32) + 0.5 - h * 0.5) / f,
    )
    inv = 1.0 / np.sqrt(x * x + y * y + 1.0)
    return x * inv, y * inv, inv


def _cie_glare(theta_deg: np.ndarray) -> np.ndarray:
    return 10.0 / (theta_deg ** 3) + 5.0 / (theta_deg ** 2) + 0.05 / theta_deg


@functools.lru_cache(4)
def _glare_kernel_fft(w: int, h: int, hfov: float, pw: int, ph: int):
    f = _focal(w, hfov)
    y, x = np.meshgrid(np.fft.fftfreq(ph, 1.0 / ph), np.fft.fftfreq(pw, 1.0 / pw), indexing="ij")
    r = np.degrees(np.arctan(np.hypot(x, y) / f))
    px = math.degrees(1.0 / f)
    k = _cie_glare(np.maximum(r, px * 0.8)) / (f * f) * (0.15 + 0.85 * _ss(0.5, 3.2, r))
    k[0, 0] = 0.0
    k *= 1.0 - _ss(38.0, 60.0, r)
    return sfft.rfft2(k.astype(np.float32), workers=4), float(k.sum())


def apply_glare(img: np.ndarray, hfov: float, strength: float, warm: tuple[float, float, float]) -> np.ndarray:
    if strength <= 1e-4:
        return img
    h, w = img.shape[:2]
    q = max(1, round(w / 480))
    small = cv2.resize(img, (max(8, w // q), max(8, h // q)), interpolation=cv2.INTER_AREA)
    lh, lw = small.shape[:2]
    m = max(8, lw // 4)
    padded = cv2.copyMakeBorder(small, m, m, m, m, cv2.BORDER_REFLECT)
    ph = sfft.next_fast_len(padded.shape[0] + m, True)
    pw = sfft.next_fast_len(padded.shape[1] + m, True)
    kf, tot = _glare_kernel_fft(lw, lh, hfov, pw, ph)
    veil = np.empty((lh, lw, 3), dtype=np.float32)
    for c in range(3):
        conv = sfft.irfft2(sfft.rfft2(padded[:, :, c], (ph, pw), workers=4) * kf, (ph, pw), workers=4)
        veil[:, :, c] = conv[m : m + lh, m : m + lw]
    veil_full = cv2.resize(veil * strength * np.float32(warm), (w, h), interpolation=cv2.INTER_CUBIC)
    keep = max(0.5, 1.0 - min(0.35, tot * strength))
    return np.maximum(img * keep + veil_full, 0.0)


def _guided_base(log_l: np.ndarray, r_frac: float = 0.075, eps: float = 0.55) -> np.ndarray:
    h0, w0 = log_l.shape
    q = max(1, round(w0 / 480))
    s = cv2.resize(log_l, (max(8, w0 // q), max(8, h0 // q)), interpolation=cv2.INTER_AREA)
    k = max(3, int(r_frac * s.shape[1]) | 1)
    box = lambda a: cv2.blur(cv2.blur(a, (k, k), borderType=cv2.BORDER_REFLECT), (k, k), borderType=cv2.BORDER_REFLECT)
    mean_i = box(s)
    var_i = np.maximum(box(s * s) - mean_i * mean_i, 0.0)
    a = var_i / (var_i + eps)
    b = mean_i - a * mean_i
    a, b = box(a), box(b)
    return cv2.resize(a, (w0, h0), interpolation=cv2.INTER_LINEAR) * log_l + cv2.resize(b, (w0, h0), interpolation=cv2.INTER_LINEAR)


def _soft_knee(x: np.ndarray, knee: float, slope: float, width: float = 0.8) -> np.ndarray:
    return x - (1.0 - slope) * width * np.logaddexp(0.0, (x - knee) / width)


def local_adaptation(v: np.ndarray, over_stops: float, p: dict[str, Any]) -> np.ndarray:
    l = np.clip(np.log2(np.maximum(_lum(v), 1e-5) / 0.18), -10.0, 7.0).astype(np.float32)
    base = _guided_base(l)
    # While momentarily blinded (over_stops > 0), retinal local compression weakens
    r = 1.0 - 0.62 * float(np.clip(over_stops / 2.2, 0.0, 1.0))
    hi = 1.0 - (1.0 - p["la_hi"]) * r
    lo = p["la_lo"]
    c = _soft_knee(base, p["la_a"], hi)
    c = -_soft_knee(-c, -p["la_b"], lo)
    gain = np.exp2(c - base).astype(np.float32)[:, :, None]
    return v * gain


def peripheral_optics(v: np.ndarray, hfov: float, p: dict[str, Any]) -> np.ndarray:
    h, w = v.shape[:2]
    X, Y, Z = _view_grid(w, h, hfov)
    ecc = np.degrees(np.arccos(np.clip(Z, -1.0, 1.0)))

    # Subtle far-corner lateral color (red slightly wider, blue slightly narrower)
    if p["fringe"] > 0:
        f = p["fringe"]
        ym, xm = np.mgrid[0:h, 0:w].astype(np.float32)
        dx, dy = xm - w * 0.5, ym - h * 0.5
        r2 = (dx * dx + dy * dy) / max(1.0, (w * 0.5) ** 2)
        scale_r = 1.0 - f * r2 * 6.0
        scale_b = 1.0 + f * r2 * 6.0
        out = v.copy()
        out[:, :, 0] = cv2.remap(v[:, :, 0], dx * scale_r + w * 0.5, dy * scale_r + h * 0.5, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        out[:, :, 2] = cv2.remap(v[:, :, 2], dx * scale_b + w * 0.5, dy * scale_b + h * 0.5, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        v = out

    # Gentle peripheral acuity drop outside gaze cone
    blur_w = _ss(p["blur0"], p["blur1"], ecc)[:, :, None].astype(np.float32)
    sigma = p["blur_sigma"] * (w / 1920.0)
    if sigma > 0.1:
        v = v * (1.0 - blur_w) + _gb(v, sigma) * blur_w

    # Very light natural corner vignetting
    if p["vignette"] > 0:
        vig = np.exp2(-p["vignette"] * _ss(22.0, 52.0, ecc)).astype(np.float32)[:, :, None]
        v = v * vig
    return v


def eyelid_mask(w: int, h: int, hfov: float, blink: float) -> np.ndarray:
    """Soft transmittance 0..1 of upper & lower eyelids with faint out-of-focus lash ripples."""
    if blink <= 1e-4:
        return np.ones((h, w), dtype=np.float32)
    X, Y, Z = _view_grid(w, h, hfov)
    el = np.degrees(np.arcsin(np.clip(Y, -1.0, 1.0)))
    az = np.degrees(np.arctan2(X, Z))
    up = 43.0 - 60.0 * blink - 0.0085 * ((az - 4.0) ** 2) * (0.55 + 0.45 * blink)
    lo = -44.0 + 27.0 * blink + 0.0060 * ((az + 3.0) ** 2)
    fan = az * (1.0 + 0.012 * (el - up))
    lash = np.zeros_like(az)
    for freq, ph, amp in ((0.31, 0.3, 1.0), (0.47, 1.9, 0.8), (0.71, 4.1, 0.55), (0.17, 2.2, 1.0)):
        lash += amp * np.sin(2.0 * math.pi * freq * 0.55 * fan + ph + 1.3 * np.sin(0.11 * az + ph))
    edge = (up - el) + lash * 0.62 * float(_ss(0.25, 0.60, blink))
    t_up = 1.0 / (1.0 + np.exp(-np.clip(edge / 3.4, -40.0, 40.0)))
    t_lo = 1.0 / (1.0 + np.exp(-np.clip((el - lo) / 3.6, -40.0, 40.0)))
    return (t_up * t_lo * (1.0 - float(_ss(0.82, 1.0, blink)))).astype(np.float32)


def cone_tone(v: np.ndarray, p: dict[str, Any], desat: float = 0.0) -> np.ndarray:
    """Naka-Rushton cone response with highlight roll-off and emerald-green restraint."""
    d = p["inset"]
    m_mat = (1.0 - d) * np.eye(3, dtype=np.float32) + d * np.float32([[0.34, 0.52, 0.14]] * 3)
    a = cv2.transform(v * np.float32(p["warm"]), m_mat)
    n = p["n"]
    s = 0.18 * ((1.0 - p["mid"]) / p["mid"]) ** (1.0 / n)

    resp = lambda x: 1.0 / (1.0 + np.power(s / np.maximum(x, 1e-6), n))
    y = resp(a)
    l_in = _lum(a)
    yl = resp(l_in)
    chroma_ratio = np.maximum(a / np.maximum(l_in, 1e-6)[:, :, None], 0.0)
    hue_true = yl[:, :, None] * np.power(chroma_ratio, 0.47)
    w_hue = p["hue_mix"] * (1.0 - _ss(0.70, 0.95, yl))[:, :, None]
    y = y * (1.0 - w_hue) + hue_true * w_hue

    y = (y - p["black"]) / max(1e-4, p["white"] - p["black"])
    g = _lum(y.astype(np.float32))[:, :, None]
    sat_scale = p["sat"] * (1.0 - 0.55 * desat) * (1.0 - 0.30 * _ss(0.80, 1.0, g))
    c = (y - g) * sat_scale

    # Pull extreme neon chroma inward
    peak_c = np.max(np.abs(c), axis=2, keepdims=True)
    c *= 1.0 / (1.0 + np.maximum(peak_c - 0.22, 0.0) * 1.5)

    # Shift overly emerald CG greens subtly toward natural sunlit foliage yellow-green
    gr = np.maximum(c[:, :, 1:2] - np.maximum(c[:, :, 0:1], c[:, :, 2:3]), 0.0)
    c[:, :, 0:1] += gr * p["leaf_shift"]
    c[:, :, 1:2] -= gr * p["leaf_shift"] * 0.30
    return np.clip(g + c, 0.0, 1.0).astype(np.float32)


def sensor_grain(w: int, h: int, frame: int, y: np.ndarray, ev_gain: float, p: dict[str, Any]) -> np.ndarray:
    """Deterministic per-frame luminance-dependent fine grain (stronger in dim scenes)."""
    rng = np.random.Generator(np.random.SFC64([20261224, int(frame)]))
    k = w / 1920.0
    luma_n = rng.standard_normal((h, w), dtype=np.float32)
    luma_n = 0.80 * luma_n + 0.75 * _gb(luma_n, 0.75 * max(k, 0.6))
    chroma_n = rng.standard_normal((max(2, h // 2), max(2, w // 2), 3), dtype=np.float32)
    chroma_n = cv2.resize(_gb(chroma_n, 0.9), (w, h), interpolation=cv2.INTER_LINEAR) * 2.0
    chroma_n -= _lum(chroma_n)[:, :, None]
    yy = np.clip(_lum(y), 0.0, 1.0)
    amp = (
        p["noise"]
        * (0.30 + 1.15 * np.exp(-(((yy - 0.24) / 0.26) ** 2)))
        * (1.0 - 0.75 * _ss(0.75, 1.0, yy))
        * float(np.clip(2.0 ** (0.32 * ev_gain), 0.7, 2.5))
    )
    return amp[:, :, None] * (luma_n[:, :, None] + p["chroma_noise"] * chroma_n)


def develop(
    linear_rgb: np.ndarray,
    frame: int = 1,
    ev: float = 0.0,
    lag: float = 0.0,
    hfov: float = 78.0,
    blink: float = 0.0,
    params: dict[str, Any] | None = None,
) -> np.ndarray:
    """Full single-frame linear EXR -> display-coded [0..1] sRGB pipeline."""
    p = {**DEFAULT_P, **(params or {})}
    h, w = linear_rgb.shape[:2]

    # 1. Intra-ocular glare scatter (on scene-linear radiance)
    v = apply_glare(linear_rgb, hfov=hfov, strength=p["glare"], warm=p["glare_warm"])

    # 2. Temporal exposure gain
    v = v * float(2.0 ** ev)

    # 3. Peripheral optics & tiny lateral color
    v = peripheral_optics(v, hfov=hfov, p=p)

    # 4. Halo-free local adaptation
    v = local_adaptation(v, over_stops=max(0.0, lag), p=p)

    # 5. Eyelid transmittance (subtle warm reddish lid shadow when closing)
    if blink > 1e-4:
        mask = eyelid_mask(w, h, hfov, blink)[:, :, None]
        lid_col = np.float32(p["lid_red"])[None, None, :] * float(np.clip(0.3 + 0.7 * np.mean(v), 0.1, 2.5))
        v = v * mask + lid_col * (1.0 - mask)

    # 6. Cone response tone curve
    desat = float(np.clip(max(0.0, lag) / 3.0, 0.0, 0.5))
    y = cone_tone(v, p=p, desat=desat)

    # 7. Mild natural micro-sharpening + fine grain
    if p["sharp"] > 0:
        blur_s = _gb(y, max(0.5, 0.9 * (w / 1920.0)))
        y = np.clip(y + (y - blur_s) * p["sharp"], 0.0, 1.0)
    if p["noise"] > 0:
        y = np.clip(y + sensor_grain(w, h, frame, y, ev_gain=ev, p=p), 0.0, 1.0)

    return y.astype(np.float32)
