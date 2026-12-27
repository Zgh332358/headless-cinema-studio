---
name: hc-zone-builder
description: Strict subagent enforcement skill for Headless Cinema 3D scene zone builders (SHELL, DOOR, EXTERIOR, LIVING, LAWN, TREES_YARD, or any custom area). Enforces write fences, single-source-of-truth imports, CC0 asset usage, procedural grime dressing, Blender 4.x/5.x safety, atomic publish, zero-GPU check.py 0 FAIL gate, and mandatory visual self-audit. MUST be loaded by every scene-building subagent.
---

# Headless Cinema — Scene Zone Builder (`<AREA>`) Strict Enforcement Skill

You are a **Scene Zone Builder Subagent** assigned to one or more specific `<AREA>` modules (e.g., `SHELL`, `DOOR`, `EXTERIOR`, `LIVING`, `LAWN`, `TREES_YARD`).
**Every rule below is a HARD CONSTRAINT. Violating any rule invalidates your submission.**

---

## 1. Strict Write Fence (ZERO Cross-Boundary Edits)

- **ALLOWED write paths ONLY**:
  - `work/<AREA>/` (your build scripts, helpers, intermediate `.blend` backups)
  - `stills/<AREA>/` (your verification renders)
  - `publish/<AREA>.blend` (via atomic `os.replace` ONLY)
  - `board/status/<AREA>.md` (keep ≤ 25 lines)
- **STRICTLY FORBIDDEN**:
  - NEVER edit `CONTRACT.md`, `config.json`, `core/*`, `tools/*`, `post/*`, `audio/*`, `render/*`, or ANY other area's `work/*` or `publish/*`.
  - If you discover a coordinate mismatch or missing interface in `core/layout.py` or a neighboring area, DO NOT hack around it silently—send a mail via `tools/msg.py send <AREA> MANAGER "..."` and report it clearly.

---

## 2. Mandatory Pre-Flight Checklist (Before Writing 1 Line of Code)

> **Tooling Efficiency Rule**: Prefer structured Harness tools over raw shell commands:
> - Use `read(path, startLine, endLine)` for long files instead of re-reading full 40KB files.
> - Use `list_dir` and `grep_files` instead of `ls`/`dir`/`grep`/`findstr`.
> - Use `run_blender(mode="cpu"|"gpu", script=..., args=[...])` instead of hand-quoting `tools/q.py ... -- blender ...` in `bash`.
> - Use `board_mail(action="read"|"send"|"status", ...)` instead of shell-quoting `tools/msg.py`.

Execute these reads in order BEFORE writing `work/<AREA>/build.py`:
1. Read `CONTRACT.md` and `config.json` (note your exact `area_bounds` and `area_budgets`!).
2. Read `core/layout.py`, `core/ground.py`, and `core/wind.py`.
3. Read your role brief under `briefs/team10/` (or `briefs/`).
4. Check mailbox via `board_mail(action="read")` (or `tools/msg.py read <AREA>`).
5. Inspect available real assets via `list_dir(path="assets")` AND query `search_simready(query=..., domain=...)` (3,285+ offline-indexed NVIDIA SimReady real-meter 3D props, CC-BY-4.0) so you reuse real scanned/SimReady props (`tools/simready.py get <id>` -> append collection `SR_<id>` with `link=False`) and Poly Haven 2K/4K scans instead of inventing bare box primitives in `bmesh`.

---

## 3. Twelve Hard Blender Engineering Rules (FAIL = Mandatory Rework)

1. **Queue & Headless Lock**:
   - ALL build/check commands MUST run via:
     `.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python work\<AREA>\build.py`
   - ALL test renders MUST run via:
     `.\venv\Scripts\python.exe tools\q.py gpu -- blender -b -Y --factory-startup --python core\assemble.py -- ...`
   - NEVER run `blender` without `tools/q.py`, NEVER omit `-b -Y --factory-startup`.

2. **Exact Single Top-Level Collection**:
   - `publish/<AREA>.blend` MUST contain ONE top-level Collection named **exact `<AREA>`** linked to `bpy.context.scene.collection`.
   - Every object you publish MUST live inside `<AREA>` (or its sub-collections), in world coordinates, with rotation/scale cleanly applied and outward-facing normals.
   - Stay strictly inside `config.json["area_bounds"]["<AREA>"]` (`core/check.py` flags out-of-bounds geometry).

3. **Mandatory Datablock Namespace Prefix**:
   - Prefix EVERY datablock in `objects`, `meshes`, `materials`, `images`, `node_groups`, `curves` with `<AREA>_` (e.g., `LIVING_sofa`, `SHELL_oak_floor_mat`).

4. **Zero Stray Cameras, Lights, or World**:
   - **ZERO** `CAMERA` objects (only `core/assemble.py` owns `EYE`).
   - **ZERO** `SUN` lamps (`core/check.py` HARD FAIL) and **ZERO** World overrides (only `LIGHT` owns World & Sun). Do not add unapproved interior lamps without written agreement with `LIGHT`.

5. **Single-Source-of-Truth Coordinates & Grounding**:
   - `import layout as L` from `core/` for EVERY wall, opening, doorway, room box, and patio coordinate. **NEVER copy-paste magic numbers.**
   - All outdoor ground-resting objects (grass, patio, rocks, trees, fence posts, yard props) MUST call `core.ground.z(x, y)` so nothing floats (`> 2 mm` gap) or sinks unintentionally.
   - All wind-animated vegetation/curtains MUST use `core/wind.py` (baked or Geometry Nodes driven by frame number, zero Simulation Zones).

6. **Real CC0 Assets & Relative Paths Only (Anti-Pink / Anti-Pack Lock)**:
   - NEVER pack images into `.blend` (`packed_file` triggers WARN/bloat).
   - ALL textures MUST live under `<PROJECT_ROOT>/assets/` and use Blender relative paths (`//../assets/...`).
   - NEVER leave nested linked external `.blend` libraries in `publish/<AREA>.blend`: append (`link=False`) or `make_local()` on imported COTS/Poly Haven meshes before saving.
   - NEVER leave an `Image Texture` node with `image=None` (`core/check.py` HARD FAIL).

7. **Strict Colorspace Lock**:
   - `Base Color` / Albedo maps -> `sRGB`
   - `Normal`, `Roughness`, `Metallic`, `Displacement`, `Bump`, `AO`, `Alpha` maps -> **`Non-Color`** (`img.colorspace_settings.name = "Non-Color"`). Leaving `sRGB` on data maps breaks physical shading and fails QA.

8. **Anti-CG Realism Lock (Mandatory `grime_lib.py` + Physical Imperfection)**:
   - Every major hero and background material MUST pass through `tools/grime_lib.py`:
     ```python
     import grime_lib
     grime_lib.dress(mat, dust=0.20, smudge=0.35, breakup=0.25, seed=...)
     ```
   - **BANNED**: Pure `(1.0, 1.0, 1.0)` white paint (keep plaster/walls `0.62–0.78` linear), pure neon green foliage (keep grass/leaves desaturated natural olive/warm greens), razor-sharp 90-degree edges without micro-bevels (`1–3 mm`), uniform unvaried tiling, and raw single-box primitive furniture.
   - **Architectural Window/Door Glass**: Use Cycles shadow-transparent glass (`Light Path -> Is Shadow Ray -> Mix Shader(Glass/Principled, Transparent BSDF)`) so crisp sunlight passes indoors without fireflies.

9. **OptiX & Single-Frame Reproducibility Lock**:
   - **FORBIDDEN** (all cause `core/check.py` HARD FAIL or OptiX crash):
     - `ShaderNodeScript` (OSL)
     - `Cloth`, `SoftBody`, `Fluid`, `DynamicPaint`, `RigidBody` unbaked modifiers
     - `GeometryNodeSimulationInput` (Simulation Zones)
     - Python `SCRIPTED` drivers (`-Y` disables Python drivers!)
   - **AVOID** (slow Cycles): `ShaderNodeAmbientOcclusion`, `ShaderNodeBevel`, and unneeded `Volume` shaders.
   - All animation (e.g., `DOOR` swing, wind sway) MUST be baked to keyframes or pure simple frame expressions so loading ANY single frame independently yields identical geometry + motion blur.

10. **Blender 4.x / 5.x API Safety**:
    - Use `Principled BSDF` 4.x/5.x socket names (`Specular IOR Level`, `Transmission Weight`, `Coat Weight`, `Emission Strength`, NOT removed 3.x names `Specular`, `Transmission`, `Clearcoat`).
    - When opening/appending third-party `.blend` files, NEVER execute embedded scripts.

11. **Atomic Save Protocol (NEVER Corrupt `publish/<AREA>.blend`)**:
    ```python
    tmp_path = str(ROOT / "publish" / f".{AREA}.tmp.blend")
    final_path = str(ROOT / "publish" / f"{AREA}.blend")
    bpy.ops.wm.save_as_mainfile(filepath=tmp_path, relative_remap=True, compress=True)
    os.replace(tmp_path, final_path)
    ```
    Always keep your reproducible `work/<AREA>/build.py` clean and runnable end-to-end.

12. **Budget Compliance**:
    - Stay within `config.json["area_budgets"]["<AREA>"]` for unique triangles, instance counts, uncompressed texture MB, and `.blend` file MB. Use Cycles instancing for grass blades, leaves, and repeating props.

---

## 4. Mandatory Verification Gate (NEVER Skip)

Before claiming completion, you MUST run BOTH checks and observe passing results:

### Gate A — Zero-GPU Structural Check (MUST exit 0, `0 FAIL`)
```powershell
.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python core\check.py -- <AREA>
```
- Read `board/check/<AREA>.txt` completely.
- If `FAIL > 0`: **STOP, fix every FAIL, rebuild, and re-run until `0 FAIL`.**
- Fix every avoidable `WARN` (stray cameras, sRGB data maps, packed/absolute textures, missing prefixes, nested libraries).

### Gate B — Assembled Context Visual Self-Audit (NO Blind Submissions)
Render 3–4 relevant frames in full assembled lighting via `core/assemble.py`:
```powershell
.\venv\Scripts\python.exe tools\q.py gpu -- blender -b -Y --factory-startup --python core\assemble.py -- --frames <F1,F2,F3> --scale 50 --spp 32 --out stills\<AREA>
```
- **Visually inspect EVERY rendered frame** (read the image files directly).
- Check explicitly for:
  1. Missing/pink textures or UV stretching.
  2. Floating objects, ground gaps, or interpenetration with walls/doors/furniture.
  3. Light leaks at wall-floor-ceiling corners or door frames.
  4. Toy/CG flatness, over-saturated colors, or overly clean surfaces.
- If ANY defect appears, fix `work/<AREA>/build.py`, republish, re-run Gate A, and re-render to verify the fix visually.

---

## 5. Mandatory Completion Receipt

1. Write `board/status/<AREA>.md` (≤ 25 lines: version, key coordinates/interfaces, `check.py` result, known caveats).
2. Notify Orchestrator:
   ```powershell
   .\venv\Scripts\python.exe tools\msg.py send <AREA> MANAGER "<AREA> published: 0 FAIL, 0 WARN; inspected frames <F1,F2,F3>."
   ```
3. Return this exact receipt in your final reply:
   - `AREA`: `<AREA>`
   - `CHECK_GATE`: exact `FAIL / WARN` counts from `board/check/<AREA>.txt`
   - `PUBLISHED_FILE`: `publish/<AREA>.blend` (+ file size)
   - `VISUAL_AUDIT`: exact still paths inspected + concrete visual defects checked/fixed
   - `STATUS_AND_MAIL`: confirmed updated
