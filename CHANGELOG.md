# Changelog · 更新日志

All notable changes to **Headless Cinema Studio** are documented in this file.
本项目的重要功能演进、修复与架构变更均记录于此。

---

## [0.3.2] — 2026-12-28

### Added · 新增功能

- **macOS Apple Silicon (`aarch64.dmg`) Full Support & Dual-OS CI Release / macOS Apple Silicon 完整支持与双平台自动发版** (`d616eff`..`29765af`)
  - Added macOS auto-discovery for `/Applications/Blender*.app/Contents/MacOS/Blender` and Homebrew `/opt/homebrew/bin/ffmpeg` (`tools/env.py`, `tools/doctor.py`) plus Finder-launch `PATH` injection (`apps/desktop/src-tauri/src/host.rs`) and macOS Dock `RunEvent::Reopen` window restore (`lib.rs`).
  - Generated full high-DPI multi-platform desktop icon suite including 230 KB `icon.icns` and `128x128@2x.png` from `docs/images/logo.svg`, and configured `bundle.macOS.minimumSystemVersion = "12.0"` in `tauri.conf.json`.
  - Added Apple Silicon unified-memory & Metal GPU resilience: `q.py` `vm_stat` available RAM parser, total-RAM scaled memory floor (prevents 8–16 GB MacBook deadlocks), POSIX `start_new_session` + `os.killpg` timeout cleanup, cross-platform `.slots/<kind><N>.pid` lock liveness (`project-state.ts`), `system_profiler SPDisplaysDataType` Metal GPU telemetry, Cycles `METAL` default with `Paravirtual` VM hang guard and `<=18 GB` Mac `use_persistent_data=False` / `chunk=16` defaults (`core/settings.py`, `render/batch.py`), plus POSIX agent prompt injection (`roles.ts`).
  - Added `.github/workflows/release.yml` building and verifying **Windows x64 (`.exe` + `.msi`)** and **macOS Apple Silicon (`.dmg`)** in parallel (with mounted `hdiutil` `.dmg` runtime smoke test, real `macos-15` Blender 5.3 + OpenEXR + FFmpeg 3D pipeline E2E, optional Apple signing/notarization env hooks, and merged `SHA256SUMS.txt`).
  - Added regression test suite `packages/harness/test/macos-compat.test.mjs` (**26/26 passing**).

---

## [0.3.1] — 2026-12-27

### Added · 新增功能

- **NVIDIA SimReady 3,285-Prop Offline Catalog & On-Demand OpenUSD→Cycles `.blend` Cache / 集成 NVIDIA SimReady 3,285 项开源 3D 道具离线索引与按需缓存** (`a14ad26`)
  - Bundled a compact 492.5 KB offline search index (`resources/packs/blender-pov/catalogs/simready_catalog.json`, `CC-BY-4.0`) covering 3,285 real-meter OpenUSD props across `kitchen`, `workshop`, `warehouse`, `interior`, `urban`, `medical`, and `general` domains, plus repeatable generator `scripts/build-simready-catalog.mjs`.
  - Added `tools/simready.py` and `tools/simready_usd_to_blend.py`: downloads ONLY runtime USD + textures (skipping redundant `source_assets/`), auto-fails over between `huggingface.co` and `hf-mirror.com` on HTTP 429 (supports `HF_ENDPOINT` / `HF_TOKEN`), expands articulated multi-part USD scene instancing (`support_scene_instancing=False`) preserving exact millimeter world transforms, exports external relative `textures/` (`packed_images=0`) with automatic Cycles `Principled BSDF` ORM/Normal fallback rebinding, caches `.blend` cross-project in `~/.headless-cinema/asset-cache/simready/` for 100% offline reuse, and logs `CC-BY-4.0` attribution into `assets/CREDITS.md`.
  - Added `search_simready` 0ms offline agent tool for `DIRECTOR` and all zone builders (`runtime.ts`), `hc simready` CLI command (`cli.ts`), automatic catalog seeding on `hc init` (`project-state.ts`), story-aware `--simready` integration in `tools/fetch_scene_assets.py`, and regression test suite `packages/harness/test/simready-catalog.test.mjs` (**25/25 passing**).

---

## [0.3.0] — 2026-12-27

### Added · 新增功能

- **Self-Contained Windows Desktop Installers (NSIS `.exe` & WiX `.msi`) / 独立桌面安装包封装**
  - Added `scripts/stage-harness.mjs` to bundle `@headless-cinema/harness` and all runtime JS dependencies into a single self-contained ESM artifact (`apps/desktop/src-tauri/resources/harness/dist/cli.js`, keeping `node:*` built-ins external and cleanly stubbing optional `@opentelemetry/*` peer imports).
  - Updated Tauri v2 release packaging (`tauri.conf.json`, `tauri.release.conf.json`, `npm run bundle:desktop`) to ship bilingual (`简体中文` / `English`) NSIS `.exe` (`installMode: both`) and WiX `.msi` installers with embedded SHA-256-verified Node `v22.14.0`, self-contained `hc-host`, and `resources/packs/blender-pov`.
  - Hardened Tauri `host.rs` to launch `hc-host` with a writable `~/.headless-cinema` working directory and capture startup diagnostics to `~/.headless-cinema/desktop-host.log`, and extended desktop Keychain hydration to cover `fallbackVision` providers.
- **Dynamic `config.json["scene_areas"]` Crew Roster Sync / 按项目区域动态同步剧组与围栏** (`acd2f4a`)
  - Auto-aligns builder bots, Path Fences, and Completion Gates to custom story `scene_areas` on fresh projects while pruning idle unused template bots (preserving any bot with real cost/history).
  - Added `sync_crew_to_areas` Director tool, `POST /api/roster/sync-areas`, CLI `hc sync-crew`, and a one-click **Sync Areas / 同步区域** button in `WorkflowGraphPane`.
- **Phase 2 Animated Greybox MP4 Previs & Human `board/GREYBOX_APPROVED` Gate / 动态灰盒预演 MP4 与人工签字门禁** (`acd2f4a`)
  - Added `greybox_previs` pipeline task (fast clay sampled render + real-time preview MP4 `stills/greybox_previs.mp4`).
  - Code-locked `board/GREYBOX_APPROVED` against all agents (including `DIRECTOR`) and hard-blocked Phase 3 zone-builder dispatches until human operator approval via footer **GREYBOX OK**, `POST /api/gate`, or `hc approve-greybox`.
- **First-Class Structured Sub-Bot Tools / 一等结构化子 Bot 工具链** (`acd2f4a`)
  - Upgraded `read` with 1-based `startLine`/`endLine` pagination and added cross-platform `list_dir`, `grep_files`, `run_blender` (guaranteed `tools/q.py -b -Y --factory-startup`), and `board_mail` (`board/inbox/` atomic mailbox with `DIRECTOR <-> MANAGER` aliasing).
- **451 Fallback Vision Model Routing & Anti-Rubber-Stamp `CRITIC` Gate / 451 备选视觉模型兜底与反盲审门禁**
  - Added configurable `fallbackVision` model (in `SettingsDialog`, `POST /api/config`, SQLite with zero plaintext keys) that automatically fails over when `CRITIC` or sub-bots hit upstream HTTP `451` on real reference photos.
  - Added code-enforced `auditCriticApprovalIntegrity()` rejecting blind approvals (`COMPLETION_GATE_BLIND_APPROVAL`), `< 7.0` score contradictions (`COMPLETION_GATE_SCORE_CONTRADICTION`), and omitted `scene_areas` (`COMPLETION_GATE_OMITTED_AREAS`), paired with the `CG-Tell-First` protocol in `hc-critic/SKILL.md`.
- **Render Throughput, Dual-Profile Encoding & Story-Aware CC0 3D Asset Fetch / 批渲吞吐、双档压片与题材自适应 3D 资产预取**
  - Raised `render/batch.py` default `--chunk` from `10` to `50` to leverage Cycles `use_persistent_data`.
  - Added `--profile master|web` and `--web-copy` (12 Mbps capped lightweight share copy) to `post/encode.py`, and story-aware `--preset auto|urban|interior|backyard` + `--models`/`--textures` support to `tools/fetch_scene_assets.py`.

### Fixed · 问题修复

- **Incremental SQLite Persistence, Turn Loop Breaker, 429 Backoff & Guardrail/State Hardening** (`2a90da3`)
  - Replaced full-DB `DELETE` + rewrite persistence with dirty-tracked per-bot incremental upserts (`saveBotIncremental` / `saveMeta`) and `PRAGMA wal_checkpoint(TRUNCATE)` on shutdown.
  - Added active-turn live image cap (`ACTIVE_TURN_MAX_LIVE_IMAGES = 3`), duplicate text `read()` deduplication, per-turn tool step breaker (`80` sub-bot / `140` Director), consecutive duplicate-read loop guard, and transient HTTP `429`/network exponential backoff (`createRetryingStream`).
  - Locked `render/APPROVED` against `DIRECTOR`, eliminated Command Fence false positives on quoted PowerShell `'tools\q.py' gpu` and read-only `Get-Process blender`, enforced `blender_check`/`audio_check` freshness, and fixed `project-state.ts` (`film.width/height`, real `.slots/*.lock` OS byte-lock probe, honest `null` audio telemetry, and dynamic `comparePairs`).

### Testing · 自动化测试

- Expanded `packages/harness/test/harness.test.mjs` from **14** to **24 passing unit & integration test suites** (Tests #15–#24 covering incremental SQLite + WAL truncation, active-turn image cap / loop breaker / 429 retry, guardrail/staleness hardening, `.slots` OS lock probing, dynamic `scene_areas` sync, Phase 2 greybox approval gate, structured tools, 451 fallback vision failover, anti-rubber-stamp `CRITIC` integrity gate, and template script upgrades).

---

### Earlier in 0.3.0 (2026-12-26)

#### Added · 新增功能

- **Director Dispatch Concurrency Pool & Per-Provider API Key Rate Limiting (`AsyncSemaphore`) / 总控并行派活并发池与按 API Key 限流**
  - Added a runtime `AsyncSemaphore` dispatch pool (`DEFAULT_MAX_CONCURRENT_DISPATCHES = 3`, tunable `1–12`) plus per-provider API-key concurrency caps so parallel `dispatch_bot(async: true)` bursts queue smoothly instead of tripping upstream HTTP `429` limits.
  - Persists `max_concurrent_dispatches` and per-provider `maxConcurrency` in SQLite (`harness.db`) with zero secret storage.
  - Added HTTP endpoints `GET /api/concurrency`, `POST /api/concurrency`, and `POST /api/models/test-concurrency`.
- **Dedicated Per-API-Key Ladder Concurrency Probe / 独立 API Key 阶梯并发压测**
  - Added `testModelConcurrency()` in `packages/harness/src/runtime.ts` and interactive **Probe Key / 测此 Key 并发** controls inside `SettingsDialog` and `SubagentEndpointEditor`.
  - Sends ultra-lightweight stepped requests (`1 → N`) to detect each key's exact pre-`429` ceiling, displays per-level success/429/latency breakdown with masked key fingerprints, and recommends safe Director concurrency (reserving 1 slot for `DIRECTOR`) with one-click apply.
- **Live Concurrency & Queue Controls in Workflow Monitor / 协同流程图实时并发控制与排队可视化**
  - Added live `- / N / +` dispatch concurrency stepper, queued dispatch count badge, and clickable queued-bot pills in `WorkflowGraphPane`.
- **22-Agent Checks-and-Balances Diagrams & Live Wave Progress Bars / 22-Agent 制约拓扑图与实时波次进度条** (`ed504a3`)
  - Added bilingual governance diagrams ([`docs/images/agent-governance-en.svg`](./docs/images/agent-governance-en.svg), [`docs/images/agent-governance-zh.svg`](./docs/images/agent-governance-zh.svg)) in `README.md` / `README.zh-CN.md`.
  - Added per-wave real-time progress bars, completion telemetry, and live working indicators in `WorkflowGraphPane` and `a2a.ts`.

### Fixed · 问题修复

- **Zero-Amnesia Active-Turn Context Compaction / 防失忆上下文滑动窗口压缩**
  - Hardened `compactMessagesForLlm()` so compaction never slices inside or past the active `user` turn—even during heavy 16+ file multi-tool turns (>300 KB)—preventing infinite re-read loops while still stripping dead thinking-only/aborted turns and folding older tool outputs.
- **Mid-Run Concurrency Collision & Mid-Turn Freeze Prevention / 运行中并发撞车与回合卡死修复** (`ed504a3`)
  - Routed mid-run `sendPrompt()` calls to Pi's native `agent.steer()` queue (plus late-queue drain via `agent.continue()`), eliminating `Agent is already processing a prompt` errors.
  - Detached `bot.agent` immediately on `abortBot()`, deferred mid-turn rebuilds, recovered cleanly from null-agent aborts, cleared ghost `working` dispatches, and handled silent thinking-only stops.

### Testing · 自动化测试

- Expanded `packages/harness/test/harness.test.mjs` to **11 passing unit & integration test suites**:
  - Test #8: Mid-run `steer()` queueing and clean `abortBot()` detach.
  - Test #9: Deferred mid-turn rebuild, null-agent abort recovery, no ghost working dispatches, and per-wave progress telemetry.
  - Test #10 & #10b: Context compaction (stripping dead/aborted turns, folding old tool results, and zero-amnesia active-turn preservation).
  - Test #11: Director dispatch concurrency pool, per-API-key ladder probe (`429` detection + key masking), and SQLite persistence across restarts.

---

## [0.2.0] — 2026-12-25

### Added · 首个开源版本与视觉品牌

- **Brand Identity & Desktop Icons / 品牌图标与桌面图标** (`28530c8`)
  - Added Warm Matte Obsidian & Tungsten Amber HC brand logo ([`docs/images/logo.svg`](./docs/images/logo.svg)) and updated Tauri Windows/macOS icons (`icon.ico`, `icon.png`, `32x32.png`, `128x128.png`).
- **4-Layer UI-Decoupled Architecture / 四层分离无头架构** (`0520087`)
  - Standalone `hc-host` loopback daemon (`127.0.0.1:3777`), single-instance lock (`~/.headless-cinema/host.json`, `0600`), 32-byte random Bearer Token authentication, strict loopback CORS, and exponential-backoff `watchdog.ts` (`1s → 2s → 5s → 15s`).
  - Zero-C++-dependency `node:sqlite` (WAL mode) persistence that strips `apiKey` and inline image `base64` payloads before every write.
  - Self-contained domain pack (`resources/packs/blender-pov/`) with zero personal hardcoded paths and `uv`-first Python environment scaffolding.
- **22-Agent Film Studio Crew & A2A Protocol / 22 人电影工业剧组与 A2A 协同引擎**
  - Switchable `cinema-22` (full 6-wave film production crew: `WRITER` + `DIRECTOR` + 20 specialist & adversarial review agents) and `compact-7` presets with `/.well-known/agent.json`, `/api/a2a/cards`, and `/api/workflow`.
  - 3 code-level hard guardrails in Pi's `beforeToolCall` hook: **Path Fence**, **`tools/q.py` Command Fence**, and **Completion Gate + Auto-Rework Loop** (plus 4,000-char dispatch summary cap and 20-dispatch circuit breaker).
- **Per-Subagent Multimodal Model Routing & Bilingual Workbench / 每角色独立多模态模型路由与双语工作台**
  - React 19 + Tailwind v4 + Radix UI + WaveSurfer + Compare Slider workbench in Warm Matte Obsidian & Tungsten Amber with instant `中文 / EN` toggle, inline model & thinking-effort popover, image paste/drag/upload, and 33+ provider / custom endpoint support.
  - Standalone `hc` CLI (`daemon`, `watchdog`, `init`, `status`, `bots`, `bot-add`, `check`, `pipeline`, `test-guardrails`, `run`).
  - Tauri v2 desktop shell (`apps/desktop/`) with close-to-tray persistence, native directory picker, OS Keychain credential bridge, and Node runtime staging helper (`scripts/stage-node.mjs`).
  - Bundled 1080p product overview and step-by-step walkthrough videos in `docs/videos/`.
