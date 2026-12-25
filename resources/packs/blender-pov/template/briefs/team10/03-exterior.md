# Brief 03 — EXTERIOR (House Back Facade, Roof/Eaves, Worn Concrete Patio & Step)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`, `core/ground.py`.
You own: `work/EXTERIOR/`, `publish/EXTERIOR.blend` (collection `EXTERIOR`).

Requirements:
1. Build the back of the house seen continuously from `0s` to `9s` (`f0001..f0270`):
   - **Weathered Horizontal Lap Siding**: procedural overlapping boards with subtle per-board warp/gap/tone variation (matching `layout.HOUSE_EXT`, clean cutouts for `DOOR`, `WIN_LEFT`, `WIN_RIGHT`), painted muted warm grey-beige/sage, weathered with `tools/grime_lib.py` + `assets/ph/weathered_brown_planks/` or `plastered_wall` micro-bump.
   - **Roof, Soffit, Fascia, Gutters & Downspout**: overhanging gable roof (`eave_z=2.76`, `eave_over=0.48`, `ridge_z=4.85`) with shingle/rib relief, aluminium gutter + downspout + splash block at corner, exterior window trims, drip caps, sloped sills, exterior porch light fixture (off) & wall faucet.
   - **Concrete Foundation, Worn Patio & Chipped Door Step**: patio (`layout.PATIO`, `z=-0.15`) with real expansion joints, subtle uneven slab height, weathered `assets/ph/concrete_floor_worn*` (2K) + moss/grime along edges; concrete foundation wall + slightly worn threshold step (`z=-0.15 -> 0.0`) connecting cleanly to `DOOR` and `LAWN`.
2. Zero cameras, zero lights. All datablocks prefixed `EXTERIOR_`, relative texture paths (`//../assets/...`), Non-Color for data maps.
3. Pass `core/check.py -- EXTERIOR` with 0 FAIL. Render frames `60,150,210,255` via `core/assemble.py`, inspect with `read_file`, fix any seams/floating edges.
4. Update `board/status/EXTERIOR.md` and mail `MANAGER`.
