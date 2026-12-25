# Agent Briefs（角色说明书模板）

当前默认采用 **5-Agent 最小闭环 MVP**（适合验证工程架构与低成本迭代），后续可平滑拆分为原版 `backyard-pov` 的 **20-Agent 完整团队**。

## 当前 5-Agent 起步编制

| Brief | 角色名 | 负责产出 | 对应原版 20-Agent 中的合并模块 |
|---|---|---|---|
| [01-asm.md](01-asm.md) | `ASM` | `core/assemble.py`、`core/check.py`、合帧轮次静帧、冻结与批渲 | `ASM` |
| [02-env.md](02-env.md) | `ENV` (+ `LIGHT`) | `publish/ENV.blend`、`publish/LIGHT.blend`、素材抓取与做旧节点 | `SHELL` + `EXTERIOR` + `DOOR` + `LIVING` + `KITCHEN` + `PROPS` + `LAWN` + `TREES` + `PLANTS` + `YARD` + `HORIZON` + `LIGHT` |
| [03-camera-vision.md](03-camera-vision.md) | `CAMERA` + `VISION` | `core/camera.json`、`core/events.json`、`core/eye.json`、`post/` 人眼后期 | `CAMERA` + `VISION` |
| [04-sound.md](04-sound.md) | `SOUND` | `audio/mix.py`、`audio/mix.wav`、真录音检索与频谱/LUFS 校验 | `SOUND` |
| [05-critic.md](05-critic.md) | `CRITIC` | `review/reference/` 参考照、`review/SCOREBOARD.md`、多轮打回邮件 | `CRITIC` |

## 横向拆分扩展方法（5 Agent -> 20 Agent）
当某一块场景复杂度上升（例如草坪、树木、室内硬装需要独立迭代）：
1. 在 `config.json` 的 `agents`、`scene_areas`、`area_bounds`、`area_budgets` 中新增区域名（如 `SHELL`、`LAWN`、`TREES`）。
2. 复制一份 Brief 模板写清该区域的专属坐标接口与验收帧。
3. 无需修改 `tools/msg.py`、`core/check.py` 或 `core/assemble.py`，直接即可独立发布 `publish/<NEW_AREA>.blend`。
