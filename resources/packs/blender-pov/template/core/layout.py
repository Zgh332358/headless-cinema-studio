"""THE FLOOR PLAN (Single Source of Truth) — Reverse Arc: Backyard -> Back Door -> Living Room.
Units: metres, Z up. No bpy dependency. Only MANAGER edits this file.

Coordinate convention:
  Origin (0, 0, 0) = centre of back-door threshold, finished interior floor level, outside face of back wall.
  +Y = out into the backyard
  -Y = inside the house (living room)
  +X = right when facing +Y (so when walking IN toward -Y, +X is to the walker's LEFT and -X is to the walker's RIGHT!)

Story arc (15 s, 450 frames @ 30 fps):
  0.0 - 3.0 s: Standing on sunlit backyard lawn near (-0.9, 7.2), glancing at wind-blown grass & dappled shadow, then looking toward the house.
  3.0 - 7.0 s: Walking across lawn onto worn concrete patio toward the open back door (0, 0).
  7.0 - 9.5 s: Stepping up onto threshold & through the ajar wood-and-glass back door (no hands, door rests open at 95 deg).
  9.5 - 15.0 s: Entering the dim sun-shafted living room (eyes dark-adapt!), walking past rug, coffee table, armchair, sofa, framed CC0 art; settles calmly and blinks.
"""
from __future__ import annotations

import json
from pathlib import Path

_ROOT = Path(__file__).resolve().parent.parent
_CFG_PATH = _ROOT / "config.json"
_CFG = json.loads(_CFG_PATH.read_text(encoding="utf-8")) if _CFG_PATH.is_file() else {}
_FILM = _CFG.get("film", {})

FPS: int = int(_FILM.get("fps", 30))
FRAMES: int = int(_FILM.get("frames", 450))
RES: tuple[int, int] = (int(_FILM.get("width", 1920)), int(_FILM.get("height", 1080)))


def frame(t_sec: float) -> int:
    return max(1, min(FRAMES, 1 + int(round(t_sec * FPS))))


# --- House Interior (Living Room) ---
ROOM = dict(x0=-3.6, x1=4.0, y0=-5.4, y1=-0.16, ceil=2.60)
HALL = dict(x0=1.2, x1=2.2, h=2.06, wall="y0", depth=2.2)  # dim hallway cutout on far wall (left side when walking in)
DOOR = dict(
    x=0.0,
    w=0.94,
    h=2.06,
    hinge_x=+0.47,       # hinge on +X side; swings INWARD (+X side) toward -Y
    handle_x=-0.39,
    handle_z=0.96,
    open_deg=95.0,       # stands open cleanly throughout the 15s take (no ghost-moving lever!)
)
WIN_LEFT = dict(x=-2.20, w=1.75, z0=0.62, z1=2.06)   # large living-room window (sun streams through onto floor & rug!)
WIN_RIGHT = dict(x=2.45, w=1.30, z0=0.95, z1=2.06)   # secondary window on +X side

# Living room hero layout (keep walking lane WALK_IN clear!)
RUG = dict(x=-1.55, y=-2.85, w=2.30, d=3.00, z=0.011)
COFFEE_TABLE = dict(x=-1.85, y=-2.85, z=0.43, r=0.46)        # Poly Haven coffee_table_round_01
ARMCHAIR = dict(x=-1.75, y=-4.15, face_deg=18.0, seat_z=0.43) # facing back toward window/door/table
SOFA = dict(x=-3.05, y=-2.70, face_deg=-86.0)                 # along x0 wall facing +X
SIDE_CABINET = dict(x=2.85, y=-2.40, w=0.55, d=1.50, h=0.78)  # along x1 wall
ART_WALL_Y = ROOM["y0"] + 0.02                                # far wall framed CC0 paintings facing +Y (right ahead as you walk in!)
MAT_IN = dict(x=0.0, y=-0.58, w=0.76, d=0.46)
WALK_IN = [(0.0, 0.0), (-0.05, -0.75), (-0.25, -1.70), (-0.55, -2.45)]

# --- Exterior / Patio / Backyard ---
PATIO = dict(x0=-4.0, x1=4.0, y0=0.0, y1=3.4, z=-0.15)
LAWN = dict(x0=-8.0, x1=8.0, y0=3.4, y1=16.5, z=-0.19)
HOUSE_EXT = dict(x0=-5.2, x1=5.6, eave_z=2.76, eave_over=0.48, ridge_z=4.85)
FENCE = dict(left_x=-8.0, right_x=8.0, rear_y=16.5, h=1.83)
HERO_TREE = dict(x=-3.9, y=9.2, h=8.2)       # casts dappled afternoon shadow across lawn & patio!
TREE2 = dict(x=4.6, y=10.8, h=6.4)
PATIO_SET = dict(x=2.35, y=1.85)             # outdoor table + chairs on +X patio
BED_LEFT = dict(x0=-8.0, x1=-6.5, y0=3.8, y1=16.0)
BED_PATIO = dict(x0=-4.0, x1=-1.25, y0=0.05, y1=0.65)
WALK_OUT = [(-0.85, 7.20), (-0.55, 5.20), (-0.25, 3.40), (-0.08, 1.50), (0.0, 0.0)]

# --- Late-Afternoon Sun & Eye Baseline ---
# Sun from azimuth +36 deg left of +Y (in the backyard, front-left of house):
# Casts warm raking sunlight ONTO the back facade of the house AND streams right through the open door & living room window!
SUN = dict(azimuth_deg_left_of_Y=36.0, elevation_deg=26.0)
EYE = dict(stand=1.68, sit=1.18, hfov_deg=78.0)
