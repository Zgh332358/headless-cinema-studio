# Brief 02 — ENV & LIGHT（环境建模、材质做旧与物理光照）

你负责构建本片的完整物理环境（`publish/ENV.blend`）以及物理天空与日光照明（`publish/LIGHT.blend`，含 World）。
开工前必读：`CONTRACT.md`、`config.json`、`core/layout.py`、`core/ground.py`、`core/wind.py`、`stills/greybox/sheet.jpg`。

## 核心职责
1. **先查视距再建模**：读取 `core/camera.json`，按“离镜头最近距离 + 出镜时长”分配几何与贴图预算（1 m 内用高精建模与 4K，远景 1K + 实例化）。
2. **真素材做底料 + 程序化反素材库做旧**：
   - 使用 `tools/ph.py` 检索并下载 CC0 贴图、模型与纯天空 HDRI；非 Poly Haven 素材必须登记到 `assets/CREDITS.md`。
   - **禁止直接摆裸素材**：用代码编写统一灰尘/划痕/边缘磨损/色差节点，让每个物体的粗糙度、脏污与光比属于同一个真实世界。
   - 建筑墙面微起伏、木地板逐块色差与接缝、物体微歪斜与接触阴影全部程序化落位，严禁悬空与穿模。
3. **物理光比与亮度采样**：
   - 保持真实室外-室内光比（晴天户外约比室内亮 6–8 档）；如使用 HDRI，需将太阳方位与高度角对齐 `core/layout.py` 的 `SUN`。
   - 采样离散帧亮度表写给 `VISION`，协助 `ASM` 处理窗户玻璃透光优化（避免室内高噪点）。
4. **发布前强制体检**：先跑 `core/check.py -- ENV` 和 `core/check.py -- LIGHT`，零 `FAIL` 后原子写入 `publish/` 并邮件通知 `ASM,CRITIC`。
