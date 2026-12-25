# Brief 06 — LAWN (Displaced Soil, Instanced Multi-Species Grass Clumps, Leaf Litter & Wind)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`, `core/ground.py`, `core/wind.py`.
You own: `work/LAWN/`, `publish/LAWN.blend` (collection `LAWN`).

Requirements:
1. Build a photoreal, non-CG backyard lawn spanning `layout.LAWN` (`x in [-8, 8], y in [3.4, 16.5]`, following `core/ground.py z(x, y)`):
   - **Displaced Soil & Thatch Base Mesh**: textured by blending `assets/ph/farm_soil*` / `brown_mud_02*` + `assets/ph/withered_grass*` (2K) with organic world-space wear along `layout.WALK_OUT` (slightly barer dirt on the walking path, damper moss in shade under hero tree).
   - **Instanced Real-Geometry Grass Clumps (Geometry Nodes)**: build 12–18 varied clump prototypes (curved V-folded grass blades of varied heights 4–9 cm, straw/dead blades, small clover patches, dandelion/weeds, plus scattered fallen dried leaves cut from `assets/acg/LeafSet024_2K/`).
   - **Natural Color & Translucency**: real grass is NOT neon green! Use muted olive/straw/yellow-green per-blade variation + `ShaderNodeBsdfTranslucent` mix so afternoon sunlight backlights the blades naturally.
   - **Shared Wind Motion**: drive gentle downwind sway on the prototypes or via `core/wind.py` (baked keyframes on prototype wind strength — NO GeometryNodeSimulationInput!).
   - **Budget Discipline**: stay well within `config.json` limits (instanced clumps, hidden prototype collection, < 500k instances total, fast depsgraph eval < 1.5s/frame).
2. Zero cameras, zero lights. Prefix `LAWN_`, relative texture paths (`//../assets/...`), Non-Color on data maps.
3. Pass `core/check.py -- LAWN` with 0 FAIL. Render frames `1,60,120,180` via `core/assemble.py`, inspect with `read_file`, verify grass color/density/wind realism and clean seam against patio (`y=3.4`).
4. Update `board/status/LAWN.md` and mail `MANAGER`.
