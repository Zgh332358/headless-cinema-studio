"""Develop one or more scene-linear EXR files through post/eye.py.
Supports single file, folder batch processing, and side-by-side raw-vs-developed preview (`--compare`).

Usage:
  .\\venv\\Scripts\\python.exe post\\still.py render\\test_frames\\f0001.exr [--out developed\\f0001.png] [--compare cmp.jpg]
  .\\venv\\Scripts\\python.exe post\\still.py render\\frames_exr --out render\\developed [--jobs 4] [--ext png]
"""
from __future__ import annotations

import concurrent.futures as cf
import json
import re
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "tools"))
import adapt  # noqa: E402
import env as E  # noqa: E402
import exrio  # noqa: E402
import eye  # noqa: E402


def _load_state():
    cam_path = ROOT / "core" / "camera.json"
    cam = json.loads(cam_path.read_text(encoding="utf-8")) if cam_path.is_file() else None
    eye_path = ROOT / "core" / "eye.json"
    eye_tbl = json.loads(eye_path.read_text(encoding="utf-8")) if eye_path.is_file() else None
    return cam, eye_tbl


def _frame_params(exr_path: Path, cam, eye_tbl, manual_ev: float | None):
    m = re.search(r"f(\d+)\.exr$", exr_path.name, re.IGNORECASE)
    fr = int(m.group(1)) if m else 1
    hfov, blink, ev, lag = 78.0, 0.0, 0.0, 0.0
    if cam and 1 <= fr <= len(cam["data"]):
        row = cam["data"][fr - 1]
        hfov = float(row[7])
        ev = float(row[9])
        blink = float(row[10])
    if eye_tbl and 1 <= fr <= len(eye_tbl.get("ev", [])):
        ev = float(eye_tbl["ev"][fr - 1])
        lag = float(eye_tbl["lag"][fr - 1])
    if manual_ev is not None:
        ev = manual_ev
    return fr, ev, lag, hfov, blink


def _naive_srgb(linear_rgb: np.ndarray, ev: float) -> np.ndarray:
    v = np.clip(linear_rgb * (2.0 ** ev), 0.0, 1.0)
    return np.where(v <= 0.0031308, 12.92 * v, 1.055 * np.power(np.maximum(v, 1e-6), 1.0 / 2.4) - 0.055).astype(np.float32)


def process_one(
    exr_path: Path,
    out_path: Path,
    cam,
    eye_tbl,
    manual_ev: float | None = None,
    compare_path: Path | None = None,
) -> tuple[Path, float]:
    t0 = time.time()
    lin = exrio.read_exr(exr_path)
    fr, ev, lag, hfov, blink = _frame_params(exr_path, cam, eye_tbl, manual_ev)
    # If eye.json does not exist and manual_ev is unset, auto-expose gracefully for standalone inspection
    if eye_tbl is None and manual_ev is None and cam is None:
        meas = adapt.measure_exr_luminance(lin)
        ev = float(np.clip(np.log2(0.22 / max(meas["key_lum"], 1e-5)), -6.0, 4.0))

    dev = eye.develop(lin, frame=fr, ev=ev, lag=lag, hfov=hfov, blink=blink)
    exrio.write_display_image(out_path, dev)

    if compare_path is not None:
        raw_disp = _naive_srgb(lin, ev)
        bar = np.full((dev.shape[0], 4, 3), 0.1, dtype=np.float32)
        side = np.concatenate([raw_disp, bar, dev], axis=1)
        exrio.write_display_image(compare_path, side)

    return out_path, time.time() - t0


def main() -> int:
    E.init_utf8()
    av = sys.argv[1:]
    if not av:
        print("Usage: post/still.py <file.exr|folder> [--out path] [--ext png|jpg] [--ev N] [--jobs 4] [--compare cmp.jpg]", file=sys.stderr)
        return 2

    src = Path(av[0])
    if not src.is_absolute():
        src = ROOT / src
    opt = lambda n, d=None: av[av.index("--" + n) + 1] if "--" + n in av else d
    manual_ev = float(opt("ev")) if opt("ev") is not None else None
    ext = "." + opt("ext", "png").lstrip(".")
    jobs = max(1, int(opt("jobs", "4")))
    cmp_arg = opt("compare")
    cam, eye_tbl = _load_state()

    if src.is_file():
        out_p = Path(opt("out")) if opt("out") else src.with_suffix(ext)
        if not out_p.is_absolute():
            out_p = ROOT / out_p
        cmp_p = Path(cmp_arg) if cmp_arg else None
        if cmp_p and not cmp_p.is_absolute():
            cmp_p = ROOT / cmp_p
        p, dt = process_one(src, out_p, cam, eye_tbl, manual_ev, cmp_p)
        print(f"developed {p} ({dt:.2f}s)")
        return 0

    if not src.is_dir():
        raise SystemExit(f"Not found: {src}")

    out_dir = Path(opt("out")) if opt("out") else (src.parent / (src.name + "_dev"))
    if not out_dir.is_absolute():
        out_dir = ROOT / out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    exrs = sorted(p for p in src.iterdir() if p.is_file() and p.suffix.lower() == ".exr")
    if not exrs:
        raise SystemExit(f"No .exr files found in {src}")

    t0 = time.time()
    with cf.ThreadPoolExecutor(max_workers=jobs) as ex:
        futs = [ex.submit(process_one, p, out_dir / (p.stem + ext), cam, eye_tbl, manual_ev, None) for p in exrs]
        for f in cf.as_completed(futs):
            f.result()
    print(f"developed {len(exrs)} EXR frame(s) -> {out_dir} in {time.time() - t0:.2f}s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
