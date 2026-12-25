# Brief 10 — CRITIC (Real-Photo Benchmark, Assembled Review & Actionable Defect Notes)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `config.json`, `review/SCOREBOARD.md`.
You own: `review/NOTES.md`, `review/SCOREBOARD.md`, and `stills/CRITIC/`. You build NO 3D scene files.

Requirements:
1. **Inspect Real Reference Photos (`review/reference/`)**:
   - Open all downloaded reference photos in `review/reference/` via `read_file`. If any key shot reference (backyard lawn -> house, open back door, sunlit living room oak floor) is missing or weak, fetch a better CC0/CC-BY photo from Wikimedia Commons API.
   - Write `review/NOTES.md` with measured visual facts & the top 5 CG giveaways to avoid for each zone (grass hue/desaturation, siding/concrete grime, doorway light transition, interior sun-patch contrast, contact shadows).
   - Mail crisp 3-line photographic targets to `LIGHT,SHELL,EXTERIOR,DOOR,LIVING,LAWN,TREES_YARD` via `tools/msg.py`.
2. **Audit Available Publishes & Assembled Round**:
   - Check which `publish/*.blend` files have landed (and read `board/check/*.txt` & `board/status/*.md`).
   - Run an assembled render of `key_frames` (`1,60,120,180,240,300,360,420`) via `tools/q.py gpu --prio -- blender -b -Y --factory-startup --python core/assemble.py -- --frames 1,60,120,180,240,300,360,420 --scale 50 --spp 32 --out stills/CRITIC/round_1` and build `stills/CRITIC/round_1/sheet.jpg` via `tools/sheet.py` plus side-by-side `--compare` images against `review/reference/`.
   - **Open `sheet.jpg` and comparison images with `read_file`**, score every area honestly (`1-10` in `review/SCOREBOARD.md`), and send ranked, concrete, frame-numbered defect fixes to each area owner via `tools/msg.py`!
3. Report the complete ranked defect list and readiness assessment back to `MANAGER`.
