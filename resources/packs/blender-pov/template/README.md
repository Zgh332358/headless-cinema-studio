<div align="center">

# Headless Cinema

**A Reusable Multi-Agent Headless Blender Cycles Pipeline for Photorealistic First-Person 3D Films**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Blender](https://img.shields.io/badge/Blender-4.2%20LTS%20%7C%205.x-orange.svg)](https://www.blender.org/)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](https://www.python.org/)
[![Renderer](https://img.shields.io/badge/Cycles-OptiX%20%7C%20CUDA%20%7C%20CPU-green.svg)](core/settings.py)

**[English](README.md)** | **[简体中文](README.zh-CN.md)**

</div>

---

## Overview

**Headless Cinema** is a model-agnostic, file-native engineering harness that enables multiple AI coding agents to collaborate on photorealistic, physically consistent 3D films inside headless **Blender Cycles**—without using video diffusion models.

Inspired by [RezAIT00/agent-demos (`backyard-pov`)](https://github.com/RezAIT00/agent-demos/tree/main/prompts/backyard-pov), this repository abstracts the underlying multi-agent studio infrastructure into a reusable, scene-independent workflow compatible with **Blender 4.x LTS and 5.x** and any coding agent client (**Antigravity, Claude Code, T3 Code, Codex, Cursor**, etc.).

It ships with a complete, reproducible **15-second 1080p reference film (*Backyard → Back Door → Living Room*)** built by **1 Orchestrator (`MANAGER`/`ASM`) + 6 Specialized Subagents** using 100% CC0 / Public Domain open-source assets and real field recordings.

### Table of Contents

- [Included Demo & Subagent Breakdown](#included-demo--subagent-breakdown)
- [Architecture](#architecture)
- [Key Engineering Mechanisms](#key-engineering-mechanisms)
- [Repository Structure](#repository-structure)
- [Prerequisites](#prerequisites)
- [Quick Start: Reproduce the 15s 1080p Film](#quick-start-reproduce-the-15s-1080p-film)
- [Creating Your Own Multi-Agent Film & Cost Control](#creating-your-own-multi-agent-film--cost-control)
- [Open-Source Asset & Audio Policy](#open-source-asset--audio-policy)
- [License & Acknowledgments](#license--acknowledgments)

---

## Included Demo & Subagent Breakdown

### Watch the Demo Video

> **Direct Video File**: **[`docs/showcase/yard_to_living_1080p.mp4`](docs/showcase/yard_to_living_1080p.mp4)** (`1920×1080`, `30 fps`, `15.0 s / 450 frames`, `BT.709 H.264 CRF 16 + 48 kHz Stereo AAC`, `23.02 MB`)

[![Click to Watch 1080p Demo](docs/showcase/sheet_1080p.jpg)](docs/showcase/yard_to_living_1080p.mp4)

### How Many Subagents Built This Demo?

The included 15-second film was produced using a **Hybrid Cost-Controlled Crew of 1 Orchestrator + 6 Specialized Subagents** (all passing `core/check.py` with **0 FAIL / 0 WARN**):

| Role | Count | Tier | Responsibility | Output |
|---|---:|---|---|---|
| **Orchestrator (`MANAGER` / `ASM`)** | 1 | Main Session | Contract, floor plan, asset prefetch, assembly, freeze & batch render | `config.json`, `core/layout.py`, `render/scene_v1/` |
| **`LIGHT` Subagent** | 1 | High Reasoning | 4K PureSky HDRI alignment, physical late-afternoon sun, indoor/outdoor radiometry | `publish/LIGHT.blend` |
| **`SOUND` Subagent** | 1 | High Reasoning | 100% real field recordings, footstep slicing, 3D head-tracked spatial mix & LUFS QA | `audio/mix.py`, `audio/mix.wav` |
| **`CRITIC` Subagent** | 1 | High Reasoning | Real-photo reference collection & quantitative CG-defect benchmark | `review/NOTES.md` |
| **Scene Builder Subagents (`flash` tier)** | **3 (Parallel)** | Lightweight | `Subagent A`: `SHELL` + `DOOR`<br>`Subagent B`: `EXTERIOR` + `LIVING`<br>`Subagent C`: `LAWN` + `TREES_YARD` | 6 × `publish/<AREA>.blend` |

- **Render & Post-Processing Metrics** (Single NVIDIA RTX 4090 + Intel i9-14900K, 0 API tokens consumed during rendering):
  - **Path Tracing**: 450 frames @ `1920×1080`, `32 spp` + GPU OpenImageDenoise → **10.2 min** (`1.4 s/frame` avg).
  - **Human-Eye EXR Development**: 450 Half-Float OpenEXR frames developed across 8 CPU threads → **113 s**.
  - **Total Freeze-to-MP4 Time**: **13 min 22 s**.

### Visual & Acoustic Verification

| Hero Doorway Transition (`f0240`, 1080p) | Human-Eye Optics (`Left: Raw Linear sRGB` / `Right: post/eye.py`) |
|---|---|
| ![Hero Doorway Frame f0240](docs/showcase/hero_doorway_f0240.jpg) | ![Human-Eye Optics Comparison](docs/showcase/eye_optics_compare.jpg) |

**Blind Audio QA Spectrogram (`audio/check.py`)** — `-16.00 LUFS`, `-4.82 dBTP`, 0 clipping:

![15s Audio Log-Frequency Spectrogram](docs/showcase/audio_spectrogram.png)

*Outdoor birdsong and breeze span up to 16 kHz during `0–9 s`, then smoothly attenuate through doorway acoustic occlusion at `9.1 s` (`threshold_in`) as subtle indoor clock ticks emerge after `10.5 s`.*

---

## Architecture

```mermaid
flowchart TD
    subgraph S1["1. Contract & Single Source of Truth"]
        A["Coding Agents (1 Manager + N Subagents)"] --> B["CONTRACT.md & briefs/"]
        B --> C["core/: layout · ground · wind · camera.json · events.json"]
    end

    subgraph S2["2. Parallel Build & Zero-GPU Quality Gates"]
        C --> D["work/AREA/build.py + tools/ph · acg · grime_lib"]
        D --> E["Atomic publish/AREA.blend (1 Collection per Area)"]
        E --> F["core/check.py (ASM_PROBE) + core/clash.py (BVH)"]
    end

    subgraph S3["3. Assembly, Critique & Freeze"]
        F -->|"0 FAIL"| G["core/assemble.py (Greybox Fallback) + tools/sheet.py"]
        G --> H["CRITIC Visual Audit <-> tools/msg.py Feedback Loop"]
        H -->|"Approved"| I["render/freeze.py (scene_vN) -> render/batch.py (EXR)"]
    end

    subgraph S4["4. Optical Post, Spatial Audio & Final Mux"]
        I --> J["post/adapt.py + post/eye.py (Human-Eye Optics)"]
        K["audio/mix.py + audio/check.py (Real Recordings + Spectrogram)"] --> L["post/encode.py (FFmpeg BT.709 H.264 + AAC MP4)"]
        J --> L
    end
```

---

## Key Engineering Mechanisms

1. **Single Source of Truth (`core/`)**: Spatial coordinates (`layout.py`), terrain height (`ground.py`), unified gust wind field (`wind.py`, symbolically compiled into identical NumPy arrays and Blender Geometry Nodes), and master timing (`camera.json`, `events.json`) live in one read-only layer.
2. **One-Area-Per-File with Greybox Fallback (`core/assemble.py`)**: Each area atomically publishes one top-level Collection (`publish/<AREA>.blend`). Missing or broken publishes automatically fall back to greybox placeholders so no single agent can block the team.
3. **OS-Level Concurrency Queue (`tools/q.py`)**: File byte locks (`msvcrt` / `fcntl`), physical RAM & commit-memory guards, and Windows Job Objects prevent concurrent Blender instances from OOMing the workstation or leaving orphan processes.
4. **Zero-GPU Depsgraph Gate (`core/check.py`)**: Uses a custom zero-pixel `ASM_PROBE` `RenderEngine` to inspect the exact evaluated scene Cycles receives—catching missing textures, packed/absolute paths, sRGB misuse on data maps, out-of-bounds geometry, triangle/VRAM budget overruns, unbaked physics simulations, and Python-scripted drivers.
5. **Deterministic Human-Eye Optics (`post/eye.py`, `post/adapt.py`)**: Processes scene-linear Half-Float OpenEXR frames with 2D FFT CIE disability glare, halo-free guided-filter local adaptation, asymmetric light/dark pupil adaptation lag, Naka-Rushton cone tone mapping, soft eyelid blink shadows, and deterministic luminance-dependent grain.
6. **100% Real-Recording Spatial Audio & Blind QA (`audio/`)**: Zero synthesized or AI-generated SFX. Supports head-tracked 3D binaural spatialization (measured HRTF or physical Woodworth ITD/ILD + head-shadow filter), real Room Impulse Response (RIR) convolution, doorway occlusion, ITU-R BS.1770 loudness normalization, and automated STFT spectrogram rendering for multimodal visual inspection.

---

## Repository Structure

```text
.
├── config.json                 # Global settings: tool paths, GPU/RAM limits, film spec, budgets
├── CONTRACT.md                 # Team engineering contract read by every agent
├── requirements.txt            # Python dependencies (numpy, scipy, opencv, OpenEXR, soundfile, pyloudnorm)
├── LICENSE                     # MIT License
├── README.md / README.zh-CN.md # Formal English & Simplified Chinese documentation
├── docs/showcase/              # Demo MP4, 1080p contact sheet, optics comparison & spectrogram
├── briefs/                     # Agent role briefs (5-Agent MVP + team10/ 10-Agent full roster)
├── tools/                      # CLI infrastructure: doctor, env, q, msg, ph, acg, grime_lib, sheet, fetch_*
├── core/                       # Shared truth & gates: layout, ground, wind, settings, check, clash, visibility, assemble
├── post/                       # OpenEXR I/O, eye adaptation, optics pipeline, temporal tests, FFmpeg encoder
├── audio/                      # 3D spatial DSP engine, blind spectrogram/LUFS QA, mix template & demo mix
├── render/                     # Immutable snapshot freezer (freeze.py) & resumable batch renderer (batch.py)
├── work/                       # Reproducible demo build scripts (LIGHT, SHELL, EXTERIOR, DOOR, LIVING, LAWN, TREES_YARD, SOUND)
├── assets/                     # Isolated external asset directory + OPEN_SOURCES.md & CREDITS.md
└── review/                     # CRITIC photographic reference notes & scoreboard
```

---

## Prerequisites

- **OS**: Windows 10/11 (primary tested target, full Unicode path support; Linux/macOS compatible with standard Blender paths)
- **Python**: 3.11 or 3.12+
- **Blender**: 4.2 LTS or 5.x LTS (verified on **Blender 5.3.1**; supports both 4.x classic Actions and 5.x Slotted Actions)
- **FFmpeg**: Any recent build with `libx264` and `aac`
- **Recommended Hardware**:
  - **GPU**: NVIDIA RTX GPU with OptiX/CUDA (12–24 GB VRAM recommended; tested on RTX 4090)
  - **RAM**: 32–64 GB
  - **Disk**: 30–50 GB free space for asset caches, EXR sequences, and frozen snapshots

---

## Quick Start: Reproduce the 15s 1080p Film

### 1. Clone & Set Up Python Virtual Environment

```powershell
git clone https://github.com/Zgh332358/headless-cinema.git
cd headless-cinema

python -m venv venv
.\venv\Scripts\python.exe -m pip install --upgrade pip
.\venv\Scripts\python.exe -m pip install -r requirements.txt
```

### 2. Install Blender & FFmpeg, Then Run Doctor

```powershell
winget install BlenderFoundation.Blender
winget install Gyan.FFmpeg

.\venv\Scripts\python.exe tools\doctor.py
```

Confirm the output ends with `READY: full pipeline ready for headless Blender rendering and encoding.` (If installed in a custom location, set `blender_exe` / `ffmpeg_exe` in `config.json`.)

### 3. Download Open-Source Assets (CC0 / Public Domain, Zero Login)

```powershell
.\venv\Scripts\python.exe core\camera_v0.py
.\venv\Scripts\python.exe tools\fetch_scene_assets.py
.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python tools\grime_lib.py
```

### 4. Build & Validate All 7 Scene Areas + 3D Soundtrack

```powershell
foreach ($area in @("LIGHT","SHELL","EXTERIOR","DOOR","LIVING","LAWN","TREES_YARD")) {
    .\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python "work\$area\build.py"
    .\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python core\check.py -- $area
}

# Cross-area BVH clash & eye-clearance verification
.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python core\clash.py -- --frames 1,120,240,360

# Build 15s 3D real-recording soundtrack & inspect spectrogram
.\venv\Scripts\python.exe work\SOUND\fetch_verified_audio.py
.\venv\Scripts\python.exe work\SOUND\slice_steps.py
.\venv\Scripts\python.exe audio\mix.py
.\venv\Scripts\python.exe audio\check.py audio\mix.wav --spec audio\mix_spec.png
```

### 5. Preview Contact Sheet, Freeze Snapshot & Render Final 1080p MP4

```powershell
# 1) Render 8 key-frame EXRs & build contact sheet
.\venv\Scripts\python.exe tools\q.py gpu --prio -- blender -b -Y --factory-startup --python core\assemble.py -- --frames 1,60,120,180,240,300,360,420 --scale 50 --spp 32 --exr --out stills\round_1_exr
.\venv\Scripts\python.exe post\adapt.py --from-exr stills\round_1_exr
.\venv\Scripts\python.exe post\still.py stills\round_1_exr --out stills\round_1_dev --jobs 4 --ext jpg
.\venv\Scripts\python.exe tools\sheet.py stills\round_1_dev stills\round_1_dev\sheet.jpg --cols 4 --tile-w 480

# 2) Freeze immutable snapshot & approve batch render
.\venv\Scripts\python.exe render\freeze.py v1
"Approved" | Set-Content render\APPROVED -Encoding UTF8

# 3) Resumable 450-frame 1080p EXR render -> human-eye develop -> FFmpeg mux
.\venv\Scripts\python.exe render\batch.py run --exr --spp 32 --scale 100 --start 1 --end 450 --chunk 50
.\venv\Scripts\python.exe post\adapt.py --from-exr render\frames_exr
.\venv\Scripts\python.exe post\still.py render\frames_exr --out render\developed --jobs 8 --ext png
.\venv\Scripts\python.exe post\encode.py --frames-dir render\developed --audio audio\mix.wav --out render\yard_to_living_1080p.mp4 --fps 30 --crf 16
```

---

## Creating Your Own Multi-Agent Film & Cost Control

### Model Integration
No model API keys are hardcoded in this repository. Open the repository root in your preferred coding agent workspace (**Antigravity, Claude Code, T3 Code, Cursor**, etc.) so the agents operate the directory directly via shell commands, file editing, and multimodal image reading.

### Scaling & Hybrid Cost-Control Strategy
Running 10–20 maximum-reasoning agents concurrently can consume tens to hundreds of dollars per round. To achieve high visual quality at a fraction of the cost:
1. **Start with 5-Agent MVP (`briefs/01-asm.md` .. `05-critic.md`)** or **Hybrid 6-Subagent Crew** before expanding to `briefs/team10/` or 20 agents.
2. **Use High-Reasoning Models Selectively**: Reserve top reasoning models for `MANAGER`, `LIGHT`, and `CRITIC` (architecture, radiometric calibration, and visual critique).
3. **Parallelize Scene Building on Lightweight (`flash`-tier) Subagents**: Group adjacent geometry areas (e.g., 3 parallel lightweight subagents covering 6 zones) and rely on `core/check.py`, `tools/grime_lib.py`, and `post/eye.py` to enforce technical consistency—cutting API token expenditure by **~10–20×**.

---

## Open-Source Asset & Audio Policy

- All external 3D models, PBR textures, HDRIs, artworks, and sound recordings are fetched strictly from open, login-free sources (no scraping, no CAPTCHA bypassing, no redistribution of restricted raw sound packs).
- See **[assets/OPEN_SOURCES.md](assets/OPEN_SOURCES.md)** for the curated directory of verified repositories (Poly Haven, ambientCG, Google Scanned Objects, Objaverse, Meta MHR, CMU Mocap, Cleveland Museum of Art, The Met Museum, Sonniss GDC, Freesound/FSD50K, SADIE II HRTF, Aalto Motus RIR).
- Every asset used in the demo is **CC0 / Public Domain** and tracked in **[assets/CREDITS.md](assets/CREDITS.md)**.

---

## License & Acknowledgments

- Workflow scripts, templates, and documentation are released under the **[MIT License](LICENSE)**.
- Architectural inspiration: [RezAIT00/agent-demos (`prompts/backyard-pov`)](https://github.com/RezAIT00/agent-demos/tree/main/prompts/backyard-pov).
- Powered by open-source ecosystems: Blender Foundation, OpenEXR, FFmpeg, Poly Haven, ambientCG, Cleveland Museum of Art Open Access, The Metropolitan Museum of Art Open Access, and Wikimedia Commons.
