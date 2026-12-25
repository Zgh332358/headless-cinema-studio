# `post/` — 人眼光学后期与成片封装（VISION）

本目录用于将 Blender Cycles 输出的**场景线性 Half-Float EXR**（`exposure=0`，带真实景深与 180° 运动模糊，无自带胶片颗粒/调色）转化为符合人类生理视觉的成片帧。

## 推荐后续工程化模块清单
1. `eye.py`：单帧纯函数（保证任何顺序渲染像素完全一致）
   - CIE 失能眩光（2D FFT 卷积散射）
   - 引导滤波局部明暗适应（保留高光窗口细节且无 HDR 光晕）
   - Naka-Rushton 视锥响应曲线 + 抑制荧光绿
   - 视野边缘轻度离焦 + 眨眼眼睑软阴影（读取 `camera.json` 的 `blink` 通道）
   - 亮度相关的微细颗粒（暗部略强，亮部极弱）
2. `adapt.py`：时序瞳孔/曝光适应曲线
   - 读取 `core/luminance.json` + `core/camera.json` -> 生成 `core/eye.json`（`pupil_mm`, `ev`）
   - 保证从室内走向室外时有 0.5–1.5s 过曝回落，回室内时有暗适应恢复，且单次快速扫视不引起画面呼吸闪烁
3. `still.py`：单张 EXR 快速洗片预览（供 `ASM`/`CRITIC` 使用）
4. `encode.py`：调用 `ffmpeg` 将洗片帧 + `audio/mix.wav` 封装为 BT.709 H.264 + AAC 48kHz `-16 LUFS` 成片
