"""Ground height z(x, y) in metres — Single Source of Truth for exterior soil/terrain.
Pure Python + optional NumPy broadcasting (zero bpy dependency).
Hard objects (posts, furniture legs) should sink slightly below z(x, y); shoes press turf to z + SOLE.
"""
from __future__ import annotations

import math

import layout as L

SOLE = 0.012
_PATH = list(L.WALK_OUT)
_TREES = [(L.HERO_TREE["x"], L.HERO_TREE["y"], 0.055, 0.85)]


def z(x, y):
    try:
        import numpy as np

        if isinstance(x, np.ndarray) or isinstance(y, np.ndarray):
            s, clip01, e, mn = np.sin, lambda a: np.clip(a, 0.0, 1.0), np.exp, np.minimum
        else:
            raise TypeError
    except Exception:
        s, clip01, e, mn = math.sin, lambda a: max(0.0, min(1.0, a)), math.exp, min

    y0 = L.LAWN["y0"]
    base_z = L.LAWN["z"]
    undul = (
        0.028 * s(0.55 * x + 0.8) * s(0.42 * y + 0.3)
        + 0.014 * s(1.7 * x - 0.9 * y)
        + 0.006 * s(3.3 * x + 2.1 * y + 1.0)
    )
    h = base_z + undul * clip01((y - y0) / 1.2)

    for tx, ty, amp, rad in _TREES:
        h = h + amp * e(-((x - tx) ** 2 + (y - ty) ** 2) / (rad * rad))

    d2 = 1e9
    for (ax, ay), (bx, by) in zip(_PATH, _PATH[1:]):
        dx, dy = bx - ax, by - ay
        denom = max(1e-9, dx * dx + dy * dy)
        k = clip01(((x - ax) * dx + (y - ay) * dy) / denom)
        d2 = mn(d2, (x - ax - k * dx) ** 2 + (y - ay - k * dy) ** 2)
    return h - 0.010 * e(-d2 / 0.09) * clip01((y - (y0 - 0.3)) / 0.5)
