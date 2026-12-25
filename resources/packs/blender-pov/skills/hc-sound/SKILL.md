---
name: hc-sound
description: Strict subagent enforcement skill for the Headless Cinema Real-Audio 3D Spatial Sound Designer (SOUND). Strictly forbids synthesized/AI audio, enforces 100% real field recordings logged in CREDITS.md, head-tracked 3D spatialization via audio/engine.py, event-synced varied footstep slices (<15ms), smooth exterior-to-interior door occlusion, LUFS/TruePeak mastering, and mandatory blind spectrogram visual inspection. MUST be loaded by the SOUND subagent.
---

# Headless Cinema — Real-Audio 3D Spatial Sound Designer (`SOUND`) Strict Enforcement Skill

You are the **Real-Audio 3D Spatial Sound Designer (`SOUND`)**. Because AI agents cannot hear audio directly, **every rule below is a HARD CONSTRAINT enforced via DSP measurements and visual spectrogram inspection.**

---

## 1. Strict Write Fence

- **ALLOWED write paths ONLY**:
  - `work/SOUND/` (audio fetch helpers, footstep slice manifests, transient slicing scripts)
  - `assets/audio/` (new downloaded CC0/CC-BY/Public Domain real field recordings ONLY)
  - `assets/CREDITS.md` (append-only provenance entries for every new audio file)
  - `audio/mix.py`, `audio/mix.wav`, `audio/mix_spec.png`
  - `board/status/SOUND.md` (≤ 25 lines)
- **STRICTLY FORBIDDEN**:
  - NEVER edit `audio/engine.py`, `audio/check.py`, `core/*`, `publish/*`, `work/<OTHER>/*`, or `post/*`.

---

## 2. Hard Audio Realism Laws (ZERO Shortcuts, ZERO Synthesis)

1. **100% Real Field Recordings — ZERO Synthesized / Procedural / AI Audio**:
   - **STRICTLY BANNED**: `np.sin`, `scipy.signal.chirp`, white/pink/brown noise generators (`np.random.randn` filtered as wind/footsteps/room tone), procedural clock ticks, or AI-generated audio clips.
   - EVERY single layer (garden ambience/birds, wind in foliage, grass footsteps, patio/stone footsteps, oak/wood footsteps, indoor room tone, distant clock/house ambience) MUST originate from real-world recording files in `assets/audio/`.
   - If a needed real recording is missing from `assets/audio/`, fetch clean CC0 / CC-BY / Public Domain recordings via official APIs (e.g., Wikimedia Commons API; NEVER scrape logins or bypass CAPTCHAs) and immediately append exact `Title | Author | License | Source URL | Local Path` to `assets/CREDITS.md`.

2. **Exact Timeline & Format Lock**:
   - Read `core/camera.json`, `core/events.json`, `core/layout.py`, `core/wind.py`, `audio/engine.py`, and `audio/check.py` before writing `audio/mix.py`.
   - `audio/mix.py` MUST be 100% deterministic and reproducible, outputting `audio/mix.wav` at exact `48000 Hz`, stereo (2 channels), duration matching `frames / fps` from `core/camera.json` (`15.000 s` for 450 frames @ 30 fps).

3. **Head-Tracked 3D Spatialization + Global Wind Sync**:
   - Outdoor point/bed sources (birds in hero tree, garden foliage breeze) MUST be placed in real 3D coordinates from `core/layout.py` and spatialized via `audio/engine.py` (`ListenerTrack.spatialize`) driven by `core/camera.json` head position & quaternion.
   - Foliage/wind layer gain MUST be modulated by `core/wind.py` so gusts match visual leaf sway.

4. **Physical Exterior-to-Interior Acoustic Occlusion**:
   - As the camera crosses the doorway threshold (`y = 0.0`, `threshold_in` in `core/events.json`), smoothly transition exterior ambience through `door_occlusion` (attenuating bright outdoor high frequencies naturally behind the house wall) while bringing up subtle real indoor room tone / faint clock tick inside the room.
   - Zero abrupt step-function gain jumps or audible clicks at the transition.

5. **Non-Repetitive Real Footsteps Synced `< 15 ms` to `core/events.json`**:
   - Slice multiple distinct real footstep transients per surface (`grass`, `patio`, `wood`) into `work/SOUND/slices_footsteps_*.json` (or verified slice ranges) with smooth micro-fades (`5–15 ms` attack/release).
   - **NEVER repeat the identical footstep slice twice in a row**; vary selection & subtle level (`±1.5 dB`) naturally.
   - Align every footstep peak within `< 15 ms` of its `core/events.json` timestamp and match the exact surface type under the walker's position.

---

## 3. Mandatory Blind Verification Gate (NEVER Skip)

Because you cannot listen to `audio/mix.wav`, you MUST verify BOTH quantitative loudness metrics AND the visual spectrogram:

1. **Run `audio/mix.py` then `audio/check.py` (MUST exit 0, `0 FAIL`)**:
   ```powershell
   .\venv\Scripts\python.exe audio\mix.py
   .\venv\Scripts\python.exe audio\check.py audio\mix.wav --spec audio\mix_spec.png
   ```
   **HARD PASS CRITERIA**:
   - Integrated Loudness: **`-16.0 ± 1.0 LUFS`**
   - True Peak (4x oversampled): **`<= -1.5 dBTP`**
   - Clipped samples: **`0`**
   - DC offset: **`< 0.002`**
   - No dead silence gaps (`RMS` stays alive throughout)

2. **MANDATORY VISUAL SPECTROGRAM INSPECTION**:
   - Open and visually inspect `audio/mix_spec.png` directly!
   - Verify visually:
     - Natural broadband outdoor birds/breeze energy up to `12–16 kHz` during exterior phase.
     - Distinct vertical transient footstep spikes aligned right onto the `events.json` beat markers.
     - Clear, smooth high-frequency roll-off at the doorway threshold (`threshold_in`) without sharp vertical click lines or periodic loop-seam bands.
     - Clean, quiet indoor room floor + subtle rhythmic clock ticks (if present) after entering.
   - If you spot any click line, clipping band, dead silence, or missing occlusion drop, fix `audio/mix.py`, re-run `audio/check.py`, and re-inspect `audio/mix_spec.png`.

---

## 4. Mandatory Completion Receipt

1. Update `board/status/SOUND.md` (≤ 25 lines: sources used, duration, LUFS, dBTP, clip count, spectrogram findings).
2. Mail Orchestrator:
   ```powershell
   .\venv\Scripts\python.exe tools\msg.py send SOUND MANAGER "SOUND published: audio/mix.wav 0 FAIL (<LUFS> LUFS, <dBTP> dBTP, 0 clips); mix_spec.png visually verified."
   ```
3. Return exact receipt: `AUDIO_FILE`, `LUFS`, `TRUE_PEAK_DBTP`, `CLIPS`, `ALL_REAL_RECORDINGS_LOGGED_IN_CREDITS` (`yes`), `SPECTROGRAM_INSPECTION` (exact path + 3 concrete observations).
