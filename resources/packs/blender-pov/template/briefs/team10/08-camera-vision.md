# Brief 08 — CAMERA_VISION (Biomechanical Reverse Camera + Tuned Human-Eye Post Pipeline)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`, `core/ground.py`, `core/camera_v0.py`, `post/eye.py`, `post/adapt.py`.
You own: `work/CAMERA_VISION/`, `core/camera.json`, `core/events.json`, and tuning `post/eye.py` & `post/adapt.py`.

Requirements:
1. Upgrade `core/camera_v0.py` into a dedicated biomechanical generator `work/CAMERA_VISION/build_camera.py` that overwrites `core/camera.json` and `core/events.json` (450 frames @ 30 fps, exact schema preserved!):
   - **Natural Human Biomechanics**: standing weight-shift & breathing (`0..3s`), walking double-peak vertical bob + single-peak lateral sway + soft damped footfall thud (`3..13s`), careful step-up at patio (`y=3.4`) and door threshold (`y=0.0`), calm settle inside living room (`13..15s`).
   - **Vestibulo-Ocular Reflex (VOR) & Saccades**: aim gaze at real world points (`grass -> house facade -> patio plants -> open back door -> sunlit oak floor -> living room coffee table/armchair -> framed CC0 wall art`) so head bob never causes nauseating angular jitter! Add smooth gaze-leads-head turns, `1/f` micro-drift, focus distance accommodation lag (`0.25s`), and 3–4 natural blinks (including one blink near the bright-to-dim doorway transition and one slow closing blink at `14.5s`).
   - **Accurate `events.json`**: write exact `footfalls` (frame, t, foot L/R, x, y, z, surface `grass`/`patio`/`wood`), `beats_s`, and `blinks_s` so `SOUND` syncs every footstep within `<15 ms`!
   - **Numeric Clearance Verification**: verify eye height above `ground.z()` / patio / floor and distance > 15 cm from doorway jambs (`x in [-0.47, +0.47]`).
2. **Tune Human-Eye Dark Adaptation (`post/adapt.py` + `post/eye.py`)**:
   - Ensure stepping from sunlit yard (`0..8.5s`) into the shaded living room (`9.0..15.0s`) produces a believable, cinematic dark-adaptation transition (briefly dim upon crossing threshold, smoothly lifting shadows over ~2.5s without pumping or halos) and verify `post/test_temporal.py` passes!
3. Run `core/clash.py` on key frames after writing `camera.json`. Update `board/status/CAMERA_VISION.md` and mail `SOUND,LIGHT,MANAGER`.
