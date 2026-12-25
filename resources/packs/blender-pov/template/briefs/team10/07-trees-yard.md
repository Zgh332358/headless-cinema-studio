# Brief 07 — TREES_YARD (Space-Colonization Maple Tree, Timber Fence, Patio Set & Garden Beds)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`, `core/ground.py`, `core/wind.py`.
You own: `work/TREES_YARD/`, `publish/TREES_YARD.blend` (collection `TREES_YARD`).

Requirements:
1. Build the hero backyard structure & greenery framing `f0001..f0240`:
   - **Hero Maple Tree (`layout.HERO_TREE`, `x=-3.9, y=9.2, h=8.2`) + Secondary Tree (`layout.TREE2`)**:
     - Grow realistic branching skeletons procedurally (space-colonization or tapered hierarchical branching with pipe-model radii, roots flaring into `ground.z()`, textured with `assets/ph/bark_brown_02/` 2K).
     - Populate branches with instanced opaque/tight-cutout leaf clusters using `assets/acg/LeafSet024_2K/` (Color + NormalGL + Roughness + Opacity + backlit translucency!) so dappled tree shadows fall across the lawn, patio, and house facade!
     - Subtle baked wind sway synced to `core/wind.py` (no simulation zones).
   - **Weathered Timber Perimeter Fence (`layout.FENCE`)**: individual vertical boards with slight height/lean/warp/gap/tone variation, rails & posts sunk into `ground.z()`, textured with `assets/ph/weathered_brown_planks/` (2K) + `tools/grime_lib.py` algae/weathering low down.
   - **Patio Furniture & Garden Beds**:
     - Place localized Poly Haven `outdoor_table_chair_set_01` at `layout.PATIO_SET` (`2.35, 1.85`, resting on `z=-0.15` patio, chairs slightly askew, weathered with `grime_lib`).
     - Place potted plants/ferns/watering can/crates from `assets/ph/` along `layout.BED_PATIO` and `layout.BED_LEFT` plus procedural mulch beds, shrubs with `LeafSet010_2K`, and simple distant neighbor roof/tree silhouettes outside the fence so the horizon never looks empty!
2. Zero cameras, zero lights. Prefix `TREES_YARD_`, relative texture paths, keep `WALK_OUT` completely clear!
3. Pass `core/check.py -- TREES_YARD` with 0 FAIL. Render frames `1,60,150,210` via `core/assemble.py`, inspect with `read_file`.
4. Update `board/status/TREES_YARD.md` and mail `MANAGER`.
