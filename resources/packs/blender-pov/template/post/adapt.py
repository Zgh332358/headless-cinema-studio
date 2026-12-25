"""Temporal human-eye adaptation model: scene luminance -> core/eye.json (`ev`, `pupil_mm`, `lag`).
Models fast partial pupil constriction (~0.4s) plus slower retinal adaptation (~2.5s light / ~5s dark)
so walking from a dim room into bright sunlight briefly blows out and naturally settles without pumping.

Usage:
  # From core/luminance.json (or auto-sampled from an EXR folder):
  .\\venv\\Scripts\\python.exe post\\adapt.py [--from-exr render\\test_frames]
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "tools"))
import env as E  # noqa: E402
import exrio  # noqa: E402

LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)


def measure_exr_luminance(rgb: np.ndarray) -> dict[str, float]:
    """Compute center-weighted geometric mean luminance & high-percentile glare proxy."""
    y = np.maximum(rgb @ LUMA, 1e-5)
    h, w = y.shape
    yy, xx = np.mgrid[0:h, 0:w]
    cx, cy = (xx - w * 0.5) / max(1.0, w * 0.5), (yy - h * 0.5) / max(1.0, h * 0.5)
    wt = np.exp(-0.5 * (cx * cx + cy * cy) / (0.65 * 0.65)).astype(np.float32)
    wt /= wt.sum()
    log_mean = float(np.sum(wt * np.log2(y)))
    p95 = float(np.percentile(y, 95))
    return {
        "key_lum": round(float(2.0 ** log_mean), 5),
        "p95_lum": round(p95, 5),
    }


def sample_exr_dir(exr_dir: Path, total_frames: int) -> dict:
    """Measure all fNNNN.exr files in exr_dir and interpolate across 1..total_frames."""
    pat = re.compile(r"f(\d+)\.exr$", re.IGNORECASE)
    samples: list[tuple[int, float, float]] = []
    for p in sorted(exr_dir.iterdir()):
        m = pat.match(p.name)
        if not m:
            continue
        fr = int(m.group(1))
        if 1 <= fr <= total_frames:
            rgb = exrio.read_exr(p)
            meas = measure_exr_luminance(rgb)
            samples.append((fr, meas["key_lum"], meas["p95_lum"]))
    if not samples:
        raise FileNotFoundError(f"No fNNNN.exr frames found in {exr_dir}")
    samples.sort()
    fs = np.array([s[0] for s in samples], dtype=float)
    keys = np.array([s[1] for s in samples], dtype=float)
    p95s = np.array([s[2] for s in samples], dtype=float)
    all_f = np.arange(1, total_frames + 1, dtype=float)
    key_interp = np.exp2(np.interp(all_f, fs, np.log2(np.maximum(keys, 1e-5))))
    p95_interp = np.exp2(np.interp(all_f, fs, np.log2(np.maximum(p95s, 1e-5))))
    return {
        "frames": total_frames,
        "source": str(exr_dir.relative_to(ROOT)) if exr_dir.resolve().is_relative_to(ROOT.resolve()) else str(exr_dir),
        "sampled_frames": [s[0] for s in samples],
        "key_lum": [round(float(v), 5) for v in key_interp],
        "p95_lum": [round(float(v), 5) for v in p95_interp],
    }


def solve_adaptation(
    key_lum: np.ndarray,
    fps: float,
    target_mid: float = 0.22,
    tau_pupil: float = 0.40,
    tau_light: float = 1.4,
    tau_dark: float = 3.5,
    pupil_weight: float = 0.40,
) -> dict[str, np.ndarray]:
    """Two-stage physiological adaptation: fast pupil + asymmetric slow retinal adaptation.
    Returns per-frame `ev` (stops), `lag` (stops of momentary over/under exposure), and `pupil_mm`.
    """
    n = len(key_lum)
    dt = 1.0 / max(1.0, fps)
    # Target steady-state exposure in stops so key_lum * 2^ev == target_mid
    target_ev = np.log2(target_mid / np.maximum(key_lum, 1e-5))
    target_ev = np.clip(target_ev, -6.5, 4.5)

    fast = np.empty(n, dtype=np.float64)
    slow = np.empty(n, dtype=np.float64)
    fast[0] = target_ev[0]
    slow[0] = target_ev[0]

    a_fast = 1.0 - math.exp(-dt / max(1e-3, tau_pupil))
    for i in range(1, n):
        fast[i] = fast[i - 1] + a_fast * (target_ev[i] - fast[i - 1])
        # Entering bright light (target_ev < slow) adapts faster than dark adaptation
        tau_s = tau_light if target_ev[i] < slow[i - 1] else tau_dark
        a_slow = 1.0 - math.exp(-dt / max(1e-3, tau_s))
        slow[i] = slow[i - 1] + a_slow * (target_ev[i] - slow[i - 1])

    ev = pupil_weight * fast + (1.0 - pupil_weight) * slow
    # Positive lag = momentary overexposure (blinded stepping into sun); negative = dark lag
    lag = ev - target_ev

    # Pupil diameter ~2.4 mm in bright sun, ~5.8 mm in dim room
    log_l = np.log10(np.maximum(key_lum, 1e-4))
    pupil_mm = np.clip(4.0 - 1.15 * np.tanh((log_l + 0.2) * 0.85) * 1.4, 2.4, 5.8)

    return dict(ev=ev, lag=lag, pupil_mm=pupil_mm, target_ev=target_ev)


def main() -> int:
    E.init_utf8()
    av = sys.argv[1:]
    cam_path = ROOT / "core" / "camera.json"
    if not cam_path.is_file():
        raise SystemExit("ERROR: core/camera.json missing. Run core/camera_v0.py first.")
    cam = json.loads(cam_path.read_text(encoding="utf-8"))
    fps = float(cam["fps"])
    n_frames = int(cam["frames"])

    lum_path = ROOT / "core" / "luminance.json"
    if "--from-exr" in av:
        exr_dir = Path(av[av.index("--from-exr") + 1])
        if not exr_dir.is_absolute():
            exr_dir = ROOT / exr_dir
        lum_data = sample_exr_dir(exr_dir, n_frames)
        tmp = lum_path.with_suffix(".tmp.json")
        tmp.write_text(json.dumps(lum_data, indent=1), encoding="utf-8")
        os.replace(tmp, lum_path)
        print(f"wrote {lum_path} from {len(lum_data['sampled_frames'])} EXR frame(s)")
    elif lum_path.is_file():
        lum_data = json.loads(lum_path.read_text(encoding="utf-8"))
    else:
        # Derive fallback key luminance from camera.json initial exposure guess
        cam_ev = np.array([row[9] for row in cam["data"]], dtype=float)
        key_lum = 0.22 * np.exp2(-cam_ev)
        lum_data = {"frames": n_frames, "source": "camera_ev_fallback", "key_lum": [float(v) for v in key_lum]}

    key_arr = np.asarray(lum_data["key_lum"], dtype=float)
    res = solve_adaptation(key_arr, fps=fps)

    out = {
        "fps": fps,
        "frames": n_frames,
        "source": lum_data.get("source", "luminance.json"),
        "ev": [round(float(v), 4) for v in res["ev"]],
        "lag": [round(float(v), 4) for v in res["lag"]],
        "pupil_mm": [round(float(v), 3) for v in res["pupil_mm"]],
    }
    eye_path = ROOT / "core" / "eye.json"
    tmp = eye_path.with_suffix(".tmp.json")
    tmp.write_text(json.dumps(out, indent=1), encoding="utf-8")
    os.replace(tmp, eye_path)
    print(
        f"wrote {eye_path} ({n_frames} frames | EV {min(out['ev']):.2f}..{max(out['ev']):.2f} | "
        f"pupil {min(out['pupil_mm']):.1f}..{max(out['pupil_mm']):.1f} mm)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
