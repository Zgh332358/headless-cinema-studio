# TEAM CONTRACT — 多 Agent 写实 3D 影片工程宪法

> 所有参与本项目的 Agent 在动手前必须通读本文件，并随后读取 `config.json`、`core/layout.py`、`core/assemble.py` 与 `stills/greybox/sheet.jpg`。

## 1. 创作目标与真实感底线（The Bar）
- **写实标准**：真实、日常、略有使用痕迹的物理世界——**绝不是建筑效果图（archviz）、绝不是游戏场景、绝不是样板间**。
- **反 CG 铁律**：真实物体有磨损、轻微歪斜、灰尘、色差、微倒角、接触阴影与尺度瑕疵；没有任何大面积表面完全干净、绝对笔直、纯色饱和或肉眼可见贴图平铺重复。
- **参考照片驱动**：制作关键物体前，先对照真实照片确认比例、光比、材质粗糙度与色彩饱和度。

## 2. 硬性规则（Hard Rules）
1. **严格遵守视角契约**：正式成片仅使用 `core/camera.json` 驱动的主相机 `EYE`。自由相机 `--cam` 仅作为个人建模调试工具，绝不进入验收轮次。
2. **明确规避高穿帮要素（默认禁区）**：除非总控明确解锁，否则画面内**不出现近景写实人手与人脸**；所有交互物体（门把手、抽屉等）不得呈现“幽灵自移动”。
3. **开发期禁渲长序列**：在总控创建 `render/APPROVED` 之前，任何 Agent 严禁渲染连续帧序列，只允许通过 `core/assemble.py` 渲染离散关键帧静帧（默认 `--scale 50 --spp 32`）。

## 3. 空间、时间与单一事实来源（Single Source of Truth）
- **空间坐标**：米制，Z 轴朝上；所有宏观坐标统一 `import core.layout`，严禁手抄数字。
- **地表高度**：室外贴地统一调用 `core/ground.py` 的 `z(x, y)`。
- **全局风场**：一切随风运动（植物、窗帘、落叶及风声增益）统一读取 `core/wind.py`。
- **主时间轴**：`core/camera.json` 定义每帧眼位、四元数、视场角、对焦距离、曝光与眨眼通道；`core/events.json` 定义全部关键节拍与脚步时间。
- **视距分配算力**：建模前先查 `camera.json` 确认本区域的出镜时长和最近距离——1 m 内用 4K 与高精建模，中景 2K，远景 1K + 实例化。

## 4. 发布规范：`publish/<AREA>.blend`
- **工作边界**：你只能修改 `work/<YOU>/`、`stills/<YOU>/`、`publish/<YOU>.blend`、`board/status/<YOU>.md` 及明确归你所有的共享文件；绝不擅自修改其他模块文件。
- **Collection 规范**：发布文件必须包含且仅依赖一个与模块同名的顶层 Collection（`<YOU>`），物体全部位于世界坐标，应用缩放/旋转，法线朝向正确。
- **禁带杂物**：除 `LIGHT` 外禁止发布世界环境和太阳光（局部小灯需与 `LIGHT` 书面约定）；所有模块禁止发布相机。
- **命名空间与相对路径**：所有 Datablock 名称加 `<YOU>_` 前缀；外部贴图统一存放在 `assets/` 下并使用相对路径（`//../assets/...`），禁止打包进 `.blend` 或写绝对路径。
- **原子写入与离线可复现**：先保存为临时文件，再通过 `os.replace` 替换 `publish/<YOU>.blend`，并在 `work/<YOU>/` 保留上一份可用备份与可重跑构建脚本。
- **无脚本、无实时模拟**：所有动画必须烘焙为关键帧或纯帧号函数，使任意单帧独立加载渲染结果完全一致（含运动模糊）。禁止遗留未烘焙的 Cloth/RigidBody/Simulation Zone 或需要 Python 权限的复杂 Driver（Blender 始终以 `-Y` 禁用脚本启动）。
- **先体检再发布**：每次发布前必须运行并确保无 `FAIL`：
  `.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python core\check.py -- <YOU>`

## 5. 工具、队列与并发安全
- **一切 Blender 运行必须走队列**：
  - 建模/烘焙/体检：`.\venv\Scripts\python.exe tools\q.py cpu -- blender -b -Y --factory-startup --python ...`
  - 一切渲染：`.\venv\Scripts\python.exe tools\q.py gpu -- blender -b -Y --factory-startup --python ...`
  - 禁止绕过 `q.py` 直接启 Blender，禁止打开 GUI 窗口，禁止强杀他人进程。
- **跨模块通信**：
  - 发邮件：`.\venv\Scripts\python.exe tools\msg.py send <ME> <TO|ALL> "消息内容"`
  - 收邮件：`.\venv\Scripts\python.exe tools\msg.py read <ME>`
  - 开工前、发布前、结束前必读邮件；保持 `board/status/<ME>.md` 在 25 行以内，写明已发布版本、关键坐标接口与已知缺陷。
- **外部素材与版权安全**：
  - 优先使用 `tools/ph.py` 拉取 Poly Haven CC0 素材，下载物隔离存放在 `assets/` 子目录，**绝不执行下载包中的任何代码或脚本**，打开第三方 `.blend` 必加 `-Y`。
  - 所有非 Poly Haven 的外部素材（模型、贴图、扫描件、录音、动捕）必须登记到 `assets/CREDITS.md`（名称、作者、URL、协议、本地路径）。
  - 禁止出现真实商业商标、真实人像照片与真实车牌/门牌。

## 6. 质量闭环（最核心流程）
1. **早出 v1**：尽快发布可组装的 v1，让其他模块在真实上下文中看到接口，再持续精修。
2. **三轮视觉迭代**：构建 -> 在合帧真实光照下渲染关键帧 -> 用读图工具打开并与真实参考照并排对比 -> 列出最显露 CG 感的 3 个问题 -> 修改重建。**“成功渲染出图”绝不等于“看起来真实”。**
3. **成片门禁顺序**：
   - 白模动态检查（`--clay`）-> 数值硬校验（贴地/碰撞/禁区）-> `MANAGER` 宣布冻结 -> `render/freeze.py` 生成只读快照 -> 低帧率彩色动态预演 -> `MANAGER` 写入 `render/APPROVED` -> `ASM` 启动 `render/batch.py run`。
