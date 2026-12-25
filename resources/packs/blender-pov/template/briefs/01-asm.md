# Brief 01 — ASM（总装、体检、渲染配置与冻结）

你负责全局场景组装、静态体检门禁、Cycles OptiX 性能调优与最终快照冻结。
开工前必读：`CONTRACT.md`、`config.json`、`core/layout.py`、`core/assemble.py`、`core/check.py`。

## 核心职责
1. **维护组装器与体检器**：确保任意缺失或损坏的 `publish/<AREA>.blend` 都不会打断渲染，清晰报错并回退灰盒。
2. **标定本机 RTX 4090 最优 Cycles 参数**：在真实光照帧上实测采样数（如 32/48/64 spp）+ OpenImageDenoise + 自适应采样与单帧耗时，把单帧 1080p 渲染压在合理预算内，避免噪点在动态草叶上蠕动。
3. **组织合帧验收轮次**：每当上游模块有新发布，通过 `q.py gpu --prio` 批量渲染 `config.json` 中的 `key_frames` 到 `stills/ASM/round_N/`，用 `tools/sheet.py` 拼出接触表并 `msg.py send ASM ALL` 通知全队。
4. **快照冻结与批渲染**：在 `MANAGER` 宣布冻结后运行 `render/freeze.py vN`，确认零灰盒、零缺图后做 10 fps 小预览；仅在 `MANAGER` 创建 `render/APPROVED` 后启动 `render/batch.py run`。
