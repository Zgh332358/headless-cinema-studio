# P1-1 · 修复子 Bot 吞掉 `stopReason="error"`、历史图片 451 上下文永久中毒与审片陈旧门禁假通过

> **优先级 / Priority**：`P1 · 核心多 Agent 派活可靠性与门禁真实性`
> **状态 / Status**：已实现并附回归单元测试（PR Branch: `fix/p1-subbot-error-451-stale-gate`）
> **涉及模块**：`packages/harness/src/runtime.ts`、`packages/harness/src/guardrails.ts`、`packages/harness/test/harness.test.mjs`

---

## 一、生产事故现场与根因链路

在 600 帧 v5 终审阶段，`DIRECTOR` 连续 4 次派发 `CRITIC`（含同步、异步与备用审片代理 `WRITER`），全部收到极具误导性的回执：
- `ok: true` / `gateCode: "COMPLETION_GATE_PASSED"`
- 实际回传正文：`"(子 Bot 无输出)"`（花费 `$0.00`）
- `review/SCOREBOARD.md` 仍停留在 2 小时前（11:53）的 v4 `BLOCK_FREEZE`

经只读取证 `.studio/harness.db` 与代码核查，这是一起**上游触发 + 3 个 Harness 侧工程 Bug 叠加**的完整故障链：

1. **上游触发**：`CRITIC`（07:14）与 `WRITER`（13:52）在 `read` 徐家汇街景实拍参考原图（`stills/ASM/xujiahui_exit_refs/exit_*.jpg`）后 4–5 秒内，`stepfun/step-5` 返回 `HTTP 451: The content you provided or machine outputted is blocked.`。
2. **Harness Bug #1（吞掉 `stopReason="error"`）**：
   - `@mariozechner/pi-agent-core` 遇到模型 `451/429/500` 时**不抛异常**，而是写入 `assistant(stopReason="error", errorMessage="451 ...")` 后正常 resolve `prompt()`。
   - 原 `runSubBotTurn()` 未检查 `stopReason === "error"` 或 `bot.status === "error"`，直接返回 `{ ok: true, text: "" }`；`dispatchBot()` 随即将状态改回 `done` 并把真正的 `451` 报错静默丢弃。
3. **Harness Bug #2（历史图片 base64 留在内存上下文导致永久 451 死锁）**：
   - 原 `compactMessagesForLlm()` 仅折叠旧工具文本，未卸载已完成旧回合 `toolResult` 中的 `type: "image"` base64 载荷，也未折叠被剥离错误轮次留下的连续 `user` 消息；
   - 导致 `CRITIC` 在 07:14 读入一次 `exit_12.jpg` 后，接下来 6 小时内连续 6 次新派活全部携带着内存里的同一批旧图片反复撞 `451`（2–15 秒秒死）。
4. **Harness Bug #3（`critic_verdict` 完工门禁只看文件存在，不验新鲜度与结论）**：
   - `checkCompletionGate()` 仅检查 `fs.existsSync("review/NOTES.md")` 和 `fs.existsSync("review/SCOREBOARD.md")`，未校验 `mtime` 是否晚于本次派活开始时间，也未解析 `SCOREBOARD.md` 内的 `VERDICT`，导致 11:53 的旧 v4 文件让 13:52 的 451 空跑拿到 `COMPLETION_GATE_PASSED`。

---

## 二、本次 PR 工程修复

### 1. 杜绝吞掉子 Bot 模型报错（`runtime.ts`）
- 新增 `inspectPiTurnOutcome(messages, startMsgIndex)`：扫描本轮消息中最后一条 `assistant` 的 `stopReason`、`errorMessage` 以及本轮刚读取的图片路径。
- `runSubBotTurn()` 发现 `stopReason === "error" | "aborted"` 或 `bot.status === "error" | "blocked"` 时，**强制返回 `{ ok: false, error }`**，绝不返回 `{ ok: true, text: "" }`。
- `ensurePiAgent` 的 `agent_end` 监听在 `bot.status === "error" | "blocked"` 时不再误发 `Completion Gate Verified`。
- `dispatchBot()` 在 `!runRes.ok` 时将门禁置为 `gateOk: false, gateCode: "SUBBOT_EXECUTION_FAILED"`，把真实错误透传给 `DIRECTOR` 与前端控制台。

### 2. 彻底根治历史图片 451 中毒死锁（`runtime.ts`）
- `compactMessagesForLlm()`：
  - 剥离 `stopReason === "error"` 与 `"aborted"` 的死回复，并折叠因此残留的连续孤立 `user` 提示；
  - 对**所有已完成旧回合（`idx < activeTurnUserIdx`）**中的 `image` base64 载荷自动卸载为轻量路径占位文本（**当前活跃回合内新读图片 100% 保留**），既省多模态 Token 又根除跨回合中毒。
- `isContentFilterError()` 自动隔离：当子 Bot 命中 `451` / 内容风控拦截时，自动回滚本轮 `br.messages`、卸载残留图片并重建干净 Pi `Agent`，并在返回给 `DIRECTOR` 的错误信息中**直接列出本轮刚读取的图片路径**，引导总控避开触发风控的参考图或切换视觉模型。

### 3. 审片完工门禁增加新鲜度校验与结论透出（`guardrails.ts` + `runtime.ts`）
- `checkCompletionGate(projectRoot, role, options)` 新增 `CompletionGateOptions`（`minUpdatedAtMs` / `priorScoreMtimeMs` / `priorScoreSize`）。
- `dispatchBot()` 派发 `critic_verdict` 角色前记录 `dispatchTurnStartedAt` 与原有 `SCOREBOARD.md` 的 `mtime/size`；若派活结束后文件未更新且早于本次派活（>2s 容差），强制返回 **`COMPLETION_GATE_STALE` (`ok: false`)** 并标明旧时间戳与旧 `VERDICT`。
- 门禁通过时一并提取并在 `reason` / `details.verdict` 中透出 `APPROVE_FOR_FREEZE` / `BLOCK_FREEZE` 等结论。

---

## 三、回归验证

- `packages/harness/test/harness.test.mjs` 新增 **Test #12** 覆盖：
  1. `inspectPiTurnOutcome` 精准捕获 `stopReason="error"`（451）与读取的图片路径；
  2. `compactMessagesForLlm` 自动卸载历史已完成回合的 `image` base64 并保留当前活跃回合图片、折叠孤立失败 `user` 轮次；
  3. `checkCompletionGate` 对陈旧（2 小时前）`SCOREBOARD.md` 返回 `COMPLETION_GATE_STALE`（拒绝假通过），更新文件后返回 `COMPLETION_GATE_PASSED` 并透出 `APPROVE_FOR_FREEZE`；
  4. `dispatchBot` 在子 Bot 失败时绝不返回 `COMPLETION_GATE_PASSED`（返回 `SUBBOT_EXECUTION_FAILED` + 真实错误信息），以及陈旧 `SCOREBOARD.md` 触发自动打回。
