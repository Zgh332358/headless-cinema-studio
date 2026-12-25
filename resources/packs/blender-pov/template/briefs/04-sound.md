# Brief 04 — SOUND（100% 真实录音与 3D 空间混音）

你负责整部片子的完整音轨（`audio/mix.wav`，48 kHz 立体声，时长严格等于 `FRAMES / FPS`）。
开工前必读：`CONTRACT.md`、`core/layout.py`、`core/wind.py`、`core/events.json`、`core/camera.json`。

## 核心职责
1. **硬规则：100% 真实录音，零合成/零 AI 音频**：
   - 仅从免登录合规开源库抓取真实录音（Sonniss GDC、Freesound CC0/CC-BY、Adobe SFX、Wikimedia 等），严禁合成音效、严禁音乐和人声。
   - 每条实录音频必须登记到 `assets/CREDITS.md`（文件名、作者、URL、协议）。
2. **程序化可重跑混音（`audio/mix.py`）**：
   - 按 `core/events.json` 的精确帧对齐每一步脚步（同材质准备 6–8 条不同录音，绝不连续重复同一采样）、衣物摩擦与门窗机械声。
   - 结合 `core/camera.json` 头部四元数做空间定位（优先实测 HRTF 如 SADIE II）；室内卷积实测房间脉冲响应（RIR），室外干声 + 随 `core/wind.py` 阵风调制的风声与环境层；门窗开合角度实时驱动低通遮挡滤波器与声场宽度变化。
3. **盲审质检（你听不到声音，必须用数据验收）**：
   - 导出全片及各 Stem 频谱图并用读图工具检查（无爆音、无底噪、无循环接缝、无意外人声、无低码率高频截断）。
   - 数值校验所有关键起音与画面事件误差 `< 15 ms`；响度控制在 `-16 LUFS` 附近，`True Peak < -1.5 dBTP`。
