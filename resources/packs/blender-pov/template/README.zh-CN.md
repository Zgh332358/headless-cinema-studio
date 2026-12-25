<div align="center">

# Headless Cinema

**一套可复用的多 Agent 无头 Blender Cycles 写实第一人称 3D 短片工程化工作流**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Blender](https://img.shields.io/badge/Blender-4.2%20LTS%20%7C%205.x-orange.svg)](https://www.blender.org/)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](https://www.python.org/)
[![Renderer](https://img.shields.io/badge/Cycles-OptiX%20%7C%20CUDA%20%7C%20CPU-green.svg)](core/settings.py)

**[English](README.md)** | **[简体中文](README.zh-CN.md)**

</div>

---

## 项目简介

**Headless Cinema** 是一套模型无关、纯文件驱动的多 Agent 工程底座（Harness），用于编排多个 AI Coding Agent 在无头模式（headless）下协同驱动 **Blender Cycles** 路径追踪渲染，产出具备严格 3D 空间一致性与真实物理光影的第一人称写实短片——**全程不使用视频扩散模型**。

本项目受 [RezAIT00/agent-demos (`backyard-pov`)](https://github.com/RezAIT00/agent-demos/tree/main/prompts/backyard-pov) 启发并抽象重构为**不绑定具体题材、不绑定特定模型/客户端、兼容 Blender 4.x LTS 与 5.x** 的长期复用架构，同时内置了一套完整跑通的 **15 秒 1080p 示例成片（后院 → 后门 → 客厅）**，由 **1 个总控（`MANAGER`/`ASM`）+ 6 个专职 Subagent** 基于 100% CC0 / Public Domain 真实世界开源素材与实录音频协作构建。

### 目录

- [内置示例成片与 Subagent 编制](#内置示例成片与-subagent-编制)
- [系统架构](#系统架构)
- [核心防翻车工程机制](#核心防翻车工程机制)
- [目录结构](#目录结构)
- [环境与硬件要求](#环境与硬件要求)
- [快速开始：从零复现 15 秒 1080p 成片](#快速开始从零复现-15-秒-1080p-成片)
- [创作自己的多 Agent 短片与成本控制](#创作自己的多-agent-短片与成本控制)
- [开源素材与版权合规说明](#开源素材与版权合规说明)
- [许可协议与致谢](#许可协议与致谢)

---

## 内置示例成片与 Subagent 编制

### 直接观看 1080p 示例视频

> **仓库内直链视频**：**[`docs/showcase/yard_to_living_1080p.mp4`](docs/showcase/yard_to_living_1080p.mp4)**（`1920×1080`，`30 fps`，`15.0 秒 / 450 帧`，`BT.709 H.264 CRF 16 + 48 kHz 立体声 AAC`，`23.02 MB`）

[![点击观看 1080p 示例成片](docs/showcase/sheet_1080p.jpg)](docs/showcase/yard_to_living_1080p.mp4)

### 本示例开了几个 Subagent？

本示例采用实战验证的 **「高低配混合编排」**：共启用 **1 个总控会话（`MANAGER`/`ASM`）+ 6 个专职 Subagent**，全部 7 个场景区域均通过 `core/check.py` **0 FAIL / 0 WARN** 门禁：

| 角色 | 数量 | 模型档位 | 职责分工 | 核心产出 |
|---|---:|---|---|---|
| **总控（`MANAGER` / `ASM`）** | 1 | 主会话 | 全局契约、平面图坐标、素材预拉取、总装复核、冻结与批渲 | `config.json`、`core/layout.py`、`render/scene_v1/` |
| **`LIGHT` Subagent** | 1 | 高推理档 | 4K 纯天空 HDRI 方位对齐、物理夕阳、室外-室内光比标定 | `publish/LIGHT.blend` |
| **`SOUND` Subagent** | 1 | 高推理档 | 100% 真实田野/脚步/钟声录音切片、头部追踪 3D 空间混音与 LUFS 盲审 | `audio/mix.py`、`audio/mix.wav` |
| **`CRITIC` Subagent** | 1 | 高推理档 | 真实照片基准搜集与各区 CG 破绽量化标尺 | `review/NOTES.md` |
| **场景构建 Subagent（`flash` 档）** | **3（并行）** | 轻量快速档 | `Subagent A`：`SHELL` + `DOOR`<br>`Subagent B`：`EXTERIOR` + `LIVING`<br>`Subagent C`：`LAWN` + `TREES_YARD` | 6 × `publish/<AREA>.blend` |

- **本机渲染与洗片实测数据**（单张 NVIDIA RTX 4090 + Intel i9-14900K，渲染阶段 **0 模型 Token 消耗**）：
  - **路径追踪渲染**：450 帧 `1920×1080`、`32 spp` + GPU OpenImageDenoise → **10.2 分钟**（均速 **1.4 秒/帧**）。
  - **人眼光学洗片**：450 帧半浮点 OpenEXR 经 8 线程 `post/eye.py` 并行洗片 → **113 秒**。
  - **冻结到成片总耗时**：**13 分 22 秒**。

### 视觉与声学盲审验证

| 门口过渡实拍感帧（`f0240`，1080p） | 人眼光学后期对比（左：原始线性 sRGB / 右：`post/eye.py`） |
|---|---|
| ![门口过渡帧 f0240](docs/showcase/hero_doorway_f0240.jpg) | ![人眼光学后期前后对比](docs/showcase/eye_optics_compare.jpg) |

**音频盲审频谱图（`audio/check.py`）** — 响度 `-16.00 LUFS`，真峰值 `-4.82 dBTP`，0 削波：

![15 秒音频对数频率频谱图](docs/showcase/audio_spectrogram.png)

*`0–9 s` 室外鸟鸣与风声清晰延展至 16 kHz 并叠加草地/露台脚步瞬态；`9.1 s`（`threshold_in`）跨过门槛后，门窗遮挡滤波自然压暗室外高频，室内挂钟滴答声在 `10.5 s` 后平稳浮现。*

---

## 系统架构

```mermaid
flowchart TD
    subgraph S1["1. 契约与单一事实层"]
        A["Coding Agents（1 总控 + N 个 Subagent）"] --> B["CONTRACT.md 与 briefs/ 分工书"]
        B --> C["core/：layout · ground · wind · camera.json · events.json"]
    end

    subgraph S2["2. 多模块并行构建与零 GPU 门禁"]
        C --> D["work/AREA/build.py + tools/ph · acg · grime_lib"]
        D --> E["原子发布 publish/AREA.blend（一区一集合）"]
        E --> F["core/check.py（ASM_PROBE）+ core/clash.py（BVH 穿模）"]
    end

    subgraph S3["3. 灰盒容错总装、视觉审计与快照冻结"]
        F -->|"0 FAIL"| G["core/assemble.py（灰盒兜底）+ tools/sheet.py"]
        G --> H["CRITIC 对照真照片审计 <-> tools/msg.py 邮件返工闭环"]
        H -->|"审定通过"| I["render/freeze.py（scene_vN）-> render/batch.py（线性 EXR）"]
    end

    subgraph S4["4. 人眼光学洗片、3D 实录混音与封装出片"]
        I --> J["post/adapt.py + post/eye.py（人眼光学后期）"]
        K["audio/mix.py + audio/check.py（真录音空间混音 + 频谱盲审）"] --> L["post/encode.py（FFmpeg BT.709 H.264 + AAC MP4）"]
        J --> L
    end
```

---

## 核心防翻车工程机制

1. **单一事实来源（`core/`）**：空间坐标（`layout.py`）、地表高度（`ground.py`）、全局风场（`wind.py`，同一公式同时编译为 NumPy 数组与 Blender Geometry Nodes）及主时间轴（`camera.json`、`events.json`）统一收口，各 Agent 只 `import` 严禁手抄数字。
2. **一区一文件 + 灰盒自动兜底（`core/assemble.py`）**：每个区域独立原子发布一个同名顶层 Collection（`publish/<AREA>.blend`）。缺失或损坏的模块自动回退灰盒占位，绝不阻断其他 Agent 渲染。
3. **操作系统级队列锁（`tools/q.py`）**：采用文件字节锁（Windows `msvcrt` / POSIX `fcntl`）+ 物理内存/提交内存门禁 + Windows JobObject 监管子进程，彻底杜绝并发 Blender 爆显存、OOM 与残留僵尸进程。
4. **零 GPU 深度体检门禁（`core/check.py`）**：通过自定义零像素 `ASM_PROBE` 渲染引擎拿到 Cycles 同款求值结果，无需显卡即可拦截缺贴图（死亡芭比粉）、打包/绝对路径、法线/粗糙度误设 sRGB、物体越界、超面数/显存预算、未烘焙模拟与 Python 脚本驱动。
5. **确定性人眼光学后期（`post/eye.py`、`post/adapt.py`）**：直接处理场景线性半浮点 OpenEXR，实现 2D FFT CIE 失能眩光、引导滤波无光晕局部适应、明暗不对称瞳孔适应滞后、Naka-Rushton 视锥响应曲线、眨眼眼睑软阴影与确定性微细颗粒。
6. **100% 真实录音空间音频与盲审（`audio/`）**：严禁合成与 AI 生成音效。支持随头部四元数旋转的 3D 双耳空间化（实测 HRTF 或物理 Woodworth ITD/ILD + 头影滤波）、真实房间脉冲响应（RIR）卷积、门窗遮挡滤波、ITU-R BS.1770 响度母带与自动 STFT 频谱图绘制。

---

## 目录结构

```text
.
├── config.json                 # 全局工程配置（工具路径、GPU/内存门禁、片长、角色与预算）
├── CONTRACT.md                 # 团队宪法（所有 Agent 进场必读）
├── requirements.txt            # Python 依赖清单（numpy, scipy, opencv, OpenEXR, soundfile, pyloudnorm）
├── LICENSE                     # MIT 开源协议
├── README.md / README.zh-CN.md # 正式英文主文档与简体中文完整版
├── docs/showcase/              # 1080p 示例 MP4、接触表、光学前后对比图与音频频谱图
├── briefs/                     # 角色分工模板（5-Agent MVP 精简版 + team10/ 10-Agent 完整版）
├── tools/                      # 基础 CLI：doctor, env, q, msg, ph, acg, grime_lib, sheet, fetch_*
├── core/                       # 共享事实层与门禁：layout, ground, wind, settings, check, clash, visibility, assemble
├── post/                       # OpenEXR 读写、明暗适应、人眼光学后期、时序单测、FFmpeg 压片
├── audio/                      # 3D 空间 DSP 引擎、频谱/LUFS 盲审、混音模板与示例混音脚本
├── render/                     # 不可变快照冻结（freeze.py）与断点续传批渲（batch.py）
├── work/                       # 可复现示例场景源码（LIGHT, SHELL, EXTERIOR, DOOR, LIVING, LAWN, TREES_YARD, SOUND）
├── assets/                     # 外部素材隔离区 + OPEN_SOURCES.md 索引与 CREDITS.md 版权清单
└── review/                     # CRITIC 真实照片参考笔记与多轮记分牌
```

---

## 环境与硬件要求

- **操作系统**：Windows 10/11（主力验证平台，完整兼容中文路径；Linux/macOS 同样兼容核心脚本）
- **Python**：3.11 / 3.12+
- **Blender**：4.2 LTS 或 5.x LTS（已实测 **Blender 5.3.1**，同时兼容 4.x 经典 Action 与 5.x Slotted Action）
- **FFmpeg**：支持 `libx264` 与 `aac` 的常规发行版
- **推荐硬件**：
  - **GPU**：支持 OptiX/CUDA 的 NVIDIA RTX 显卡（推荐 12–24 GB VRAM，RTX 4090 实测约 1.4s/帧）
  - **内存**：32–64 GB RAM
  - **磁盘**：预留 30–50 GB 空闲空间（用于素材缓存、EXR 序列与冻结快照）

---

## 快速开始：从零复现 15 秒 1080p 成片

### 1. 克隆仓库并安装 Python 虚拟环境

```powershell
git clone https://github.com/Zgh332358/headless-cinema.git
cd headless-cinema

python -m venv venv
.\venv\Scripts\python.exe -m pip install --upgrade pip
.\venv\Scripts\python.exe -m pip install -r requirements.txt
```

### 2. 安装 Blender 与 FFmpeg，并执行一键体检

```powershell
winget install BlenderFoundation.Blender
winget install Gyan.FFmpeg

.\venv\Scripts\python.exe tools\doctor.py
```

确认输出 `READY: full pipeline ready for headless Blender rendering and encoding.` 即可继续（若装在自定义目录，在 `config.json` 中填入 `blender_exe` / `ffmpeg_exe`）。

### 3. 拉取合法开源真实素材（CC0 / Public Domain，免登录）

```powershell
.\venv\Scripts\python.exe core\camera_v0.py
.\venv\Scripts\python.exe tools\fetch_scene_assets.py
.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python tools\grime_lib.py
```

### 4. 构建并体检全部 7 个示例场景模块与 3D 音轨

```powershell
foreach ($area in @("LIGHT","SHELL","EXTERIOR","DOOR","LIVING","LAWN","TREES_YARD")) {
    .\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python "work\$area\build.py"
    .\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python core\check.py -- $area
}

# 跨区域 BVH 穿模与眼位净空检测
.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python core\clash.py -- --frames 1,120,240,360

# 生成 15 秒 3D 真实录音混音并输出频谱图盲审
.\venv\Scripts\python.exe work\SOUND\fetch_verified_audio.py
.\venv\Scripts\python.exe work\SOUND\slice_steps.py
.\venv\Scripts\python.exe audio\mix.py
.\venv\Scripts\python.exe audio\check.py audio\mix.wav --spec audio\mix_spec.png
```

### 5. 合帧预览 -> 快照冻结 -> 渲染 1080p EXR -> 人眼洗片 -> 压制 MP4

```powershell
# 1) 渲染 8 帧关键帧 EXR 预览并生成接触表
.\venv\Scripts\python.exe tools\q.py gpu --prio -- blender -b -Y --factory-startup --python core\assemble.py -- --frames 1,60,120,180,240,300,360,420 --scale 50 --spp 32 --exr --out stills\round_1_exr
.\venv\Scripts\python.exe post\adapt.py --from-exr stills\round_1_exr
.\venv\Scripts\python.exe post\still.py stills\round_1_exr --out stills\round_1_dev --jobs 4 --ext jpg
.\venv\Scripts\python.exe tools\sheet.py stills\round_1_dev stills\round_1_dev\sheet.jpg --cols 4 --tile-w 480

# 2) 冻结不可变快照并写入批渲审批标记
.\venv\Scripts\python.exe render\freeze.py v1
"Approved" | Set-Content render\APPROVED -Encoding UTF8

# 3) 450 帧 1080p 断点续传渲染 -> 人眼洗片 -> FFmpeg 封装最终 MP4
.\venv\Scripts\python.exe render\batch.py run --exr --spp 32 --scale 100 --start 1 --end 450 --chunk 50
.\venv\Scripts\python.exe post\adapt.py --from-exr render\frames_exr
.\venv\Scripts\python.exe post\still.py render\frames_exr --out render\developed --jobs 8 --ext png
.\venv\Scripts\python.exe post\encode.py --frames-dir render\developed --audio audio\mix.wav --out render\yard_to_living_1080p.mp4 --fps 30 --crf 16
```

---

## 创作自己的多 Agent 短片与成本控制

### 如何接入大模型？
本仓库**不硬编码任何模型 API Key**。只需在你常用的 Coding Agent 客户端（**Antigravity、Claude Code、T3 Code、Cursor** 等）中将本仓库根目录设为工作区，即可直接通过读写文件、执行终端与多模态读图能力驱动整套管线。

### 实战验证的低成本编排策略（节省 85%+ 额度）
如果把 10–20 个子 Agent 全部开满最高推理档位并行，单轮极易消耗几十至数百美元额度。建议采用本示例实测验证的**高低配策略**：
1. **小编制起步**：优先使用 5-Agent MVP（`briefs/01-asm.md` .. `05-critic.md`）或本示例的 **1 总控 + 6 Subagent** 编制，跑顺后再按 `briefs/team10/` 横向扩展。
2. **高推理模型用在刀刃上**：仅 `MANAGER`（定契约/拆任务）、`LIGHT`（光比定调）与 `CRITIC`（视觉审计）使用高推理档位。
3. **场景建造并行下放给轻量模型（`flash` 档）**：将 6 个场景区合并为 3 个并行轻量 Subagent，依靠 `core/check.py` 强制门禁、`tools/grime_lib.py` 做旧与 `post/eye.py` 光学洗片兜底品质，可将模型额度消耗压缩至全高推理方案的 **1/15–1/20**，且本地 GPU 渲染完全免费。

---

## 开源素材与版权合规说明

- 所有外部 3D 模型、PBR 贴图、HDRI、艺术画作与真实录音均仅从开放免登录来源获取（严禁爬取受限/验证码站点，严禁再分发受限原始音效包或将其用于 AI 训练）。
- 完整精选开源库索引见 **[assets/OPEN_SOURCES.md](assets/OPEN_SOURCES.md)**（涵盖 Poly Haven、ambientCG、Google Scanned Objects、Objaverse、Meta MHR、CMU Mocap、Cleveland/Met Museum、Sonniss GDC、Freesound/FSD50K、SADIE II HRTF、Aalto Motus RIR）。
- 内置示例使用的全部素材均为 **CC0 / Public Domain**，完整版权与来源记录在 **[assets/CREDITS.md](assets/CREDITS.md)**。

---

## 许可协议与致谢

- 本仓库的工作流脚本、角色模板与文档采用 **[MIT License](LICENSE)** 开源。
- 架构灵感源自 [RezAIT00/agent-demos (`prompts/backyard-pov`)](https://github.com/RezAIT00/agent-demos/tree/main/prompts/backyard-pov)。
- 感谢 Blender Foundation、OpenEXR、FFmpeg、Poly Haven、ambientCG、Cleveland Museum of Art Open Access、The Metropolitan Museum of Art Open Access 与 Wikimedia Commons 贡献者。
