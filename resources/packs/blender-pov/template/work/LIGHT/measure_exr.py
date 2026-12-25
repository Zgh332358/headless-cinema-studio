"""Measure scene-linear EXR luminance stops and generate adapted visual preview sheet."""
from __future__ import annotations

import math
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "post"))
import adapt  # noqa: E402
import exrio  # noqa: E402


def main() -> int:
    frames = [1, 60, 180, 270, 360]
    out_tiles = []
    stats = {}
    for f in frames:
        p = ROOT / "work" / "LIGHT" / "exr_probe" / f"f{f:04d}.exr"
        rgb = exrio.read_exr(p)
        m = adapt.measure_exr_luminance(rgb)
        y = np.maximum(rgb @ adapt.LUMA, 1e-6)
        p10, p50, p90, p99 = [float(np.percentile(y, q)) for q in (10, 50, 90, 99)]
        target_ev = math.log2(0.22 / max(m["key_lum"], 1e-5))
        stats[f] = (m["key_lum"], m["p95_lum"], p10, p50, p90, p99, target_ev)
        print(
            f"f{f:04d}: key_lum={m['key_lum']:.4f} p10={p10:.4f} p50={p50:.4f} "
            f"p90={p90:.4f} p95={m['p95_lum']:.4f} p99={p99:.4f} | target_ev={target_ev:+.2f}"
        )
        exp_rgb = np.maximum(rgb * (2.0 ** target_ev), 0.0)
        tm = (exp_rgb * (2.51 * exp_rgb + 0.03)) / (exp_rgb * (2.43 * exp_rgb + 0.59) + 0.14)
        tm = np.clip(tm, 0.0, 1.0) ** (1.0 / 2.2)
        bgr = (tm[:, :, ::-1] * 255).astype(np.uint8)
        bgr = cv2.resize(bgr, (640, 360), interpolation=cv2.INTER_AREA)
        cv2.putText(
            bgr,
            f"f{f:04d} key={m['key_lum']:.3f} EV={target_ev:+.2f}",
            (10, 26),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.7,
            (255, 240, 180),
            2,
        )
        out_tiles.append(bgr)

    print("\nDynamic range:")
    print(f"  key_lum f001 vs f360: {math.log2(stats[1][0] / max(stats[360][0], 1e-6)):.2f} stops")
    print(f"  key_lum f060 vs f360: {math.log2(stats[60][0] / max(stats[360][0], 1e-6)):.2f} stops")
    print(f"  key_lum f180 vs f360: {math.log2(stats[180][0] / max(stats[360][0], 1e-6)):.2f} stops")
    print(f"  sunlit p95(f001) vs interior p50(f360): {math.log2(stats[1][1] / max(stats[360][3], 1e-6)):.2f} stops")
    print(f"  sunlit p90(f180) vs interior p10(f360): {math.log2(stats[180][4] / max(stats[360][2], 1e-6)):.2f} stops")

    blank = np.zeros_like(out_tiles[0])
    row1 = np.hstack([out_tiles[0], out_tiles[1], out_tiles[2]])
    row2 = np.hstack([out_tiles[3], out_tiles[4], blank])
    out_img = ROOT / "work" / "LIGHT" / "adapted_probe.jpg"
    ok, buf = cv2.imencode(".jpg", np.vstack([row1, row2]), [cv2.IMWRITE_JPEG_QUALITY, 92])
    assert ok
    out_img.write_bytes(buf.tobytes())
    print(f"wrote {out_img}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
