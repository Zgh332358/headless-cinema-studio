# Curated Open-Source Data & Asset Directory

所有来源均已由 `backyard-pov` 实战验证，面向长期工程复用，请严格遵守各自许可协议并登记到 `assets/CREDITS.md`。

## 1. 3D 扫描模型、PBR 材质与纯天空 HDRI
- **Poly Haven (CC0)** — https://polyhaven.com/  
  内置 CLI：`.\venv\Scripts\python.exe tools\ph.py search models|textures|hdris <关键词>`
- **NVIDIA SimReady Assets (CC-BY 4.0)** — https://huggingface.co/datasets/nvidia/simready-assets  
  3,285+ 真实米制 OpenUSD 3D 道具（家居、厨房、家电、仓储、工业工具、医疗、城市标牌）。内置离线目录检索与按需下载转 Cycles `.blend` 跨项目共享缓存（支持 `HF_ENDPOINT` 国内镜像，自动登记 CC-BY-4.0 署名至 `assets/CREDITS.md`）：  
  `.\venv\Scripts\python.exe tools\simready.py search <关键词>` / `get <asset_id>`
- **ambientCG (CC0)** — https://ambientcg.com/  
  内置 CLI：`.\venv\Scripts\python.exe tools\acg.py search <关键词>` / `get LeafSet024 2K JPG`
- **Google Scanned Objects (CC-BY 4.0)** — https://app.gazebosim.org/GoogleResearch  
  1,000+ 日常厨具/杯盘/家电/杂物高精度激光扫描件。
- **Objaverse / Sketchfab CC 子集 (CC0 / CC-BY 4.0)** — https://huggingface.co/datasets/allenai/objaverse  
  海量 LVIS 分类带贴图日常物体与自然史生物扫描件。
- **人体骨架与动捕**：
  - Meta Momentum Human Rig (Apache-2.0): https://github.com/facebookresearch/MHR
  - Blender Studio Human Base Meshes (CC0): https://www.blender.org/download/demo-files/
  - CMU Graphics Lab Mocap Database (免费公开使用): http://mocap.cs.cmu.edu/
- **开放馆藏艺术品（CC0，适合墙面挂画与地毯纹理）**：
  - Cleveland Museum of Art Open Access API: https://www.clevelandart.org/open-access
  - The Metropolitan Museum of Art Open Access: https://www.metmuseum.org/

## 2. 真实录音与实测声学物理数据（严禁合成与 AI 生成音效）
- **Sonniss #GameAudioGDC 年度包**（免版税影视可用；禁止单独再分发原始音频，禁止用于 AI 训练）  
  https://sonniss.com/gameaudiogdc （Archive.org 提供历年无损镜像）
- **Freesound & FSD50K (CC0 / CC-BY)**  
  https://freesound.org/ · https://zenodo.org/records/4060432
- **Adobe Audition 免费音效库**（免版税无压缩 WAV，可用于成片不可单独分发）  
  https://www.adobe.com/products/audition/offers/adobeauditiondlcsfx.html
- **Wikimedia Commons (CC0 / CC-BY)**  
  https://commons.wikimedia.org/
- **实测双耳 HRTF（SADIE II，Apache-2.0）**  
  https://www.york.ac.uk/sadie-project/database.html （放入 `assets/audio/hrtf/` 供 `audio/engine.py` 调用）
- **实测房间脉冲响应 RIR（Aalto Motus，CC-BY 4.0）**  
  https://zenodo.org/records/4923187 （放入 `assets/audio/rir/` 供 `audio/engine.py` 卷积室内混响）
