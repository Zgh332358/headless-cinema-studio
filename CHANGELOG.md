# Changelog · 更新日志

All notable changes to **Headless Cinema Studio** are documented in this file.
本项目的重要功能演进、修复与架构变更均记录于此。

---

## [Unreleased] — 2026-12-26

### Added · 新增功能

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
