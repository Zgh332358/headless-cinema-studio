"""Temporal stability & determinism unit tests for post/eye.py and post/adapt.py.
Runs purely on synthetic arrays in ~2 seconds (zero GPU / Blender needed).
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import adapt  # noqa: E402
import eye  # noqa: E402


def main() -> int:
    t0 = time.time()

    # 1. Determinism test: same frame + state must yield bit-exact identical pixels
    h, w = 270, 480
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    base = np.stack(
        [
            0.08 + 0.4 * (xx / w),
            0.12 + 0.3 * (yy / h),
            0.15 + 0.2 * (1.0 - xx / w),
        ],
        axis=-1,
    )
    # Bright window rectangle
    base[40:130, 160:320] = np.array([6.0, 5.5, 4.8], dtype=np.float32)
    a = eye.develop(base, frame=42, ev=-1.2, lag=0.4, hfov=78.0, blink=0.0)
    b = eye.develop(base, frame=42, ev=-1.2, lag=0.4, hfov=78.0, blink=0.0)
    assert np.array_equal(a, b), "FAIL: eye.develop is not deterministic!"
    assert np.all(np.isfinite(a)) and a.min() >= 0.0 and a.max() <= 1.0, "FAIL: out-of-range pixels!"

    # 2. Temporal adaptation smoothness test: step change from dark room (0.05) -> bright yard (2.5) -> room
    fps = 30.0
    lum = np.full(180, 0.05, dtype=float)
    lum[30:120] = 2.5
    res = adapt.solve_adaptation(lum, fps=fps)
    ev, lag, pupil = res["ev"], res["lag"], res["pupil_mm"]
    max_step = float(np.max(np.abs(np.diff(ev))))
    assert max_step < 0.35, f"FAIL: exposure jumped {max_step:.3f} stops in 1 frame!"
    assert lag[31] > 2.0, f"FAIL: expected momentary bright-entry overexposure lag, got {lag[31]:.2f}"
    assert abs(lag[115]) < 0.6, f"FAIL: eye did not settle after 2.8s in bright sun (lag={lag[115]:.2f})"
    assert pupil[115] < pupil[10] - 1.0, "FAIL: pupil did not constrict in bright light"

    # 3. Blink monotonic darkening test
    means = [float(eye.develop(base, frame=10, ev=-1.0, blink=bk, params={"noise": 0.0}).mean()) for bk in (0.0, 0.35, 0.70, 1.0)]
    assert means[0] > means[1] > means[2] > means[3], f"FAIL: blink did not darken monotonically: {means}"

    print(
        f"PASS post/test_temporal.py ({time.time() - t0:.2f}s) | max_ev_step={max_step:.3f} stops/f | "
        f"blink_means={[round(x, 3) for x in means]}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
