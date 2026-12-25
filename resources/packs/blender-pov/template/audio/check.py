"""Blind audio QA inspector for multimodal agents (who cannot listen).
Computes loudness (LUFS), 4x oversampled True Peak (dBTP), DC offset, clipping, stereo correlation,
and renders a high-contrast labeled STFT spectrogram PNG overlaid with core/events.json beats.

Usage:
  .\\venv\\Scripts\\python.exe audio\\check.py audio\\mix.wav [--spec audio\\mix_spec.png] [--target-lufs -16]
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
import pyloudnorm as pyln
import soundfile as sf
from PIL import Image, ImageDraw
from scipy import signal as sig

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))
import env as E  # noqa: E402


def _magma_lut() -> np.ndarray:
    """Compact 256-entry perceptually uniform magma-like colormap (RGB uint8)."""
    pts = np.array(
        [
            [0.00, 2, 2, 10],
            [0.20, 42, 14, 92],
            [0.45, 134, 34, 128],
            [0.70, 224, 86, 90],
            [0.88, 252, 174, 98],
            [1.00, 252, 252, 198],
        ],
        dtype=np.float64,
    )
    t = np.linspace(0.0, 1.0, 256)
    r = np.interp(t, pts[:, 0], pts[:, 1])
    g = np.interp(t, pts[:, 0], pts[:, 2])
    b = np.interp(t, pts[:, 0], pts[:, 3])
    return np.stack([r, g, b], axis=1).clip(0, 255).astype(np.uint8)


def render_spectrogram(mono: np.ndarray, sr: int, out_png: Path, beats_s: dict[str, float] | None = None) -> None:
    nperseg = 2048
    noverlap = 1536
    freqs, times, zxx = sig.stft(mono, fs=sr, nperseg=nperseg, noverlap=noverlap, window="hann")
    mag_db = 20.0 * np.log10(np.abs(zxx) + 1e-7)

    # Map frequency axis onto logarithmic scale (40 Hz .. 20 kHz) for human-relevant inspection
    h_plot, w_plot = 360, 1200
    f_log = np.geomspace(40.0, min(20000.0, sr * 0.49), h_plot)
    t_grid = np.linspace(0.0, max(1e-3, times[-1]), w_plot)

    # Interpolate in frequency then time
    f_idx = np.interp(f_log, freqs, np.arange(len(freqs)))
    f0 = np.clip(np.floor(f_idx).astype(int), 0, len(freqs) - 2)
    ff = (f_idx - f0)[:, None]
    spec_f = mag_db[f0] * (1.0 - ff) + mag_db[f0 + 1] * ff

    t_idx = np.interp(t_grid, times, np.arange(len(times)))
    t0 = np.clip(np.floor(t_idx).astype(int), 0, len(times) - 2)
    tf = (t_idx - t0)[None, :]
    spec_ft = spec_f[:, t0] * (1.0 - tf) + spec_f[:, t0 + 1] * tf

    # Flip vertically so low frequencies sit at bottom, high frequencies at top
    spec_ft = spec_ft[::-1, :]
    norm = np.clip((spec_ft - (-95.0)) / (0.0 - (-95.0)), 0.0, 1.0)
    lut = _magma_lut()
    rgb = lut[(norm * 255).astype(np.uint8)]

    pad_l, pad_t, pad_b, pad_r = 62, 34, 34, 16
    canvas = Image.new("RGB", (w_plot + pad_l + pad_r, h_plot + pad_t + pad_b), (16, 16, 20))
    canvas.paste(Image.fromarray(rgb, mode="RGB"), (pad_l, pad_t))
    draw = ImageDraw.Draw(canvas)

    dur = len(mono) / sr
    draw.text((pad_l, 8), f"STFT Log-Frequency Spectrogram | {dur:.2f}s @ {sr} Hz | range -95..0 dB", fill=(235, 235, 240))

    # Frequency ticks
    for fq in (50, 100, 250, 500, 1000, 2000, 4000, 8000, 16000):
        if fq > f_log[-1]:
            continue
        u = (math.log(fq) - math.log(f_log[0])) / (math.log(f_log[-1]) - math.log(f_log[0]))
        y = pad_t + int(round((1.0 - u) * (h_plot - 1)))
        draw.line([(pad_l - 4, y), (pad_l + w_plot, y)], fill=(70, 70, 85), width=1)
        label = f"{fq // 1000}k" if fq >= 1000 else f"{fq}"
        draw.text((8, y - 6), f"{label}Hz", fill=(195, 195, 205))

    # Time ticks
    step_s = 1.0 if dur <= 20.0 else 5.0
    t_cur = 0.0
    while t_cur <= dur + 1e-6:
        x = pad_l + int(round((t_cur / max(1e-6, dur)) * (w_plot - 1)))
        draw.line([(x, pad_t), (x, pad_t + h_plot + 4)], fill=(65, 65, 80), width=1)
        draw.text((max(pad_l, x - 10), pad_t + h_plot + 8), f"{t_cur:.0f}s", fill=(195, 195, 205))
        t_cur += step_s

    # Overlay events.json beats
    if beats_s:
        for name, ts in beats_s.items():
            if 0.0 <= ts <= dur:
                x = pad_l + int(round((ts / max(1e-6, dur)) * (w_plot - 1)))
                draw.line([(x, pad_t), (x, pad_t + h_plot)], fill=(120, 235, 190), width=1)
                draw.text((x + 3, pad_t + 4), name[:14], fill=(160, 255, 215))

    out_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_png)


def main() -> int:
    E.init_utf8()
    av = sys.argv[1:]
    if not av:
        print("Usage: audio/check.py <mix.wav> [--spec out.png] [--target-lufs -16]", file=sys.stderr)
        return 2

    wav_path = Path(av[0])
    if not wav_path.is_absolute():
        wav_path = ROOT / wav_path
    opt = lambda n, d=None: av[av.index("--" + n) + 1] if "--" + n in av else d
    spec_arg = opt("spec")
    spec_path = Path(spec_arg) if spec_arg else wav_path.with_suffix(".spec.png")
    if not spec_path.is_absolute():
        spec_path = ROOT / spec_path
    target_lufs = float(opt("target-lufs", "-16.0"))

    x, sr = sf.read(str(wav_path), dtype="float64", always_2d=True)
    dur = len(x) / sr
    ch = x.shape[1]
    mono = x.mean(axis=1)

    meter = pyln.Meter(sr)
    lufs = float(meter.integrated_loudness(x))
    over = sig.resample_poly(x, 4, 1, axis=0)
    tp_db = float(20.0 * math.log10(max(1e-9, float(np.max(np.abs(over))))))
    dc = float(np.max(np.abs(np.mean(x, axis=0))))
    clips = int(np.sum(np.abs(x) >= 0.9999))
    corr = float(np.corrcoef(x[:, 0], x[:, 1])[0, 1]) if ch >= 2 and np.std(x[:, 0]) > 1e-9 and np.std(x[:, 1]) > 1e-9 else 1.0

    # High-frequency bandwidth sanity check (detect low-bitrate MP3 cutoff below 12 kHz)
    f_psd, psd = sig.welch(mono, fs=sr, nperseg=4096)
    mid_e = float(np.mean(psd[(f_psd >= 1000) & (f_psd <= 4000)]) + 1e-18)
    hi_e = float(np.mean(psd[(f_psd >= 12000) & (f_psd <= 18000)]) + 1e-18)
    hf_ratio_db = 10.0 * math.log10(hi_e / mid_e)

    ev_path = ROOT / "core" / "events.json"
    beats = json.loads(ev_path.read_text(encoding="utf-8")).get("beats_s") if ev_path.is_file() else None
    render_spectrogram(mono, sr, spec_path, beats_s=beats)

    fails, warns = [], []
    if sr != 48000:
        warns.append(f"sample rate is {sr} Hz (target 48000 Hz)")
    if tp_db > -1.0:
        fails.append(f"True Peak {tp_db:.2f} dBTP exceeds -1.0 dBTP ceiling")
    elif tp_db > -1.5:
        warns.append(f"True Peak {tp_db:.2f} dBTP slightly above -1.5 dBTP target")
    if clips > 0:
        fails.append(f"{clips} digital clipped samples detected")
    if dc > 0.01:
        warns.append(f"DC offset {dc:.4f}")
    if not math.isfinite(lufs) or lufs < -55.0:
        fails.append(f"audio appears silent (LUFS={lufs})")
    elif abs(lufs - target_lufs) > 2.5:
        warns.append(f"Integrated loudness {lufs:.2f} LUFS differs from target {target_lufs:.1f} LUFS")
    if corr < -0.2:
        warns.append(f"stereo phase correlation negative ({corr:.2f})")

    verdict = "FAIL" if fails else ("WARN" if warns else "OK")
    print(f"AUDIO CHECK {wav_path.name} -> {verdict}")
    print(
        f"  info duration={dur:.3f}s | {sr}Hz {ch}ch | integrated={lufs:.2f} LUFS | "
        f"true_peak={tp_db:.2f} dBTP | corr={corr:.2f} | HF(12-18k/1-4k)={hf_ratio_db:.1f} dB"
    )
    print(f"  info spectrogram -> {spec_path}")
    for w in warns:
        print(f"  WARN {w}")
    for f in fails:
        print(f"  FAIL {f}")
    return 1 if fails else 0


if __name__ == "__main__":
    raise SystemExit(main())
