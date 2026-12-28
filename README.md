<div align="center">

<img src="./docs/images/logo.svg" width="88" height="88" alt="Headless Cinema Studio Logo" />

# Headless Cinema Studio

**Multi-Agent Harness for Photorealistic 3D Film Production in Headless Blender**

*A2A 22-Agent Film Crew · Code-Level Guardrails · Per-Subagent Multimodal Routing · Decoupled `hc-host` + Tauri v2*

<p>
  <b>English</b> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./CHANGELOG.md">Changelog</a>
</p>

<p>
  <a href="https://github.com/Zgh332358/headless-cinema-studio/releases/latest"><img src="https://img.shields.io/badge/release-v0.3.2-d89b60?style=flat-square" alt="Release v0.3.2" /></a>
  <a href="https://github.com/Zgh332358/headless-cinema-studio/releases/latest"><img src="https://img.shields.io/badge/Download-Windows%20%26%20macOS-2563eb?style=flat-square" alt="Download Windows & macOS Installers" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22-63b97f?style=flat-square" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Desktop-Tauri%20v2-2a2725?style=flat-square" alt="Tauri v2" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-55524e?style=flat-square" alt="MIT License" /></a>
</p>

<br />

![Headless Cinema Studio — 6-Wave Film Workflow & Multi-Agent Console](./docs/images/01-hero-workflow.png)

</div>

---

## Why Headless Cinema Studio?

Generating a coherent, photorealistic 3D short film with LLM agents fails quickly without hard engineering boundaries: agents overwrite each other's `.blend` files, spawn competing GPU renders that OOM the workstation, hallucinate "looks great" without running geometry checks, and burn API budgets in infinite retry loops.

**Headless Cinema Studio** solves this with a production-grade **UI-decoupled Agent Harness**:

- **22-Agent Film Studio Crew (or 7-Agent Compact Mode)** organized across 6 production waves (**W0 Screenplay → W1 Direction & Layout → W2 Core Architecture → W3 Set Dressing & Audio → W4 Assembly & Adversarial Critic → W5 HITL Approval & Final Cut**) with live **A2A (Agent-to-Agent)** handoffs and `/.well-known/agent.json` Agent Cards.
- **3 Code-Level Hard Guardrails** enforced inside Pi's `beforeToolCall` hook (not polite prompt suggestions):
  1. **Path Fence** — every agent can only write inside its assigned scene area (`work/<AREA>/`, `publish/<AREA>.blend`, `board/status/<AREA>.md`) and is blocked from touching `render/APPROVED`.
  2. **Command Fence (`tools/q.py`)** — blocks bare `blender` GUI launches, missing `-Y` safe flags, process kills, and unauthorized freeze commands so GPU/CPU locks serialize cleanly.
  3. **Completion Gate & Auto-Rework Loop** — sub-agents cannot claim completion until their zero-GPU `core/check.py` (0 FAIL), `audio/check.py`, or `CRITIC` scoreboard artifacts exist on disk; failures automatically loop back with concrete receipts (up to 3 rounds).
- **Per-Subagent Independent Model Routing + Multimodal Vision** — assign different models and thinking efforts to every single agent directly from the composer popover (e.g. reasoning model for `DIRECTOR`/`CRITIC`, fast model or local `Ollama` for builders), paste/drag/upload reference images straight into chat, and discover live models from 33+ built-in or custom OpenAI/Anthropic-compatible APIs.
- **Zero Plaintext Secrets** — all non-secret routing & session history persist via Node 22's built-in `node:sqlite` (zero native C++ build deps, inline image base64 automatically stripped). API keys stay strictly in `hc-host` memory or your OS Keychain (Windows Credential Manager / macOS Keychain).
- **Bilingual UI (English / 简体中文)** — one-click live language switch in the top bar.

---

## How 22 Agents Keep Each Other in Check

Instead of trusting polite prompt rules, Headless Cinema Studio enforces **separation of powers in code** — splitting Planning (`DIRECTOR`), Isolated Scene Building (18 specialists), Cross-Zone Clash Assembly (`ASM`), Strictly Read-Only Review (`CRITIC`), and Final Batch Sign-Off (`Human Operator`), all gated by Pi's `beforeToolCall` & `agent_end` hooks.

![Headless Cinema Studio — 22-Agent Checks and Balances Topology](./docs/images/agent-governance-en.svg)

---

## Feature Highlights

<table>
  <tr>
    <td width="50%">
      <img src="./docs/images/02-inline-model-and-image-input.png" alt="Inline Model Popover & Image Input" />
      <p align="center"><b>Inline Model / Thinking Popover & Multimodal Vision</b><br />Switch per-agent model, thinking strength, or paste/drag reference images directly in the composer.</p>
    </td>
    <td width="50%">
      <img src="./docs/images/03-compare-slider.png" alt="Reference vs Cycles Compare Slider" />
      <p align="center"><b>Reference Photo vs. Cycles Compare Slider</b><br />Inspect photorealism side-by-side (Ref / 50-50 / Render), browse contact sheets, and audit STFT spectrograms.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/images/06-subagent-model-settings.png" alt="Per-Subagent Model Settings" />
      <p align="center"><b>Per-Subagent Endpoints & Provider Key Pool</b><br />Every Subagent saves its own endpoint; provider keys share cleanly across agents with live connection testing.</p>
    </td>
    <td width="50%">
      <img src="./docs/images/01-hero-workflow.png" alt="6-Wave Progressive Disclosure Workflow" />
      <p align="center"><b>Progressive-Disclosure A2A Workflow Monitor</b><br />W0–W5 horizontal stepper, collapsible swimlanes, live A2A dispatch trace, and HITL <code>APPROVE / STOP</code> render gates.</p>
    </td>
  </tr>
</table>

> **Video Walkthroughs**: See [`docs/videos/01-product-overview-1080p.mp4`](./docs/videos/01-product-overview-1080p.mp4) and [`docs/videos/02-step-by-step-walkthrough-1080p.mp4`](./docs/videos/02-step-by-step-walkthrough-1080p.mp4).

---

## Architecture

Headless Cinema Studio separates the **headless daemon (`hc-host`)**, **CLI (`hc`)**, **web client**, and **Tauri v2 desktop shell** so closing the UI window never interrupts an active Blender render:

```mermaid
flowchart LR
  UI["React 19 UI / Tauri v2 Desktop<br/>(Tray · OS Keychain · EN/中文)"] <-->|"Loopback HTTP + SSE<br/>Bearer Token Auth"| Host["hc-host Daemon (127.0.0.1:3777)<br/>Single-Instance Lock + Watchdog"]
  CLI["Standalone hc CLI<br/>(Zero-Browser Mode)"] <-->|"Direct or Loopback"| Host
  Host --> Runtime["CinemaHarnessRuntime<br/>22/7-Agent A2A Hive · Pi-AI Router"]
  Runtime --> Guard["beforeToolCall Hard Guardrails<br/>Path Fence · q.py Fence · Gate Loop"]
  Runtime --> Store["node:sqlite WAL<br/>.studio/harness.db (Zero Secrets)"]
  Runtime --> Pipe["CinemaPipelineRunner<br/>Blender Cycles · Python · FFmpeg"]
```

```text
headless-cinema-studio/
├── resources/packs/blender-pov/  # Self-contained domain pack: crew.json, SKILL.md roles, project template/
├── packages/harness/             # Pure headless harness engine (@headless-cinema/harness)
│   └── src/
│       ├── host.ts               # ~/.headless-cinema/host.json lock, health probe, strict loopback CORS
│       ├── watchdog.ts           # Exponential backoff supervisor (1s -> 2s -> 5s -> 15s)
│       ├── sqlite-store.ts       # Built-in node:sqlite WAL persistence (strips apiKey & image base64)
│       ├── guardrails.ts         # Path Fence, q.py Command Fence, Completion Gate
│       ├── a2a.ts                # A2A Agent Cards & 6-Wave workflow graph builder
│       ├── runtime.ts            # Multi-agent dispatch, auto-rework, 4000-char cap, 20-call breaker, multimodal vision
│       ├── pipeline.ts           # Controlled pipeline runner (doctor, check_area, greybox, clash, freeze, batch, encode)
│       ├── daemon.ts             # Loopback HTTP + SSE daemon (Bearer Token auth)
│       └── cli.ts                # Standalone `hc` CLI (zero browser required)
├── src/ (-> web/)                # React 19 + Tailwind v4 + Radix UI + WaveSurfer + Compare Slider (EN / 中文)
├── server/                       # Thin dev entrypoint launching @headless-cinema/harness daemon
├── scripts/
│   ├── stage-node.mjs            # Release helper: download & SHA-256 verify Node 22 runtime
│   └── stage-harness.mjs         # Release helper: bundle self-contained hc-host ESM artifact
└── apps/desktop/                 # Tauri v2 desktop shell (system tray, close-to-tray, native picker, OS Keychain)
```

---

## Quick Start

### Option A: Desktop Installers (Recommended for Windows & macOS)

Download the latest self-contained desktop installer from **[GitHub Releases](https://github.com/Zgh332358/headless-cinema-studio/releases/latest)**:

| Package | Platform | Notes |
| --- | --- | --- |
| **`Headless.Cinema.Studio_0.3.2_x64-setup.exe`** | Windows 10/11 (x64) | **Recommended** — bilingual (简体中文 / English) NSIS setup wizard (~24 MB), supports current-user or all-users install |
| **`Headless.Cinema.Studio_0.3.2_x64_en-US.msi`** | Windows 10/11 (x64) | Enterprise Windows Installer MSI package (~35 MB) |
| **`Headless.Cinema.Studio_0.3.2_aarch64.dmg`** | macOS 12+ (Apple Silicon) | Self-contained `.dmg` (~38 MB, built & smoke-tested on `macos-15`), auto-detects `Blender.app`, Homebrew FFmpeg & Metal GPU |
| **`SHA256SUMS.txt`** | All | SHA-256 checksums for verifying downloaded installers |

- **Zero Node.js setup required**: The standalone installer bundles the Tauri v2 desktop app (system tray + OS Keychain), a SHA-256-verified **Node.js v22.14.0** runtime, the self-contained **`hc-host`** engine (all JS dependencies bundled), the built-in `blender-pov` 22-agent domain pack, and the offline **3,285-prop NVIDIA SimReady** search catalog (`CC-BY-4.0`, on-demand download + cross-project `.blend` cache).
- **Local tools still needed for 3D rendering**: Install **Blender 4.x/5.x**, **Python 3.10+**, and **FFmpeg** on your workstation (`brew install --cask blender && brew install ffmpeg` on macOS), then configure an LLM API key (or local Ollama) in **Settings**.
- **Unsigned community release note**:
  - **Windows SmartScreen**: Verify `SHA256SUMS.txt`, then click **More info → Run anyway**.
  - **macOS Gatekeeper & Permissions**: Unsigned open-source `.app` bundles may show *"app is damaged"* on first launch; verify `SHA256SUMS.txt`, drag to `/Applications`, and run `xattr -cr "/Applications/Headless Cinema Studio.app"` once in Terminal. When prompted on first use, allow macOS Keychain access (to store API keys securely) and folder access when selecting projects under `~/Desktop` or `~/Documents`. (Maintainers can enable automatic Apple signing & notarization in `.github/workflows/release.yml` by setting `APPLE_CERTIFICATE`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID` repo secrets.)
- **Linux / Intel Mac**: Use Option B below (Web/CLI mode) or build a local native installer via `npm run bundle:desktop`.

### Option B: Run from Source (Web / CLI / macOS / Linux)

#### Prerequisites

- **Node.js >= 22** (22 LTS or 24+ recommended — uses built-in `node:sqlite`, zero C++ build toolchain needed)
- **Python 3.10+** (optional `uv` auto-detected for fast venv creation, falls back to `python -m venv`)
- **Blender 4.x & FFmpeg** (required for actual 3D scene builds, Cycles rendering, and MP4 encoding)
- **Rust / Cargo** (only required when compiling the Tauri v2 desktop installer)

#### Install, Test & Run (Web Mode)

```bash
git clone https://github.com/Zgh332358/headless-cinema-studio.git
cd headless-cinema-studio

npm install
npm run build        # Build packages/harness/dist and web/ UI
npm run test:harness # Run 26 unit & integration test suites
npm run typecheck    # Typecheck harness, server, and React UI

# Start hc-host loopback server (http://127.0.0.1:3777)
npm start
# Or run under the crash-recovering watchdog:
npm run watchdog
```

Open **`http://127.0.0.1:3777`**, click the language button (`EN` / `中文`) in the top bar if desired, open or initialize a film project from the built-in template, and configure your model provider key in **Settings** (or via environment variables such as `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `STEPFUN_API_KEY`, `GEMINI_API_KEY`, or local `Ollama` with zero key).

---

## Standalone `hc` CLI (Zero-Browser Mode)

Every workflow works headlessly from the terminal via `npm run hc -- <command>` or `node packages/harness/dist/cli.js <command>`:

```bash
# 1. Run hc-host daemon or supervised watchdog
node packages/harness/dist/cli.js daemon --port 3777 --dir /path/to/film
node packages/harness/dist/cli.js watchdog --port 3777

# 2. Scaffold a brand-new film project from the built-in open-source template
node packages/harness/dist/cli.js init ./my-film --frames 600 --fps 30 --areas STAIRWELL,ROOF,SKYLINE --venv

# 3. Inspect production phase, GPU telemetry, area checks, and host status
node packages/harness/dist/cli.js status --dir /path/to/film [--json]

# 4. List crew or add custom area builder bots
node packages/harness/dist/cli.js bots --dir /path/to/film
node packages/harness/dist/cli.js bot-add BUILDER-D --name "Builder D" --areas ROOF,SKYLINE --budget 0.35 --dir /path/to/film

# 5. Run zero-GPU area QA checks & controlled pipeline tasks
node packages/harness/dist/cli.js check SHELL --dir /path/to/film
node packages/harness/dist/cli.js pipeline doctor --dir /path/to/film
node packages/harness/dist/cli.js pipeline greybox --frames 1,120,240 --spp 24 --scale 50 --dir /path/to/film

# 6. Verify all 3 code-level guardrails at zero LLM cost
node packages/harness/dist/cli.js test-guardrails --bot BUILDER-A --dir /path/to/film

# 7. Send a prompt directly to Director or any Subagent in the terminal
node packages/harness/dist/cli.js run "Inspect all area checks and summarize blockers" --bot DIRECTOR --dir /path/to/film
```

---

## Desktop App Build (Tauri v2)

The desktop shell in `apps/desktop/` provides:
- Automatic `hc-host` discovery (`~/.headless-cinema/host.json`) or managed startup via bundled/system Node 22+
- **Close-to-tray by default** — closing the window never kills running Blender batch renders (use tray menu **"Quit & Stop Host"** to shut down cleanly)
- Native folder picker (`pick_directory`) and OS Keychain credential vault (`save_api_key` / `load_api_key` / `delete_api_key`) with automatic key hydration on restart

```bash
# Build Tauri v2 release desktop executable (uses system Node 22+)
npm run build:desktop

# Package self-contained desktop installer (NSIS .exe + .msi on Windows;
# automatically downloads & SHA-256 verifies Node 22.14.0 + bundles hc-host)
npm run bundle:desktop
```

---

## Security & Safety Guarantees

| Layer | Mechanism |
| --- | --- |
| **Loopback & Auth** | `hc-host` binds strictly to `127.0.0.1`, generates a 32-byte random Bearer token per launch (`0600` in `~/.headless-cinema/host.json`), and rejects non-loopback CORS origins (`403`). |
| **Secret Isolation** | `apiKey` is stripped before every SQLite (`harness.db`) and `prefs.json` write. Keys live only in RAM and optional OS Keychain. |
| **Anti-Runaway** | Hard 20-dispatch breaker per Director turn, per-bot USD cost caps, 4,000-char dispatch output truncation with `read_dispatch_output`, and mandatory `render/APPROVED` HITL gate before full EXR batch renders. |

---

## License

Released under the [MIT License](./LICENSE).
