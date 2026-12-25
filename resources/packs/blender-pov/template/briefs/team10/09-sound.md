# Brief 09 — SOUND (100% Real-Recording 3D Spatial Soundtrack + Blind Spectrogram QA)

Project root: `{{PROJECT_ROOT}}`. Read `CONTRACT.md`, `core/layout.py`, `core/wind.py`, `core/events.json`, `core/camera.json`, `audio/engine.py`, `audio/check.py`.
You own: `work/SOUND/`, `audio/mix.py`, `audio/mix.wav`, and `audio/mix_spec.png`.

Requirements:
1. **Hard Rule: 100% Real Recordings, ZERO Synthesized/AI Audio.**
   - Inspect `assets/audio/` (already contains Public Domain garden birds & breeze plus any downloaded footsteps/wind/clock clips). If any key layer (e.g. grass/concrete/wood footsteps or gentle room tone/clock) is missing, search & fetch clean CC0/CC-BY/PD recordings via Wikimedia Commons API (never scrape logins/CAPTCHAs; log every file with author, license, URL into `assets/CREDITS.md`!).
2. **Build Reproducible `audio/mix.py` (15.000 s, 48 kHz stereo)**:
   - Place outdoor birds & foliage breeze in 3D space (around hero tree `(-3.9, 9.2, 4.0)` and garden `(3.5, 8.0, 2.5)`), dynamically rotated against `camera.json` head orientation via `audio/engine.py ListenerTrack.spatialize()`, with wind gain modulated by `core/wind.py`!
   - **Exterior -> Interior Acoustic Transition**: as the walker crosses `y=0.0` into the living room (`t ~ 8.5..10.5s`), smoothly apply `door_occlusion` so the bright open garden falls naturally behind the walker and becomes partially sheltered by the house shell, while subtle indoor room tone / faint clock tick emerges inside the living room!
   - **Footsteps Synced to `core/events.json`**: slice varied transient footsteps from real recordings (never identical back-to-back!) and align every footfall (`grass` -> `patio` -> `wood`) within `< 15 ms` of `events.json` timestamps!
3. **Blind Spectrogram & Loudness Verification**:
   - Run `audio/check.py audio/mix.wav --spec audio/mix_spec.png` -> must pass with **0 FAIL** (`Integrated ~ -16 LUFS`, `True Peak <= -1.5 dBTP`, 0 clipping).
   - **Inspect `audio/mix_spec.png` with `read_file`** to verify clean frequency spectrum, smooth exterior->interior acoustic transition, zero clicks or loop seams!
4. Update `board/status/SOUND.md` and mail `MANAGER`.
