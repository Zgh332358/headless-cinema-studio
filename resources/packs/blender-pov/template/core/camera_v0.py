"""Reverse-arc starter eye path (v0): Backyard -> Patio -> Open Back Door -> Living Room.
Writes core/camera.json and core/events.json.
Yaw convention: 0 deg = +Y (toward backyard), +/-180 deg = -Y (toward house & living room).
  yaw = -170 deg looks slightly toward -X (right side of house / living room window) while facing -Y.
  yaw = +170 deg looks slightly toward +X (left side / patio set) while facing -Y.
"""
from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ground  # noqa: E402
import layout as L  # noqa: E402


def _interp_series(xs: list[float], ys: list[float], ts: list[float]) -> list[float]:
    import numpy as np
    from scipy.interpolate import PchipInterpolator

    return [float(v) for v in PchipInterpolator(xs, ys)(np.array(ts, dtype=float))]


def _quat(yaw_deg: float, pitch_deg: float) -> list[float]:
    y = math.radians(yaw_deg) * 0.5
    p = math.radians(90.0 + pitch_deg) * 0.5
    return [
        math.cos(y) * math.cos(p),
        math.cos(y) * math.sin(p),
        math.sin(y) * math.sin(p),
        math.sin(y) * math.cos(p),
    ]


def main() -> int:
    dur = L.FRAMES / L.FPS
    z_lawn0 = float(ground.z(-0.85, 7.20)) + L.EYE["stand"]
    z_lawn1 = float(ground.z(-0.52, 5.10)) + L.EYE["stand"]
    z_patio = L.PATIO["z"] + L.EYE["stand"]
    z_in = L.EYE["stand"]

    # (t_sec, x, y, z, yaw_deg, pitch_deg, focus_m, exposure_ev)
    keys = [
        (0.0,  -0.85,  7.20, z_lawn0, -162.0, -24.0, 2.8, -3.0),  # standing in sunlit grass, looking slightly down at lawn/shadow
        (1.6,  -0.85,  7.18, z_lawn0, -170.0,  -3.0, 7.5, -3.0),  # lifts gaze to see the back of the house & patio in warm sun
        (3.2,  -0.75,  6.40, z_lawn0, -176.0,  -4.0, 6.5, -3.0),  # starts walking across the lawn
        (5.0,  -0.48,  4.70, z_lawn1, -184.0,  -6.0, 5.0, -2.9),  # glances briefly right-to-left across patio & garden bed
        (6.5,  -0.22,  2.80, z_patio, -176.0, -11.0, 3.2, -2.8),  # steps onto concrete patio, eyes on open door & step
        (8.0,  -0.06,  1.05, z_patio, -178.0,  -9.0, 2.2, -2.4),  # approaching threshold, bright doorway edge, dim room beyond
        (9.2,   0.00, -0.05, z_in - 0.04, -180.0, -14.0, 2.4, -1.2),  # stepping up over threshold into open back door
        (10.5, -0.05, -1.05, z_in,    -204.0, -10.0, 2.8,  0.2),  # inside living room, glancing toward sunlit rug, coffee table & armchair (-X side)
        (12.2, -0.22, -1.85, z_in,    -222.0,  -9.0, 2.6,  1.4),  # eyes settled: coffee table, armchair, sofa, framed art & sunbeams
        (13.8, -0.35, -2.15, z_in,    -212.0,  -6.0, 3.0,  1.6),  # calm wide view of cozy lived-in living room
        (15.0, -0.38, -2.18, z_in,    -208.0,  -7.0, 3.0,  1.6),  # calm settle + closing slow blink
    ]

    scale_t = dur / 15.0
    ks = [row[0] * scale_t for row in keys]
    ts = [i / L.FPS for i in range(L.FRAMES)]
    cols = [_interp_series(ks, [row[c] for row in keys], ts) for c in range(1, 8)]
    xs, ys, zs, yaws, pits, focs, evs = cols

    # Natural walking bob from horizontal speed
    phase = 0.0
    footfalls = []
    prev_sin = 0.0
    side = "L"
    for i in range(L.FRAMES):
        i0, i1 = max(0, i - 1), min(L.FRAMES - 1, i + 1)
        dt = max(1e-6, (i1 - i0) / L.FPS)
        spd = math.hypot(xs[i1] - xs[i0], ys[i1] - ys[i0]) / dt
        phase += spd / L.FPS / 0.68 * math.pi
        amp = min(1.0, spd / 1.0)
        zs[i] += 0.016 * amp * math.cos(2.0 * phase)
        xs[i] += 0.011 * amp * math.sin(phase)
        cur_sin = math.sin(phase)
        if spd > 0.35 and prev_sin <= 0.0 < cur_sin:
            surf = "grass" if ys[i] > L.PATIO["y1"] else ("patio" if ys[i] > 0.0 else "wood")
            footfalls.append(
                {
                    "frame": i + 1,
                    "t": round(ts[i], 3),
                    "foot": side,
                    "x": round(xs[i], 3),
                    "y": round(ys[i], 3),
                    "z": round(float(ground.z(xs[i], ys[i])) if surf == "grass" else (L.PATIO["z"] if surf == "patio" else 0.0), 3),
                    "surface": surf,
                }
            )
            side = "R" if side == "L" else "L"
        prev_sin = cur_sin

    blink_times = [dur * u for u in (0.16, 0.58, 0.96)]
    blinks = [0.0] * L.FRAMES
    for idx_b, bt in enumerate(blink_times):
        half_w = 0.16 if idx_b == len(blink_times) - 1 else 0.10
        for i, t in enumerate(ts):
            blinks[i] = max(blinks[i], max(0.0, 1.0 - abs(t - bt) / half_w))

    data = []
    last_q = None
    for i in range(L.FRAMES):
        q = _quat(yaws[i], pits[i])
        if last_q and sum(a * b for a, b in zip(q, last_q)) < 0.0:
            q = [-v for v in q]
        last_q = q
        row = (
            xs[i], ys[i], zs[i],
            q[0], q[1], q[2], q[3],
            L.EYE["hfov_deg"],
            focs[i],
            evs[i],
            blinks[i],
        )
        data.append([round(float(v), 5) for v in row])

    cam_out = {"fps": L.FPS, "frames": L.FRAMES, "version": "v0-reverse-yard-to-living", "data": data}
    cam_path = HERE / "camera.json"
    tmp = HERE / f"camera.{os.getpid()}.tmp.json"
    tmp.write_text(json.dumps(cam_out), encoding="utf-8")
    os.replace(tmp, cam_path)

    events = {
        "fps": L.FPS,
        "frames": L.FRAMES,
        "version": "v0-reverse-yard-to-living",
        "beats_s": {
            "yard_start": 0.0,
            "look_at_house": round(1.6 * scale_t, 3),
            "walk_start": round(3.0 * scale_t, 3),
            "patio_step": round(6.1 * scale_t, 3),
            "threshold_in": round(9.1 * scale_t, 3),
            "living_adapt": round(10.5 * scale_t, 3),
            "settle": round(13.8 * scale_t, 3),
            "end": round(dur, 3),
        },
        "blinks_s": [round(b, 3) for b in blink_times],
        "footfalls": footfalls,
    }
    ev_path = HERE / "events.json"
    tmp_ev = HERE / f"events.{os.getpid()}.tmp.json"
    tmp_ev.write_text(json.dumps(events, indent=2), encoding="utf-8")
    os.replace(tmp_ev, ev_path)
    print(f"wrote reverse camera.json ({len(data)} frames) and events.json ({len(footfalls)} footfalls)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
