# Brief 04 — DOOR (Open Wood-and-Glass Back Door, Frame, Lever, Hinges, Threshold)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`.
You own: `work/DOOR/`, `publish/DOOR.blend` (collection `DOOR`), and `core/door.json`.

Requirements:
1. Build a close-up-grade back door matching `layout.DOOR` (`x=0, w=0.94, h=2.06, hinge_x=+0.47, open_deg=95.0`) — the eye passes within 40 cm of this doorway at `f0240..f0300`!
   - **Frame, Casing, Weatherstripping & Aluminium/Oak Threshold**: fills the rough opening `x in [-0.47, +0.47], y in [-0.16, 0.0], z in [0.0, 2.06]` with interior/exterior casing, rabbet stop, scuffed metal/wood threshold plate bridging `z=0.0` floor to `z=-0.15` step nose cleanly.
   - **Swung-Open Door Leaf (fixed open at 95 deg inward toward +X/-Y so NO ghost-moving handle!)**: solid painted/stained wood stiles & rails, recessed lower panels, upper divided-light window pane (with shadow-transparent Cycles glass + faint smudge/dust), 3 brass butt hinges pinned at `x=+0.47`, weathered brass lever handle + deadbolt + latch tongue (out of direct collision with walking lane `x=0`).
   - Apply subtle edge wear, scuffs near bottom kickplate, and `tools/grime_lib.py` dressing; use 2K textures from `assets/ph/oak_veneer_01/` or `weathered_brown_planks/`.
2. Write `core/door.json` recording the door angle (`95.0` deg open across all 450 frames) and threshold coordinates so `SOUND` and `SHELL` can read it.
3. Zero cameras, zero lights. Prefix `DOOR_`, relative texture paths. Pass `core/check.py -- DOOR` with 0 FAIL.
4. Render close-up frames `210,255,275` via `core/assemble.py`, inspect with `read_file`, verify ZERO obstruction of walking lane `x=0, y=-0.5..0.5`.
5. Update `board/status/DOOR.md` and mail `MANAGER`.
