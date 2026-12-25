# `audio/` — 真实录音与 3D 空间混音（SOUND）

## 核心原则（源自 `backyard-pov`）
1. **100% 真实录音，零合成/零 AI 生成音效**：优先使用 Sonniss GDC 免版税音效包、Freesound CC0/CC-BY、Adobe Audition 免费音效库、Wikimedia Commons。所有文件登记进 `assets/CREDITS.md`。
2. **程序化离线混音（`mix.py` + `engine.py`）**：48 kHz float32，全程脚本可重跑；一旦 `core/events.json` 或 `core/camera.json` 节奏调整，直接重跑脚本重新对齐。
3. **物理空间化**：
   - 结合 `core/camera.json` 头部朝向 + 实测 HRTF（如 SADIE II KU100）做双耳 3D 定位；
   - 室内卷积真实房间脉冲响应（如 Aalto Motus RIR），室外走干声 + 随 `core/wind.py` 阵风调制的风声层；
   - 门窗开关角度实时调制内外遮挡低通滤波器与立体声宽度。
4. **无听觉盲审验证**：
   - 导出全片及分轨频谱图并用多模态读图检查（排除爆音、循环接缝、底噪、意外人声、截断）；
   - 数值校验全部脚步起音与画面帧误差 `< 15 ms`；
   - 响度控制：`Integrated ≈ -16 LUFS`，`True Peak < -1.5 dBTP`。
