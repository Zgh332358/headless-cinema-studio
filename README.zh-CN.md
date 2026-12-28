<div align="center">

<img src="./docs/images/logo.svg" width="88" height="88" alt="Headless Cinema Studio Logo" />

# Headless Cinema Studio · 无头影棚

**面向开源社区的多 Agent 写实 3D 影片制作 Harness（无头 Blender 工业管线）**

*A2A 22 人电影剧组 · 代码级硬围栏 · 每 Subagent 独立多模态路由 · 界面/主机分离 `hc-host` + Tauri v2*

<p>
  <a href="./README.md">English</a> · <b>简体中文</b> · <a href="./CHANGELOG.md">更新日志</a>
</p>

<p>
  <a href="https://github.com/Zgh332358/headless-cinema-studio/releases/latest"><img src="https://img.shields.io/badge/release-v0.3.2-d89b60?style=flat-square" alt="Release v0.3.2" /></a>
  <a href="https://github.com/Zgh332358/headless-cinema-studio/releases/latest"><img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-Windows%20%26%20macOS-2563eb?style=flat-square" alt="下载 Windows 与 macOS 安装包" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22-63b97f?style=flat-square" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Desktop-Tauri%20v2-2a2725?style=flat-square" alt="Tauri v2" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-55524e?style=flat-square" alt="MIT License" /></a>
</p>

<br />

![Headless Cinema Studio — 6 波次电影工业协同流程图与控制台](./docs/images/01-hero-workflow.png)

</div>

---

## 为什么做 Headless Cinema Studio？

直接让通用 LLM Agent 协作制作一部写实 3D 短片很容易失控：多个 Agent 互相覆盖 `.blend` 文件、并发拉起多个 Blender 导致显存炸掉、不跑几何体检就口头声称“已完工”，或者在死循环里烧光 API 余额。

**Headless Cinema Studio** 用工程化的 **多 Agent Harness** 解决这些问题：

- **22 人电影工业编制 / 7 人精简编制一键切换**：覆盖 **W0 剧本开发 → W1 导演拆解与定标 → W2 主体骨架并行 → W3 置景动效与视听 → W4 总装与对抗审片 → W5 人工放行与成片交付** 6 大波次，支持 **A2A (Agent-to-Agent)** 派活轨迹追踪与 `/.well-known/agent.json` 契约卡。
- **3 道代码级硬围栏**（写入 Pi `beforeToolCall` 钩子强拦截，不依赖提示词自觉）：
  1. **写路径白名单（Path Fence）**：每个角色只能写入自己负责的分区目录（`work/<AREA>/`、`publish/<AREA>.blend`、`board/status/<AREA>.md`），严禁触碰 `render/APPROVED`。
  2. **队列命令围栏（`tools/q.py` Command Fence）**：拦截裸跑 GUI Blender、缺少 `-Y` 安全参数、强杀进程和越权冻结，保证 GPU/CPU 渲染队列严格互斥。
  3. **完工门禁与自动打回返工（Completion Gate）**：子 Agent 交付时自动运行零 GPU 几何体检（`core/check.py` 0 FAIL）、音频盲审（`audio/check.py`）或 `CRITIC` 审片门禁，未通过则自动携带失败清单打回原 Agent 返工（最多 3 轮）。
- **每 Subagent 独立模型接入 + 多模态图片输入**：在输入框左下角即可直接为当前 Subagent 切换模型与思考强度（例如导演/审片用强推理模型、建景小组用低成本模型或本地 `Ollama`）；支持 `+` 上传、`Ctrl+V` 粘贴、拖拽参考图直传多模态视觉模型；支持 33+ 内置提供商与任意 OpenAI/Anthropic 兼容中转 API，一键拉取可用模型与实时测试连通。
- **零明文密钥持久化**：非密钥配置与会话历史基于 Node 22 原生 `node:sqlite`（WAL 模式，零 C++ 编译依赖，自动剥离图片 base64 载荷）落盘；API 密钥仅驻留 `hc-host` 内存及可选操作系统钥匙串（Windows 凭据管理器 / macOS Keychain），绝不落明文盘。
- **内置中 / 英双语界面切换**：顶栏一键实时切换 `中文 / EN`。

---

## 22 个 Agent 如何相互制约

核心设计原则：**不靠 Prompt 道德约束，靠代码级三权分立**——将「规划调度权 (`DIRECTOR`)」「分区制作权 (18 专职)」「合帧穿模权 (`ASM`)」「只读审片权 (`CRITIC`)」「全片批渲放行权 (人类操作员)」彻底拆开，并由 Pi `beforeToolCall` 与 `agent_end` 钩子在工具执行前做硬拦截。

![Headless Cinema Studio — 22-Agent 相互制约拓扑图](./docs/images/agent-governance-zh.svg)

---

## 核心界面一览

<table>
  <tr>
    <td width="50%">
      <img src="./docs/images/02-inline-model-and-image-input.png" alt="输入框内联模型切换与图片上传" />
      <p align="center"><b>输入框内联模型 / 思考强度浮层 & 多模态识图</b><br />直接在对话底栏切换当前 Subagent 模型与思考深度，支持粘贴、拖拽、上传参考图。</p>
    </td>
    <td width="50%">
      <img src="./docs/images/03-compare-slider.png" alt="真照与 Cycles 渲染滑块对比" />
      <p align="center"><b>真照参考 vs Cycles 光学洗片滑块对比</b><br />支持参考照 / 50-50 / 渲染图瞬切对比、接触表放大检视及音频 STFT 频谱盲审。</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/images/06-subagent-model-settings.png" alt="Subagent 独立模型配置与密钥池" />
      <p align="center"><b>Subagent 独立接入 & 提供商共享密钥池</b><br />每个 Subagent 保存独立接入端点，支持提供商级共享密钥、独立覆盖密钥与一键测通。</p>
    </td>
    <td width="50%">
      <img src="./docs/images/01-hero-workflow.png" alt="6 波次渐进式协同流程图" />
      <p align="center"><b>渐进式 6 波次 A2A 协同监控</b><br />W0–W5 横向阶段步进条、可折叠泳道、实时 A2A 派活轨迹与人工 <code>APPROVE / STOP</code> 批渲门禁。</p>
    </td>
  </tr>
</table>

> **演示视频**：仓库内置 [`docs/videos/01-product-overview-1080p.mp4`](./docs/videos/01-product-overview-1080p.mp4) 与 [`docs/videos/02-step-by-step-walkthrough-1080p.mp4`](./docs/videos/02-step-by-step-walkthrough-1080p.mp4)。

---

## 四层分离架构

借鉴界面与主机彻底分离的设计，关闭桌面窗口绝不会中断后台正在执行的 Blender 渲染任务：

```mermaid
flowchart LR
  UI["React 19 UI / Tauri v2 桌面壳<br/>(系统托盘 · 钥匙串 · 中/EN)"] <-->|"本机 HTTP + SSE<br/>Bearer Token 鉴权"| Host["hc-host 守护主机 (127.0.0.1:3777)<br/>单实例锁 + 看门狗"]
  CLI["独立 hc CLI<br/>(零浏览器终端可用)"] <-->|"直连 / 守护"| Host
  Host --> Runtime["CinemaHarnessRuntime<br/>22/7 人 A2A 蜂巢 · Pi-AI 多模型路由"]
  Runtime --> Guard["beforeToolCall 代码级硬围栏<br/>路径白名单 · q.py 围栏 · 完工门禁"]
  Runtime --> Store["node:sqlite WAL<br/>.studio/harness.db (零明文密钥)"]
  Runtime --> Pipe["CinemaPipelineRunner<br/>Blender Cycles · Python · FFmpeg"]
```

```text
headless-cinema-studio/
├── resources/packs/blender-pov/  # 开源自包含领域资源包：crew.json、角色 SKILL.md、工程脚手架 template/
├── packages/harness/             # 纯无头 Harness 引擎（@headless-cinema/harness）
│   └── src/
│       ├── host.ts               # ~/.headless-cinema/host.json 单实例锁、端口探活、严格回环 CORS
│       ├── watchdog.ts           # 异常退避重启看门狗（1s -> 2s -> 5s -> 15s）
│       ├── sqlite-store.ts       # Node 22 原生 node:sqlite WAL 持久化（剥离 apiKey 与图片 base64）
│       ├── guardrails.ts         # 3 道代码级硬围栏（写路径白名单 / q.py 命令围栏 / 完工门禁）
│       ├── a2a.ts                # A2A Agent Card 契约与 6 波次实时协同图构建
│       ├── runtime.ts            # 蜂巢派活、自动返工、4000 字截断、20 次熔断、多模态识图
│       ├── pipeline.ts           # 受控管线调度器（doctor / check_area / greybox / clash / freeze / batch / encode）
│       ├── daemon.ts             # 仅监听 127.0.0.1 的 hc-host HTTP + SSE 守护进程
│       └── cli.ts                # 完全脱离浏览器可用的独立 hc CLI
├── src/ (-> web/)                # React 19 + Tailwind v4 + Radix UI + WaveSurfer + Compare Slider（支持中/英切换）
├── server/                       # 开发期薄入口（直接拉起 @headless-cinema/harness daemon）
├── scripts/
│   ├── stage-node.mjs            # 发版辅助：下载并 SHA-256 校验官方 Node 22 运行时
│   └── stage-harness.mjs         # 发版辅助：将 hc-host 与运行依赖打成单文件 ESM
└── apps/desktop/                 # Tauri v2 轻桌面壳（系统托盘、关窗不断渲染、原生目录选择、系统钥匙串）
```

---

## 快速上手

### 方式一：直接下载桌面安装包（Windows & macOS 推荐，开箱即用）

前往 **[GitHub Releases](https://github.com/Zgh332358/headless-cinema-studio/releases/latest)** 直接下载最新独立安装包：

| 安装包 | 适用平台 | 说明 |
| --- | --- | --- |
| **`Headless.Cinema.Studio_0.3.2_x64-setup.exe`** | Windows 10/11 (x64) | **推荐** — 中/英双语 NSIS 安装向导（约 24 MB），支持单用户免管理员或全机安装 |
| **`Headless.Cinema.Studio_0.3.2_x64_en-US.msi`** | Windows 10/11 (x64) | 标准 Windows Installer `.msi` 企业安装包（约 35 MB） |
| **`Headless.Cinema.Studio_0.3.2_aarch64.dmg`** | macOS 12+ (Apple Silicon) | 自包含独立 `.dmg`（约 38 MB，`macos-15` 自动构建并通过挂载与 3D 管线实测），自动识别 `Blender.app`、Homebrew FFmpeg 与 Metal GPU |
| **`SHA256SUMS.txt`** | 全部 | 安装包 SHA-256 完整性校验清单 |

- **无需本地安装 Node.js 或拉源码**：安装包已完整内置 Tauri v2 桌面端（系统托盘 + 系统凭据钥匙串）、经过 SHA-256 校验的 **Node.js v22.14.0**、自包含单文件 **`hc-host`** 引擎、内置 `blender-pov` 22 人剧组模板，以及离线 **3,285 项 NVIDIA SimReady 3D 道具检索目录**（`CC-BY-4.0`，按需下载并跨项目离线缓存 `.blend`）。
- **仍需本机安装的 3D 渲染依赖**：实际生成 3D 场景与出片仍需本机安装 **Blender 4.x/5.x**、**Python 3.10+** 与 **FFmpeg**（macOS 可直接执行 `brew install --cask blender && brew install ffmpeg`），并在启动后的「设置」中填入模型 API Key（或连接本地 Ollama）。
- **未签名社区版首次启动放行与系统权限说明**：
  - **Windows SmartScreen**：核对 `SHA256SUMS.txt` 后，弹窗点击 **「更多信息 → 仍要运行」**。
  - **macOS Gatekeeper 与系统权限**：未购买 Apple 商业签名的开源 `.app` 首次打开可能提示“已损坏，无法打开”；核对 `SHA256SUMS.txt` 并拖入 `/Applications` 后，在终端执行一次 `xattr -cr "/Applications/Headless Cinema Studio.app"` 即可正常启动。首次保存 API Key 或选择 `~/Desktop`、`~/Documents` 下的工程目录时，按系统提示允许 macOS 钥匙串与文件夹访问授权即可。（仓库维护者后续若在 GitHub Secrets 中配置 `APPLE_CERTIFICATE`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID`，工作流会自动切换为签名公证版 `.dmg`。）
- **Linux / Intel Mac**：可使用下方「源码运行」模式，或执行 `npm run bundle:desktop` 在本机直接构建对应系统安装包。

### 方式二：源码安装与运行（Web / CLI / macOS / Linux）

#### 环境要求

- **Node.js >= 22**（推荐 22 LTS / 24+，内置 `node:sqlite`，无需 C++ 编译环境）
- **Python 3.10+**（新建项目优先使用 `uv` 创建虚拟环境，无 `uv` 自动回退 `python -m venv`）
- **Blender 4.x & FFmpeg**（用于实际 3D 场景构建、Cycles 渲染与 MP4 压片）
- **Rust / Cargo**（仅编译 Tauri v2 桌面安装包时需要）

#### 安装、测试与启动（Web 模式）

```bash
git clone https://github.com/Zgh332358/headless-cinema-studio.git
cd headless-cinema-studio

npm install
npm run build        # 编译 packages/harness/dist 与 web/ 前端
npm run test:harness # 运行 26 组单元测试与集成测试
npm run typecheck    # 全仓 TypeScript 类型检查（harness + server + React UI）

# 启动 hc-host 本地守护服务（http://127.0.0.1:3777）
npm start
# 或通过异常自动恢复看门狗启动：
npm run watchdog
```

浏览器打开 **`http://127.0.0.1:3777`**，可在右上角点击 `EN / 中文` 切换语言、通过左上角工程面包屑打开或新建短片工程，并在「设置」或输入框左下角模型胶囊里配置 API 密钥（支持 StepFun / DeepSeek / OpenAI / Anthropic / Gemini / Kimi / OpenRouter / 本地免密钥 Ollama 及任意自定义兼容接口）。

---

## 独立 `hc` CLI 用法（零浏览器可用）

可通过 `npm run hc -- <command>` 或编译后直接 `node packages/harness/dist/cli.js <command>` 调用：

```bash
# 1. 启动常驻守护主机 / 看门狗模式
node packages/harness/dist/cli.js daemon --port 3777 --dir /path/to/film
node packages/harness/dist/cli.js watchdog --port 3777

# 2. 从内置开源模板初始化全新项目（支持 uv 优先初始化 venv）
node packages/harness/dist/cli.js init ./my-film --frames 600 --fps 30 --areas STAIRWELL,ROOF,SKYLINE --venv

# 3. 查看项目阶段、GPU 遥测、各区体检与 Host 状态
node packages/harness/dist/cli.js status --dir /path/to/film [--json]

# 4. 查看剧组 / 新增自定义建景 Bot
node packages/harness/dist/cli.js bots --dir /path/to/film
node packages/harness/dist/cli.js bot-add BUILDER-D --name "建景 D 组" --areas ROOF,SKYLINE --budget 0.35 --dir /path/to/film

# 5. 运行零 GPU 区域体检与受控管线任务
node packages/harness/dist/cli.js check SHELL --dir /path/to/film
node packages/harness/dist/cli.js pipeline doctor --dir /path/to/film
node packages/harness/dist/cli.js pipeline greybox --frames 1,120,240 --spp 24 --scale 50 --dir /path/to/film

# 6. 零成本自测 3 道代码级硬围栏
node packages/harness/dist/cli.js test-guardrails --bot BUILDER-A --dir /path/to/film

# 7. 在终端直接向总控或任意子 Bot 发指令
node packages/harness/dist/cli.js run "检查当前各区体检状态并汇总阻塞项" --bot DIRECTOR --dir /path/to/film
```

---

## 独立桌面端构建（Tauri v2）

桌面壳位于 `apps/desktop/`，提供：
- 启动自动探活并复用 `~/.headless-cinema/host.json` 中的 `hc-host`，未运行时按「随包 Node 22 → 系统 PATH Node 22+」自动拉起并校验 PID 与 Bearer Token。
- **关窗默认最小化到系统托盘，绝不中断后台 Blender 批渲**；仅点击托盘菜单「完全退出并停止 Host」时优雅退出。
- 原生目录选择器 (`pick_directory`) 与操作系统钥匙串 (`save_api_key` / `load_api_key` / `delete_api_key`)，重启自动回填密钥。

```bash
# 构建 Tauri v2 桌面端可执行文件（复用系统 Node 22+）
npm run build:desktop

# 一键打包完全独立桌面安装包（Windows 自动输出 NSIS .exe 与 .msi，
# 自动下载校验 Node 22.14.0 并内嵌自包含 hc-host）
npm run bundle:desktop
```

---

## 安全与防失控机制

| 维度 | 实现机制 |
| --- | --- |
| **本机回环与鉴权** | `hc-host` 仅绑定 `127.0.0.1`，每次启动生成 32 字节随机 Bearer Token（权限 `0600` 写入 `~/.headless-cinema/host.json`），严格拦截非本机 CORS 来源（`403`）。 |
| **密钥零落盘** | 写入 SQLite（`harness.db`）和 `prefs.json` 前强制剥离 `apiKey`；密钥仅存内存与可选系统钥匙串。 |
| **防失控熔断** | 单次导演回合最多 20 次派活硬熔断、单角色 USD 预算上限、超 4000 字输出截断 + 按需读取 (`read_dispatch_output`)，以及全片批渲前强制人工写入 `render/APPROVED` 门禁。 |

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
