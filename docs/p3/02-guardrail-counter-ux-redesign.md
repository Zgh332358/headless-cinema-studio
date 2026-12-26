# P3-2 · 历史安全围栏拦截累计次数交互与状态分层重构

> **优先级 / Priority**：`P3 · 控制台信息层级与防误判 UX 优化`
> **状态 / Status**：已实现并附单元测试（PR Branch: `feat/p3-guardrail-counter-ux`）
> **涉及模块**：`packages/harness/src/types.ts`、`packages/harness/src/runtime.ts`、`packages/harness/src/a2a.ts`、`src/types.ts`、`src/components/BotRosterSidebar.tsx`、`src/components/WorkflowGraphPane.tsx`、`src/components/BotConsolePane.tsx`、`packages/harness/test/p3-guardrail-ux.test.mjs`

---

## 一、问题现状与痛点

在多轮真实长片协作过程中，用户频繁反馈：**「看到角色旁边挂着红色数字/叹号，总以为它现在卡住或报错了」**。经排查，造成严重误解的根因有 3 点：

1. **历史累计与当前运行未拆分**：
   - `guardrailBlocks` 是 SQLite 永久累计的**历史总次数**（一旦发生过 1 次越权拦截，后续无论恢复正常、切分支还是隔天重开项目，该数字永远 > 0）。
2. **用“致命报错红”渲染“正常防护成功记录”**：
   - 左侧剧组列表（`BotRosterSidebar`）常驻红色 `[ShieldAlert 2]`；
   - 协同流程图折叠胶囊（`WorkflowGraphPane`）常驻红色 `!2`，视觉上与“报错感叹号”完全混淆；
   - 派活卡片（`BotConsolePane`）即便是 `GATE PASS` 也会挂红色 `Badge(fail) BLOCK×N`。
3. **手动零成本自测按钮污染生产计数**：
   - `testGuardrail()`（顶栏「测写路径围栏」「测 q.py 围栏」）原本直接执行 `bot.guardrailBlocks += 1`，用户只要点过两次演练测试，`总控导演` 侧边栏就被永久打上红色 `[🛡️ 2]` 疤痕。

---

## 二、重构设计方案

### 1. 运行时状态分层（`currentRunGuardrailBlocks` vs `guardrailBlocks`）
- **`guardrailBlocks`**（持久化历史审计总数）：保留在 SQLite `harness.db`，仅记录**真实生产运行期间**触发的围栏拦截次数，用于事后审计。
- **`currentRunGuardrailBlocks`**（内存级本轮运行计数）：
  - 每次发起新一轮对话/派活（`sendPrompt` / `runSubBotTurn`）或操作员 `abortBot` 时自动归零；
  - 仅在当次执行真实命中 `beforeToolCall` 或 `DISPATCH_LIMIT_EXCEEDED` 时递增；
  - 透传至 `getRosterSummary()` 与 `getWorkflowGraph()`。
- **自测演练零污染**：`testGuardrail()` 仅记录自测演练事件，**不再累加生产计数**。

### 2. 前端视觉层级重设计（故障红只给真阻塞，历史审计降噪为中性灰）

| 位置 | 旧设计（易误判为报错/卡死） | 新设计（严格区分「当前故障」与「历史防护」） |
| --- | --- | --- |
| **左栏剧组列表 (`BotRosterSidebar`)** | 只要 `guardrailBlocks > 0` 永远显示红色 `ShieldAlert + N` | **空闲/完工状态零红标**；仅 `status === "blocked"` 显示红标 `熔断/BLK`，`working` 且本轮拦截 > 0 显示琥珀色 `ShieldCheck`；历史累计移入 Hover Tooltip 中性灰审计栏 |
| **流程图折叠胶囊 (`WorkflowGraphPane`)** | 永远显示红色 `!N` | **彻底移除红色 `!N`**；仅真熔断显示红盾，运行中本轮拦截显示琥珀色 `ShieldCheck + N` |
| **流程图展开卡片 (`WorkflowGraphPane`)** | 历史次数显示红色 `ShieldAlert + N` | 真熔断显示红色 `ShieldAlert + 熔断`；历史次数改用中性暗灰 `ShieldCheck + N`（`#6d6a65`）+ 清晰 Tooltip 说明「非当前故障」 |
| **总控派活卡片 (`BotConsolePane`)** | 红色 `Badge(fail) BLOCK×N` | 琥珀色 `Badge(warn) FENCED×N` + 说明「围栏防护正常生效，不代表任务故障」 |

---

## 三、验证与回归测试

- 在 `packages/harness/test/harness.test.mjs` 新增 **Test #12**：
  - 验证 `testGuardrail()` 演练绝不污染 `guardrailBlocks` 和 `currentRunGuardrailBlocks`；
  - 验证真实围栏触发（如 20 次派活熔断）会同步递增 `guardrailBlocks` 与 `currentRunGuardrailBlocks`；
  - 验证开启新一轮运行或 `abortBot` 后 `currentRunGuardrailBlocks` 立即清零，同时历史 `guardrailBlocks` 完整保留并透传至 `getRosterSummary()` / `getWorkflowGraph()`。
- 运行 `npm run typecheck`、`npm run build`、`npm run test:harness` 全量通过。
