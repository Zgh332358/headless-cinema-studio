# P3-1 · Windows `bash` PowerShell 5.1 误报 & `edit` 工具换行符容错与诊断优化

> **优先级 / Priority**：`P3 · Agent 工具链鲁棒性与 Windows 体验打磨`
> **状态 / Status**：已实现并附单元测试（PR Branch: `fix/p3-windows-bash-edit-tools`）
> **涉及模块**：`packages/harness/src/runtime.ts`、`packages/harness/test/p3-windows-tools.test.mjs`

---

## 一、背景与真实线上复现记录

在真实 600 帧短片制作任务中，控制台连续出现两类极具误导性的红色 `Tool FAILED` 报错（实际上主流程并未损坏，但容易误导人类操作员，或诱导 Agent 误判失败而白白重跑整段 600 帧渲染）：

### 报错 1：`Tool FAILED <- bash`（Windows PowerShell 5.1 `2>&1` 导致 `NativeCommandError` 误报）

**现场日志**：

```text
Command failed: powershell -NoProfile -Command "Remove-Item -Recurse -Force stills\greybox_seq -ErrorAction SilentlyContinue; .\venv\Scripts\python.exe board\greybox_seq.py --spp 16 --scale 50 2>&1 | Select-Object -Last 6"
.\venv\Scripts\python.exe : D:\录像\headless cinema\core\assemble.py:240: DeprecationWarning: 'World.use_nodes' is expected to be removed in Blender 6.0
λ :1 ַ: 79
    + CategoryInfo          : NotSpecified: (... in Blender 6.0:String) [], RemoteException
    + FullyQualifiedErrorId : NativeCommandError

[aist#1:0/pcm_s24le @ 0000018aa65b2140] Guessed Channel Layout: stereo
[swscaler @ 0000018aa93b6500] deprecated pixel format used, make sure you did set range correctly
```

**根因分析**：
1. Python / Blender / FFmpeg 均已完整执行并成功产出全部 600 帧与 20 秒成片（退出码 `0`），仅向 `stderr` 打印了无害的 `DeprecationWarning` 与 FFmpeg 编码提示。
2. 在 **Windows PowerShell 5.1** 中，当原生 CLI 命令通过 **`2>&1 | Select-Object ...`** 合并错误流进入管道时，PowerShell 会将 `stderr` 包装成 `ErrorRecord`（`FullyQualifiedErrorId: NativeCommandError`），导致 `$?` 变为 `$false`，最终 `powershell.exe -Command` 返回 **退出码 1**，外层 Node `exec` / `execFile` 随即抛出 `Command failed`。
3. 中文 Windows 默认控制台代码页为 GBK（CP936），Node 按 UTF-8 解码 PowerShell 诊断输出时出现 `λ` 乱码。
4. 先前 `runtime.ts` 的 `looksLikePowerShell` 只匹配隐式 cmdlet，跳过了 Agent 自己显式书写的 `powershell -NoProfile -Command "..."`，导致两条路径均缺少保护。

### 报错 2：`Tool FAILED <- edit`（`oldText not found in file`）

**现场日志**：

```text
Tool -> edit {"path":"briefs/team10/PHASE3-ADDENDUM.md","oldText":"- Closed concourse and c..."}
Tool FAILED <- edit: oldText not found in file
```

**根因分析**：
1. 原 `editTool` 直接使用 `raw.includes(params.oldText)` + `raw.replace(params.oldText, params.newText)`：
   - **Windows CRLF vs LF 不兼容**：本地落盘文件常为 `\r\n`（CRLF），而 LLM 在 JSON 参数中几乎总是生成 `\n`（LF），造成完全相同文本却匹配失败。
   - **JS `String.prototype.replace` 替换串转义坑**：当 `newText` 含 `$&`、`$1` 等字符（常见于 Python/Shell 脚本或价格/正则文本）时，JS `.replace()` 会意外展开替换符。
   - **报错信息过于干瘪**：只返回 `"oldText not found in file"`，不提示文件总行数、换行符类型或最相近行号，Agent 往往连续盲猜失败两次后才重新 `read()`。

---

## 二、本次 PR 解决方案

### 1. `bashTool`：PowerShell UTF-8 + 真实 `$LASTEXITCODE` 保护
- 新增纯函数 `extractPowerShellInnerCommand(cmd)`：同时识别**隐式 PowerShell cmdlet 命令**与 Agent 显式调用的 **`powershell(.exe) / pwsh(.exe) ... -Command "..."`**（安全校验无外层未转义闭合引号，避免破坏 `&&` 链路）。
- 新增 `wrapWindowsPowerShellCommand(inner)`：
  - 强制 `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)` 与 `$OutputEncoding` 为 UTF-8，根治中文 Windows 乱码。
  - 执行前清零 `$global:LASTEXITCODE = $null`，执行后按真实状态退出：`if ($null -ne $global:LASTEXITCODE) { exit ([int]$global:LASTEXITCODE) } elseif ($?) { exit 0 } else { exit 1 }`。
  - **严格保留真实错误**：原生程序返回非零退出码（如 `exit 2`）或纯 PowerShell cmdlet 失败（如 `Get-Item` 找不到路径）依然准确返回非零失败，绝不吞掉真错。

### 2. `editTool`：无损 CRLF/LF 归一化 + 安全字面替换 + 相近行诊断
- 新增纯函数 `applyTextEdit(raw, oldText, newText)`：
  1. 优先精确字面匹配（`indexOf` + `slice` 拼接，彻底规避 JS `.replace` 的 `$&`/`$1` 展开陷阱）。
  2. 未命中时自动归一化 `\r\n -> \n` 再匹配，写回时**严格保留原文件的 CRLF/LF 风格**。
  3. 仍未命中时返回可读诊断（文件行数、CRLF/LF 类型、与首行最接近的 1-based 行号与内容片段），引导 Agent 一次修正。

---

## 三、验证与回归测试

- 在 `packages/harness/test/harness.test.mjs` 新增 **Test #12**：
  - 验证 `applyTextEdit` 的精确替换、`$` 字面量安全、CRLF 文件用 LF `oldText` 编辑后保留 CRLF、以及未命中时的相近行号诊断。
  - 验证 `extractPowerShellInnerCommand` 对显式与隐式 PowerShell 命令的解析，并在 Windows 上实测 PowerShell 5.1 运行 `2>&1 | Select-Object`：
    - 原生 stderr 警告 + `exit 0` -> 返回 `status = 0`（消除误报）；
    - 原生 stderr 错误 + `exit 2` -> 返回 `status = 2`（不吞真错）；
    - PowerShell cmdlet 失败 -> 返回 `status = 1`（不吞 cmdlet 错）。
- 运行 `npm run typecheck`、`npm run build`、`npm run test:harness` 全量通过。
