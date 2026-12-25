# Brief 05 — LIVING (Living Room Furniture, Rug, Curtains, Framed Art & Lived-in Props)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`.
You own: `work/LIVING/`, `publish/LIVING.blend` (collection `LIVING`).

Requirements:
1. Furnish the living room seen from `f0270..f0450` (keep `layout.WALK_IN` completely clear!):
   - **Imported & Reworked Poly Haven 2K Scanned Models** (check `assets/ph/` for downloaded `.blend` models — load via `bpy.data.libraries.load(..., link=False)` so everything is localized inside `LIVING.blend` and passes `check.py`!):
     - Armchair at `layout.ARMCHAIR` (`-1.75, -4.15`), slightly angled & resting firmly on rug/floor.
     - Sofa at `layout.SOFA` (`-3.05, -2.70`) along left wall, with soft throw cushions.
     - Round coffee table at `layout.COFFEE_TABLE` (`-1.85, -2.85`) dressed with lived-in clutter: half-drunk coffee mug, stacked books, coaster, remote/glasses (mix imported models + crisp procedural `bmesh` small props).
     - Lamp, indoor potted plant near window, doormat inside back door at `layout.MAT_IN` (`0.0, -0.58`), pair of shoes kicked casually to the side (clear of `WALK_IN`!).
   - **Medallion Woven Rug** at `layout.RUG`: textured with `assets/art/met_rug_447487.jpg` + subtle fabric weave bump (`assets/ph/rough_linen/`), slight edge curl & real thickness (`1.1 cm`).
   - **Framed CC0 Art on Far Wall (`y = layout.ART_WALL_Y`)**: 2–3 slightly varied wooden frames hanging at eye height (`z ~ 1.50 m`) displaying `assets/art/cma_1984.59.jpg` and `assets/art/cma_1972.47.jpg` behind matte/glass!
   - **Window Curtains (`WIN_LEFT`)**: semi-translucent warm linen curtains hanging on a rod, slightly billowing in `core/wind.py` indoor draught (baked to keyframes or subtle shape keys — NO live cloth modifier!).
   - **Anti-Stock Dressing**: dress imported furniture materials with `tools/grime_lib.py` so nothing looks like sterile stock assets; everything rests physically on floor/rug/tabletop (zero floating!).
2. Zero cameras, zero lights (if lamp exists, switch bulb off or keep emissive `emission_sampling='NONE'`). Prefix `LIVING_`, relative texture paths (`//../assets/...`).
3. Pass `core/check.py -- LIVING` with 0 FAIL. Render frames `300,360,420` via `core/assemble.py`, inspect with `read_file`, fix any floating/clipping/stock look.
4. Update `board/status/LIVING.md` and mail `MANAGER`.
