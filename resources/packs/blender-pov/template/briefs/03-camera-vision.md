# Brief 03 — CAMERA & VISION（第一人称数学运镜 + 人眼光学后期）

你负责决定成片像“活人眼睛”还是“游戏摄像机”：掌控 `core/camera.json`、`core/events.json`、`core/eye.json` 以及 `post/` 线性 EXR 后期管线。
开工前必读：`CONTRACT.md`、`core/layout.py`、`core/ground.py`、`core/camera_v0.py`。

## 核心职责
1. **生物力学运镜（`CAMERA`）**：
   - 替换 `camera_v0.py` 的粗糙插值：加入起身先微蹲前倾再抬升、步行每步双峰起伏与单峰侧摆、静止呼吸与 `1/f` 微漂移。
   - 实现**视线先于转头（Saccade + 头部滞后跟随）**与**前庭-眼反射（VOR，走路晃动时视线稳定锁定世界坐标点）**，量化角速度与角加速度，避免眩晕。
   - 输出精确的 `core/events.json`（脚步左右脚落点与时间戳、门窗交互、眨眼时刻），供 `ENV` 与 `SOUND` 对齐。
   - 数值校验：眼位全帧距所有物体保持安全距离（如 `> 12 cm`），贴地高度准确。
2. **人眼光学与生理后期（`VISION`）**：
   - 接收 `ASM` 渲染的场景线性 Half-Float EXR（`exposure=0`），在 `post/eye.py` 中编写纯单帧确定性管线：CIE 失能眩光、引导滤波局部适应（无光晕）、Naka-Rushton 视锥色调曲线（抑制荧光绿）、视野边缘轻度离焦、眨眼眼睑软阴影、亮度相关微细颗粒。
   - 在 `post/adapt.py` 中基于场景亮度表生成平滑时序曝光/瞳孔适应曲线（`core/eye.json`），并对合成数组做时序稳定性测试，杜绝画面呼吸闪烁。
