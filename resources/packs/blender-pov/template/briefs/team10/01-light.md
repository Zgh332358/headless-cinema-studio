# Brief 01 — LIGHT (4K PureSky HDRI + Late-Afternoon Sun + Luminance Table)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`, `core/assemble.py`.
You own: `work/LIGHT/`, `publish/LIGHT.blend` (collection `LIGHT` + World), and `core/luminance.json`.

Requirements:
1. Inspect `assets/hdri/` and use the 4K pure-sky EXR (e.g. `citrus_orchard_road_puresky_4k.exr` or `kloofendal_48d_partly_cloudy_puresky_4k.exr`).
2. Build a physically accurate late-afternoon World in `publish/LIGHT.blend`:
   - Rotate the HDRI Z-axis so the bright sky/sun aureole aligns cleanly with `layout.SUN["azimuth_deg_left_of_Y"]` (36 deg left of +Y) so warm sun shines ONTO the house back facade and streams through the open back door and living-room window!
   - Add ONE physical Cycles Sun Lamp (`LIGHT_sun`) in collection `LIGHT` aligned to `layout.SUN` (`elevation_deg=26`, `azimuth_deg_left_of_Y=36`, realistic angular diameter ~0.53 deg, warm late-afternoon color, strength balanced against HDRI sky so sunlit yard is ~6–8 stops brighter than the shaded interior!).
   - Keep `LIGHT_` prefix on all datablocks, relative path (`//../assets/hdri/...`) for the HDRI image!
3. Validate with `tools/q.py cpu -- blender -b -Y --factory-startup --python core/check.py -- LIGHT` (0 FAIL!).
4. Render frames `1,180,270,360` via `core/assemble.py -- --frames 1,180,270,360 --scale 50 --spp 32 --out stills/LIGHT`, inspect with `read_file` to confirm natural afternoon sunlight patches entering the living room and warm outdoor light (not blown-out neon or flat grey).
5. Update `board/status/LIGHT.md` and mail `MANAGER` via `tools/msg.py`.
