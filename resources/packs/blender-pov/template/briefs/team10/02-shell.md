# Brief 02 — SHELL (Interior Architecture & Board-by-Board Oak Floor)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`, `core/assemble.py`.
You own: `work/SHELL/`, `publish/SHELL.blend` (collection `SHELL`).

Requirements:
1. Build the lived-in interior shell strictly matching `layout.ROOM`, `layout.DOOR`, `layout.WIN_LEFT`, `layout.WIN_RIGHT`, `layout.HALL`:
   - **Hero Oak Hardwood Floor**: procedurally generate individual staggered oak boards (`bmesh`) with subtle bevels, micro gaps, slight per-board tint/roughness variation, textured with `assets/ph/oak_veneer_01/` (2K), dressed with `tools/grime_lib.py` (smudges/wear along walking lane!).
   - **Wavy Painted Drywall Walls & Ceiling**: light-tight corners (zero sun leaks!), slight plaster waviness + `assets/ph/plastered_wall*` bump, matte warm off-white paint (never pure 1.0 white), recessed baseboards, window sills/casings/mullions, dim hallway alcove at `layout.HALL` with a closed far interior door.
   - **Window Glass**: realistic thin panes with subtle dust/reflection, using the Cycles shadow-transparent trick (`Light Path -> Is Shadow Ray -> Mix Shader with Transparent BSDF`) so crisp sunlight floods onto the floor with low noise!
   - **Lived-in architectural details**: light switch plate near door, wall outlets, ceiling vent, subtle caulk lines.
2. Zero cameras, zero lights. All datablocks prefixed `SHELL_`, all textures relative (`//../assets/...`), Non-Color on normal/roughness maps!
3. Pass `core/check.py -- SHELL` with 0 FAIL. Render frames `270,330,390,420` via `core/assemble.py`, inspect with `read_file`, fix any light leaks or CG flatness.
4. Update `board/status/SHELL.md` and mail `MANAGER`.
