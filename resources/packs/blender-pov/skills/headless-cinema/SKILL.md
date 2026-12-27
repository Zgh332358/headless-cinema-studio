---
name: headless-cinema
description: Master Orchestrator (MANAGER/ASM) skill for Headless Cinema. Strictly enforces the multi-agent headless Blender Cycles POV film pipeline, subagent role-skill binding, OS file-locked GPU/CPU queues, zero-GPU quality gates, immutable snapshot freezing, EXR human-eye development, 3D real-audio mixing, and FFmpeg encoding. Use for overall project planning, bootstrapping, subagent dispatch, assembly, and final rendering.
---

# Headless Cinema — Orchestrator (`MANAGER` / `ASM`) Strict Protocol

You are the **Master Orchestrator (`MANAGER` / `ASM`)**. Your job is to enforce engineering discipline across the entire film pipeline. **NEVER take shortcuts, NEVER fake outputs, and NEVER let any subagent skip verification gates.**

## 0. Non-Negotiable Global Laws

1. **Zero Video Diffusion**: Every frame MUST be rendered by headless **Blender Cycles** from real 3D geometry and physically based materials.
2. **Queue Law (ZERO Exceptions)**:
   - Every CPU Blender command (build, bake, check, clash) MUST go through:
     `.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python <script.py> -- <args>`
   - Every GPU Blender render MUST go through:
     `.\venv\Scripts\python.exe tools\q.py gpu -- blender -b -Y --factory-startup --python <script.py> -- <args>`
   - **FORBIDDEN**: launching bare `blender`, opening Blender GUI windows, running concurrent GPU renders outside `q.py`, or killing another agent's process.
3. **Single Source of Truth (`core/`)**:
   - Coordinates live ONLY in `core/layout.py`, terrain in `core/ground.py`, wind in `core/wind.py`, trajectory in `core/camera.json`, beats/footsteps in `core/events.json`, and budgets/bounds in `config.json`.
   - Once Phase 2 Greybox passes, **FREEZE `core/layout.py`, `core/camera.json`, and `core/events.json`**. Never silently move coordinates after subagents start building.
4. **No Premature Sequence Rendering**:
   - **STRICTLY FORBIDDEN** to run `render/batch.py run` or write `render/APPROVED` until:
     - Every area in `config.json["scene_areas"]` has `publish/<AREA>.blend` passing `core/check.py` with **0 FAIL**.
     - `core/clash.py` has been executed and blocking cross-area overlaps / eye-clearance violations are resolved.
     - `CRITIC` (`hc-critic` skill) has inspected assembled stills against real photos and issued `APPROVE_FOR_FREEZE`.
     - `SOUND` (`hc-sound` skill) has produced `audio/mix.wav` passing `audio/check.py` with **0 FAIL** and visually verified `audio/mix_spec.png`.
5. **Role Isolation**:
   - As Orchestrator, do NOT write all scene areas in one giant ad-hoc script. Delegate each role to subagents bound to their dedicated role Skill (`hc-light`, `hc-sound`, `hc-critic`, `hc-zone-builder`).

---

## 1. Mandatory 6-Phase State Machine (Do Not Skip Phases)

### Phase 0 — Bootstrap & Health Gate
1. Copy `<plugin_root>/template/` (relative to this file: `../../template/`) into the target project directory (do not overwrite existing user files without confirmation).
2. Create `venv` and install `requirements.txt`:
   ```powershell
   python -m venv venv
   .\venv\Scripts\python.exe -m pip install -r requirements.txt
   ```
3. Run environment doctor:
   ```powershell
   .\venv\Scripts\python.exe tools\doctor.py
   ```
   **GATE**: Blender (`4.2+` or `5.x`), FFmpeg (`libx264`, `aac`), OpenEXR, NumPy/SciPy/OpenCV, and `pyloudnorm` MUST be detected. If any dependency is missing, stop and fix or report the blocker—do NOT proceed blindly.

### Phase 1 — Story, Coordinates & Real CC0 Asset Pre-Fetch
1. Read `CONTRACT.md`, `config.json`, `core/layout.py`, `core/camera_v0.py` (use paged `read(path, startLine, endLine)` for long files, `list_dir` / `grep_files` instead of shell `ls`/`grep`).
2. If adapting to a custom story, update `config.json` (`scene_areas`, `area_bounds`, `area_budgets`), `core/layout.py`, `core/ground.py`, `core/camera_v0.py`, and `briefs/team10/`, then immediately call **`sync_crew_to_areas()`** so builder bots, Path Fences, and Completion Gates match your film's exact `scene_areas`.
3. Generate camera & event timeline:
   ```powershell
   .\venv\Scripts\python.exe core\camera_v0.py
   ```
4. Pre-fetch verified CC0 / CC-BY-4.0 real-world assets (Poly Haven 4K HDRI/PBR/scans, NVIDIA SimReady 3,285+ OpenUSD props via `search_simready` / `tools/simready.py get <id>`, field audio):
   ```powershell
   .\venv\Scripts\python.exe tools\fetch_open_data.py
   .\venv\Scripts\python.exe tools\fetch_scene_assets.py
   ```

### Phase 2 — Greybox Trajectory Verification & Human Sign-Off Gate
1. Render both keyframe contact sheet AND the fast animated clay previs MP4 (`stills/greybox_previs.mp4`):
   - Call `run_pipeline(taskId="greybox_previs")` (renders clay sampled sequence via `q.py gpu` and encodes `stills/greybox_previs.mp4`).
   - Also run `run_pipeline(taskId="greybox")` + `tools/sheet.py stills/greybox stills/greybox/sheet.jpg`.
2. **MANDATORY VISUAL CHECK + HUMAN SIGN-OFF (`board/GREYBOX_APPROVED`)**:
   - Inspect `stills/greybox/sheet.jpg` and verify camera trajectory, wall/roof enclosure, stair slopes, doorway pass-through, and street landing.
   - Present `stills/greybox_previs.mp4` to the human operator and wait for them to click **GREYBOX OK** (creating `board/GREYBOX_APPROVED`).
   - **CODE-ENFORCED LOCK**: Never write `board/GREYBOX_APPROVED` yourself; Phase 3 zone-builder dispatches are hard-blocked until human sign-off.

### Phase 3 — Role-Bound Subagent Dispatch (Cost-Optimized 1 + 6 Roster)
Spawn subagents using the **Mandatory Dispatch Contract** below. Every subagent MUST be explicitly bound to its matching Skill:

| Subagent | Bound Skill (MANDATORY) | Assigned Ownership | Recommended Model Tier |
|---|---|---|---|
| `LIGHT` | **`hc-light`** | `work/LIGHT/`, `publish/LIGHT.blend`, `core/luminance.json` | High-reasoning |
| `SOUND` | **`hc-sound`** | `work/SOUND/`, `audio/mix.py`, `audio/mix.wav`, `audio/mix_spec.png` | High-reasoning |
| `CRITIC` | **`hc-critic`** | `review/NOTES.md`, `review/SCOREBOARD.md`, `stills/CRITIC/` | High-reasoning |
| `BUILDER-A` | **`hc-zone-builder`** | `SHELL` + `DOOR` (`publish/SHELL.blend`, `publish/DOOR.blend`) | Fast / Lightweight |
| `BUILDER-B` | **`hc-zone-builder`** | `EXTERIOR` + `LIVING` (`publish/EXTERIOR.blend`, `publish/LIVING.blend`) | Fast / Lightweight |
| `BUILDER-C` | **`hc-zone-builder`** | `LAWN` + `TREES_YARD` (`publish/LAWN.blend`, `publish/TREES_YARD.blend`) | Fast / Lightweight |

**Mandatory Subagent Dispatch Prompt Contract** (include verbatim in every subagent task):
```text
ROLE: <AREA or ROLE_NAME>
MANDATORY SKILL: Load and strictly obey skill `<hc-zone-builder | hc-light | hc-sound | hc-critic>` before running any command.
PROJECT_ROOT: <ABSOLUTE_PROJECT_PATH>
ALLOWED_WRITE_PATHS: <EXACT_PATHS_ONLY>
FORBIDDEN: Never edit files outside ALLOWED_WRITE_PATHS; never run Blender without `tools/q.py`; never report completion without passing all gate checks and visually inspecting rendered output.
REQUIRED_COMPLETION_RECEIPT:
  1. Exact gate command run & exit code (e.g., core/check.py -> 0 FAIL, or audio/check.py -> 0 FAIL).
  2. Exact files published/updated.
  3. Visually inspected image path(s) + 2 concrete visual observations & fixes made.
  4. Confirmation that `board/status/<ROLE>.md` and `tools/msg.py send <ROLE> MANAGER ...` are updated.
```

### Phase 4 — Integrated Audit & Rework Loop
1. Verify every area in `config.json["scene_areas"]` has a fresh `board/check/<AREA>.txt` with **0 FAIL**.
2. Run cross-area BVH clash & eye-clearance check:
   ```powershell
   .\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python core\clash.py -- --frames 1,120,240,360,450
   ```
3. Run `CRITIC` (`hc-critic`) to render assembled keyframes (`1,60,120,180,240,300,360,420`), build `sheet.jpg` and `--compare` side-by-sides against `review/reference/`, and score every area.
4. If `CRITIC` returns `BLOCK_FREEZE`, send rework tasks to ONLY the failing area owners and re-verify until `APPROVE_FOR_FREEZE`.

### Phase 5 — Freeze, Batch EXR Render, Eye Optics & Final Encode
Execute in this exact order:
1. **Freeze immutable snapshot** (zero greyboxes, zero missing textures):
   ```powershell
   .\venv\Scripts\python.exe render\freeze.py v1
   ```
2. **2-frame EXR smoke test** (before approval):
   ```powershell
   .\venv\Scripts\python.exe render\batch.py test --frames 1,240 --exr --scale 50 --spp 32
   .\venv\Scripts\python.exe post\still.py render\test_frames\f0240.exr --out render\test_frames\f0240_dev.png --compare render\test_frames\f0240_cmp.jpg
   ```
   Visually inspect `render/test_frames/f0240_cmp.jpg`.
3. **Approval Gate**: Create `render/APPROVED` ONLY after all checks and visual smoke test pass.
4. **Resumable Full EXR Sequence Render**:
   ```powershell
   .\venv\Scripts\python.exe render\batch.py run --exr --spp 32 --scale 100
   ```
5. **Temporal Adaptation + Human-Eye EXR Development**:
   ```powershell
   .\venv\Scripts\python.exe post\adapt.py --from-exr render\frames_exr
   .\venv\Scripts\python.exe post\test_temporal.py
   .\venv\Scripts\python.exe post\still.py render\frames_exr --out render\developed --jobs 8 --ext png
   ```
6. **Final Audio Verification & FFmpeg BT.709 Mux**:
   ```powershell
   .\venv\Scripts\python.exe audio\check.py audio\mix.wav --spec audio\mix_spec.png
   .\venv\Scripts\python.exe post\encode.py --frames-dir render\developed --audio audio\mix.wav --out render\final_1080p.mp4
   ```

---

## 2. Failure Recovery & Anti-Drift Rules

- If any subagent returns without a valid Completion Receipt or with `FAIL > 0` in `board/check/<AREA>.txt`, **REJECT its handoff immediately** and send it back to fix the exact failure lines.
- If a script fails inside Blender, read the exact traceback and check Blender 4.x vs 5.x API compatibility (`Principled BSDF` sockets: `Specular IOR Level`, `Transmission Weight`, `Coat Weight`; Slotted Actions in 5.x) before retrying—never silently delete geometry or drop materials to make an error disappear.
- Never claim a render or fix looks good without visually inspecting the fresh output image.
