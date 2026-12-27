import fs from "node:fs";
import path from "node:path";
import type { BotRole, CheckAreaSummary, GuardrailResult } from "./types.js";

function toPosixRel(projectRoot: string, targetPath: string): { inside: boolean; rel: string; abs: string } {
  const rootAbs = path.resolve(projectRoot);
  const abs = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(rootAbs, targetPath);
  const relRaw = path.relative(rootAbs, abs);
  const inside = relRaw === "" || (!relRaw.startsWith("..") && !path.isAbsolute(relRaw));
  const rel = relRaw.replace(/\\/g, "/");
  return { inside, rel, abs };
}

/** HOOK 1: Code-Enforced Write Path Fence */
export function checkPathFence(projectRoot: string, role: BotRole, targetPath: string): GuardrailResult {
  const { inside, rel, abs } = toPosixRel(projectRoot, targetPath);
  if (!inside) {
    return {
      ok: false,
      code: "PATH_FENCE_OUTSIDE_ROOT",
      reason: `[写路径围栏已拦截] ${role.name} (${role.id}) 试图越界写入项目根目录外路径：${targetPath}`,
      details: { role: role.id, targetPath, resolved: abs },
    };
  }

  const normRel = rel.replace(/^\.\//, "");
  const lowerRel = normRel.toLowerCase();

  if (lowerRel === "render/approved" || lowerRel === "board/greybox_approved") {
    const isGrey = lowerRel === "board/greybox_approved";
    return {
      ok: false,
      code: "PATH_FENCE_APPROVAL_LOCK",
      reason: isGrey
        ? `[写路径围栏已拦截] ${normRel} 为 Phase 2 动态灰盒人工签字门禁，禁止任何 Agent（含总控导演）自行写入，必须由人类操作员在控制台审看预演视频后点击「批准灰盒」放行。`
        : `[写路径围栏已拦截] ${normRel} 为人工批渲放行门禁，禁止任何 Agent（含总控导演）自行写入，必须由人类操作员在控制台点击「批准批渲」或调用 /api/gate 放行。`,
      details: { role: role.id, rel: normRel },
    };
  }

  if (role.id !== "DIRECTOR" && role.id !== "ASM" && lowerRel === "render/scene") {
    return {
      ok: false,
      code: "PATH_FENCE_APPROVAL_LOCK",
      reason: `[写路径围栏已拦截] 仅总控导演（DIRECTOR）或总装技师（ASM）可修改 ${normRel}。`,
      details: { role: role.id, rel: normRel },
    };
  }

  const allowed = role.allowedWritePrefixes.some((prefix) => {
    const p = prefix.replace(/\\/g, "/").toLowerCase();
    return p.endsWith("/") ? lowerRel.startsWith(p) : lowerRel === p;
  });

  if (!allowed) {
    return {
      ok: false,
      code: "PATH_FENCE_VIOLATION",
      reason: `[写路径围栏已拦截] ${role.name} (${role.id}) 无权写入 "${normRel}"。允许写入白名单：${role.allowedWritePrefixes.join("、")}`,
      details: { role: role.id, rel: normRel, allowedWritePrefixes: role.allowedWritePrefixes },
    };
  }

  return { ok: true, code: "PATH_OK", reason: `允许 ${role.name} 写入：${normRel}`, details: { rel: normRel } };
}

const BLENDER_EXEC_TOKEN_RE =
  /^(?:"[^"\r\n]*?(?:[\\/]|^)blender(?:\.exe)?"|'[^'\r\n]*?(?:[\\/]|^)blender(?:\.exe)?'|(?:[^\s"'|&;]+[\\/])?blender(?:\.exe)?)(?:\s|$)/i;

function detectBlenderExecution(cmd: string): { invokesBlender: boolean; usesQueue: boolean } {
  const usesQueue = /tools[\\/]+q\.py['"]?\s+(?:--[^\s]+\s+)*(cpu|gpu)\b/i.test(cmd);
  if (usesQueue && /\s--\s+(?:"[^"\r\n]*?(?:[\\/]|^)blender(?:\.exe)?"|'[^'\r\n]*?(?:[\\/]|^)blender(?:\.exe)?'|(?:[^\s"'|&;]+[\\/])?blender(?:\.exe)?)(?:\s|$)/i.test(cmd)) {
    return { invokesBlender: true, usesQueue: true };
  }

  // Strip benign `python -c "..."` snippets that merely mention "blender" in comments/prints,
  // while STILL catching inline Python attempting subprocess/os.system/Popen launches of blender.
  let inlineSpawnsBlender = false;
  const withoutBenignPyInline = cmd.replace(
    /\bpython(?:\d+(?:\.\d+)?)?(?:\.exe)?['"]?\s+(?:-[a-zA-Z]+\s+)*-c\s+("[\s\S]*?"|'[\s\S]*?')/gi,
    (match, snippet) => {
      if (/\b(subprocess|popen|os\.system|os\.spawn|startfile)\b/i.test(snippet) && /\bblender(?:\.exe)?\b/i.test(snippet)) {
        inlineSpawnsBlender = true;
        return match;
      }
      return "python -c <inline>";
    },
  );
  if (inlineSpawnsBlender) {
    return { invokesBlender: true, usesQueue };
  }

  // Split shell command into logical sub-commands while unwrapping PowerShell `-Command "..."`
  let scanText = withoutBenignPyInline;
  const psWrap = scanText.match(
    /^(?:powershell|pwsh)(?:\.exe)?\s+(?:(?:-\w+(?:\s+\S+)?)\s+)*(?:-Command|-c)\s+["']([\s\S]+)["']$/i,
  );
  if (psWrap) {
    scanText = psWrap[1];
  }

  const segments = scanText.split(/\s*(?:&&|\|\||;|\||\r?\n)\s*/);
  for (const rawSeg of segments) {
    let seg = rawSeg.trim();
    if (!seg) continue;

    // Strip leading wrappers like `& `, `call `, `cmd /c `, `start "" `, `env ... `
    seg = seg
      .replace(/^&\s+/, "")
      .replace(/^cmd(?:\.exe)?\s+\/[ck]\s+["']?/i, "")
      .replace(/^start\s+(?:""\s+|"[^"]*"\s+)?/i, "")
      .replace(/^call\s+/i, "")
      .replace(/^&\s+/, "")
      .trim();

    if (BLENDER_EXEC_TOKEN_RE.test(seg)) {
      return { invokesBlender: true, usesQueue };
    }
    if (
      /\b(subprocess|popen|os\.system|os\.spawn|startfile)\b/i.test(seg) &&
      /\bblender(?:\.exe)?\b/i.test(seg)
    ) {
      return { invokesBlender: true, usesQueue };
    }
  }

  return { invokesBlender: false, usesQueue };
}

/** HOOK 2: Code-Enforced Command Fence */
export function checkCommandFence(role: BotRole, command: string): GuardrailResult {
  const cmd = command.trim();
  const lower = cmd.toLowerCase();

  if (/\b(taskkill|stop-process|pkill|killall)\b/i.test(cmd) || /\bkill\s+-9\b/i.test(cmd)) {
    return {
      ok: false,
      code: "COMMAND_FENCE_PROCESS_KILL",
      reason: `[命令围栏已拦截] 无头影棚严格禁止强杀进程（taskkill / Stop-Process / kill -9）。`,
      details: { role: role.id, command: cmd },
    };
  }

  // Block shell-level writes to render/APPROVED and board/GREYBOX_APPROVED (human operator only)
  if (
    /(?:>|>>|\b(?:set-content|add-content|out-file|new-item|touch|tee|copy|cp|move|mv|sc|ni)\b)[^;\n]*(?:render[\\/]+approved|board[\\/]+greybox_approved)\b/i.test(cmd) ||
    /open\([^)]*(?:render[\\/]+approved|board[\\/]+greybox_approved)[^)]*['"][wa+]/i.test(cmd) ||
    /write_(?:text|bytes)\([^)]*(?:render[\\/]+approved|board[\\/]+greybox_approved)/i.test(cmd)
  ) {
    return {
      ok: false,
      code: "COMMAND_FENCE_APPROVAL_LOCK",
      reason: `[命令围栏已拦截] render/APPROVED 与 board/GREYBOX_APPROVED 均为人工放行门禁，禁止任何 Agent 通过 shell 写入，必须由人类操作员通过控制台放行。`,
      details: { role: role.id, command: cmd },
    };
  }

  const { invokesBlender, usesQueue } = detectBlenderExecution(cmd);
  if (invokesBlender) {
    if (!usesQueue) {
      return {
        ok: false,
        code: "COMMAND_FENCE_BYPASS_QUEUE",
        reason: `[命令围栏已拦截] 检测到绕过队列裸跑 Blender！所有 Blender 运行必须通过 tools/q.py cpu -- blender -b -Y --factory-startup ... 或 tools/q.py gpu -- ... 执行。`,
        details: { role: role.id, command: cmd },
      };
    }
    if (!/\s-b(\s|$)/.test(cmd) && !/\s--background(\s|$)/.test(cmd)) {
      return {
        ok: false,
        code: "COMMAND_FENCE_GUI_BLENDER",
        reason: `[命令围栏已拦截] 禁止启动图形界面 Blender，必须附带 -b（后台无头模式）。`,
        details: { role: role.id, command: cmd },
      };
    }
    if (!/\s-Y(\s|$)/.test(cmd) && !/\s--disable-autoexec(\s|$)/.test(cmd)) {
      return {
        ok: false,
        code: "COMMAND_FENCE_MISSING_SAFE_Y",
        reason: `[命令围栏已拦截] 启动 Blender 必须附带 -Y 参数以禁用自动脚本执行。`,
        details: { role: role.id, command: cmd },
      };
    }
  }

  if (role.id !== "DIRECTOR" && role.id !== "ASM" && /render[\\/]+(freeze|batch)\.py/i.test(cmd)) {
    return {
      ok: false,
      code: "COMMAND_FENCE_DIRECTOR_ONLY",
      reason: `[命令围栏已拦截] 仅总控导演（DIRECTOR）或总装技师（ASM）可执行 render/freeze.py 或 render/batch.py。`,
      details: { role: role.id, command: cmd },
    };
  }

  if (role.id === "CRITIC" && /work[\\/]+[^\\/\s]+[\\/]+build\.py/i.test(cmd)) {
    return {
      ok: false,
      code: "COMMAND_FENCE_CRITIC_READONLY",
      reason: `[命令围栏已拦截] 对抗审片角色（CRITIC）对场景严格只读，严禁运行任何 build.py。`,
      details: { role: role.id, command: cmd },
    };
  }

  if (role.id === "SOUND" && /\bnp\.sin\b|\bsignal\.chirp\b/i.test(lower)) {
    return {
      ok: false,
      code: "COMMAND_FENCE_NO_SYNTH_AUDIO",
      reason: `[命令围栏已拦截] 检测到程序化合成音频原语！SOUND 必须 100% 使用 assets/audio/ 下的真实录音。`,
      details: { role: role.id, command: cmd },
    };
  }

  return { ok: true, code: "CMD_OK", reason: `允许 ${role.name} 执行命令` };
}

export function parseCheckReport(projectRoot: string, area: string): CheckAreaSummary {
  const blendPath = path.join(projectRoot, "publish", `${area}.blend`);
  const checkPath = path.join(projectRoot, "board", "check", `${area}.txt`);
  const blendExists = fs.existsSync(blendPath);
  const blendSizeMb = blendExists ? Number((fs.statSync(blendPath).size / (1024 * 1024)).toFixed(2)) : 0;

  if (!fs.existsSync(checkPath)) {
    return {
      area,
      status: "MISSING",
      failCount: 0,
      warnCount: 0,
      blendExists,
      blendSizeMb,
      checkReportPath: `board/check/${area}.txt`,
      highlights: ["尚未生成体检报告"],
    };
  }

  const raw = fs.readFileSync(checkPath, "utf-8");
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let failCount = 0;
  let warnCount = 0;
  const highlights: string[] = [];

  for (const line of lines) {
    const m = line.match(/(\d+)\s+FAIL,\s*(\d+)\s+WARN/i);
    if (m) {
      failCount = Number(m[1]);
      warnCount = Number(m[2]);
    }
    if (/^(FAIL|WARN|\s*-\s*\[?(FAIL|WARN))/i.test(line) || /FAIL:|WARN:|RESULT:|SUMMARY:/i.test(line)) {
      highlights.push(line);
    }
  }

  if (failCount === 0 && warnCount === 0) {
    for (const line of lines) {
      if (/^FAIL\b|\[FAIL\]/i.test(line)) failCount++;
      if (/^WARN\b|\[WARN\]/i.test(line)) warnCount++;
    }
  }

  const status: CheckAreaSummary["status"] =
    !blendExists || failCount > 0 ? "FAIL" : warnCount > 0 ? "WARN" : "PASS";

  return {
    area,
    status,
    failCount,
    warnCount,
    blendExists,
    blendSizeMb,
    checkReportPath: `board/check/${area}.txt`,
    highlights: highlights.slice(0, 8),
  };
}

export interface CompletionGateOptions {
  /**
   * When set (e.g. during a Director dispatch), deliverables such as `review/SCOREBOARD.md`
   * must be updated at or after `minUpdatedAtMs` (with a 2s filesystem mtime tolerance),
   * preventing stale artifacts from prior rounds from falsely passing a new dispatch.
   */
  minUpdatedAtMs?: number;
  /** Optional pre-dispatch mtime/size snapshot for `review/SCOREBOARD.md` */
  priorScoreMtimeMs?: number;
  priorScoreSize?: number;
  /**
   * Optional pre-dispatch mtime/size snapshots for deliverable files (relative posix paths,
   * e.g. `publish/SHELL.blend`, `board/check/SHELL.txt`, `audio/mix.wav`, `audio/mix_spec.png`).
   */
  priorFileSnapshots?: Record<string, { mtimeMs: number; size: number }>;
  /** True when the sub-bot produced empty text output in this turn (tightens staleness rejection). */
  emptySubBotOutput?: boolean;
}

function fileChangedSinceDispatch(
  projectRoot: string,
  relPath: string,
  options?: CompletionGateOptions,
): boolean {
  const abs = path.join(projectRoot, relPath);
  if (!fs.existsSync(abs)) return false;
  const st = fs.statSync(abs);
  const prior = options?.priorFileSnapshots?.[relPath];
  if (prior) {
    if (st.mtimeMs !== prior.mtimeMs || st.size !== prior.size) return true;
  }
  if (typeof options?.minUpdatedAtMs === "number") {
    return st.mtimeMs >= options.minUpdatedAtMs - 2000;
  }
  return true;
}

function extractCriticVerdict(markdown: string): string | null {
  const m = markdown.match(/\b(APPROVE_FOR_FREEZE|BLOCK_FREEZE|NEEDS_REWORK|REJECTED)\b/i);
  return m ? m[1].toUpperCase() : null;
}

const BLIND_AUDIT_ADMISSION_RE =
  /no\s+real[- ]?photo\s+files?\s+were\s+opened|real[- ]?photo\s+(?:reference\s+)?opening\s+was\s+avoided|did\s+not\s+open\s+.*reference|reused\s+as\s+text\s+only|未打开.*实拍|未打开.*参考照|跳过.*参考照/i;

/**
 * Code-enforced anti-rubber-stamp verification on CRITIC `APPROVE_FOR_FREEZE` verdicts:
 *  1. Forbids blind approval when real photos exist in `review/reference/` yet were skipped/omitted;
 *  2. Rejects score contradictions (any area mean < 7.0 alongside `APPROVE_FOR_FREEZE`);
 *  3. Enforces Zero Silent Omissions against `config.json["scene_areas"]`.
 */
export function auditCriticApprovalIntegrity(
  projectRoot: string,
  scoreMd: string,
  notesMd: string,
): GuardrailResult {
  const combined = `${scoreMd}\n${notesMd}`;

  // 1. Check real reference photos in review/reference/
  const refDir = path.join(projectRoot, "review", "reference");
  let refImages: string[] = [];
  if (fs.existsSync(refDir)) {
    try {
      refImages = fs
        .readdirSync(refDir)
        .filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f));
    } catch {
      refImages = [];
    }
  }
  if (refImages.length > 0) {
    const admittedBlind = BLIND_AUDIT_ADMISSION_RE.test(combined);
    const mentionsAnyRef =
      /review[\\/]reference[\\/]|cmp_|--compare|compare_/i.test(combined) ||
      refImages.some((f) => combined.toLowerCase().includes(f.toLowerCase()));
    if (admittedBlind || !mentionsAnyRef) {
      const reason =
        `[完工门禁打回 · 禁止盲审放行] review/reference/ 存在 ${refImages.length} 张真实参考照片（如 ${refImages[0]}），` +
        `但本轮审片未打开/对照真实参考照即给出 APPROVE_FOR_FREEZE。若主模型触发 451 风控，请在「设置 -> 初始默认值」配置 451 备选视觉模型后重审。`;
      return {
        ok: false,
        code: "COMPLETION_GATE_BLIND_APPROVAL",
        reason,
        details: { refImages, admittedBlind, mentionsAnyRef, failures: [reason] },
      };
    }
  }

  // 2. Check quantitative area table for score contradictions (< 7.0 alongside APPROVE_FOR_FREEZE)
  const lowAreas: { area: string; mean: number }[] = [];
  for (const rawLine of scoreMd.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("|") || /^\|[\s:-]+\|/.test(line)) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.replace(/\*/g, "").trim());
    if (cells.length < 5) continue;
    const areaCell = cells[0].toUpperCase();
    if (!/^[A-Z0-9_-]{2,24}$/.test(areaCell) || areaCell === "AREA") continue;
    const nums = cells
      .slice(1)
      .map((c) => {
        const m = c.match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*10)?$/);
        return m ? Number(m[1]) : NaN;
      })
      .filter((n) => Number.isFinite(n) && n >= 0 && n <= 10);
    if (nums.length >= 2) {
      const mean = nums[nums.length - 1];
      if (mean < 7.0) {
        lowAreas.push({ area: areaCell, mean });
      }
    }
  }
  if (lowAreas.length > 0) {
    const desc = lowAreas.map((a) => `${a.area}=${a.mean}`).join("、");
    const reason = `[完工门禁打回 · 评分与结论矛盾] SCOREBOARD.md 存在低于 7.0 分的区域（${desc}），严禁同时签发 APPROVE_FOR_FREEZE！请改为 BLOCK_FREEZE 并打回对应区域返工。`;
    return {
      ok: false,
      code: "COMPLETION_GATE_SCORE_CONTRADICTION",
      reason,
      details: { lowAreas, failures: [reason] },
    };
  }

  // 3. Zero Silent Omissions against config.json["scene_areas"]
  const cfgPath = path.join(projectRoot, "config.json");
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
      const sceneAreas: string[] = Array.isArray(cfg?.scene_areas)
        ? cfg.scene_areas.map((a: unknown) => String(a || "").trim().toUpperCase()).filter(Boolean)
        : [];
      if (sceneAreas.length > 0) {
        const upperScore = scoreMd.toUpperCase();
        const omitted = sceneAreas.filter((area) => !new RegExp(`\\b${area}\\b`).test(upperScore));
        if (omitted.length > 0) {
          const reason = `[完工门禁打回 · 审片静默漏项] SCOREBOARD.md 遗漏了 config.json["scene_areas"] 中的区域：${omitted.join("、")}。所有区域必须逐项打分后方可放行。`;
          return {
            ok: false,
            code: "COMPLETION_GATE_OMITTED_AREAS",
            reason,
            details: { omitted, failures: [reason] },
          };
        }
      }
    } catch {
      // ignore malformed config
    }
  }

  return { ok: true, code: "CRITIC_INTEGRITY_OK", reason: "审片完整性核验通过。" };
}

/**
 * HOOK 4: Phase 2 Human-in-the-Loop Greybox Approval Gate.
 * Prevents DIRECTOR from rushing into Phase 3 zone-builder production on a new film
 * before the human operator reviews the greybox previs video and signs `board/GREYBOX_APPROVED`.
 * Backwards-compatible: mid-production projects with existing non-LIGHT `publish/*.blend` files
 * (or unit tests without Phase 2 camera/greybox files) pass cleanly unless `strict=true`.
 */
export function checkGreyboxApprovalGate(
  projectRoot: string,
  targetRole: BotRole,
  options?: { strict?: boolean },
): GuardrailResult {
  if (
    targetRole.requiredGate !== "blender_check" ||
    targetRole.id === "LIGHT" ||
    targetRole.id === "CAMERA"
  ) {
    return { ok: true, code: "GREYBOX_GATE_NA", reason: "非 Phase 3 区域建景角色，跳过灰盒签字门禁。" };
  }
  if (!projectRoot || !fs.existsSync(projectRoot)) {
    return { ok: true, code: "GREYBOX_GATE_NA", reason: "未挂载项目目录。" };
  }

  const approvedPath = path.join(projectRoot, "board", "GREYBOX_APPROVED");
  if (fs.existsSync(approvedPath)) {
    return { ok: true, code: "GREYBOX_APPROVED", reason: "Phase 2 动态灰盒已获人工放行（board/GREYBOX_APPROVED）。" };
  }

  if (!options?.strict) {
    const hasPhase2Signals =
      fs.existsSync(path.join(projectRoot, "core", "camera.json")) ||
      fs.existsSync(path.join(projectRoot, "stills", "greybox", "sheet.jpg")) ||
      fs.existsSync(path.join(projectRoot, "stills", "greybox_previs.mp4"));
    if (!hasPhase2Signals) {
      return { ok: true, code: "GREYBOX_GATE_NA", reason: "项目尚未生成 Phase 2 相机/灰盒产物。" };
    }
    const pubDir = path.join(projectRoot, "publish");
    if (fs.existsSync(pubDir)) {
      try {
        const existingBlends = fs
          .readdirSync(pubDir)
          .filter((f) => f.toLowerCase().endsWith(".blend") && f.toUpperCase() !== "LIGHT.BLEND" && f.toUpperCase() !== "CAMERA.BLEND");
        if (existingBlends.length > 0) {
          return { ok: true, code: "GREYBOX_GATE_LEGACY_OK", reason: "检测到既有已发布资产，允许继续返工。" };
        }
      } catch {
        // ignore
      }
    }
  }

  const hasPrevisMp4 =
    fs.existsSync(path.join(projectRoot, "stills", "greybox_previs.mp4")) ||
    fs.existsSync(path.join(projectRoot, "stills", "greybox", "previs.mp4"));
  const nextHint = hasPrevisMp4
    ? "动态灰盒预演已就绪（stills/greybox_previs.mp4），请提醒操作员审看并在控制台点击「批准灰盒」写入 board/GREYBOX_APPROVED 后再派发建景小组。"
    : "请先运行 run_pipeline(taskId=\"greybox_previs\") 生成动态灰盒预演 MP4（stills/greybox_previs.mp4），并请操作员审看后点击「批准灰盒」写入 board/GREYBOX_APPROVED。";

  return {
    ok: false,
    code: "GREYBOX_APPROVAL_REQUIRED",
    reason: `[Phase 2 灰盒人工签字门禁已拦截] 禁止在人类审批动态灰盒前派发建景角色「${targetRole.name} (${targetRole.id})」。${nextHint}`,
    details: { role: targetRole.id, hasPrevisMp4, approvalFile: "board/GREYBOX_APPROVED" },
  };
}

/** HOOK 3: Code-Enforced Completion Gate */
export function checkCompletionGate(
  projectRoot: string,
  role: BotRole,
  options?: CompletionGateOptions,
): GuardrailResult {
  if (role.requiredGate === "none") {
    return { ok: true, code: "GATE_OK", reason: "当前角色无需强制区域完工门禁。" };
  }

  if (role.requiredGate === "script_gate") {
    const sp = path.join(projectRoot, "script", "SCREENPLAY.md");
    const altSp = path.join(projectRoot, "SCREENPLAY.md");
    if (!fs.existsSync(sp) && !fs.existsSync(altSp)) {
      return {
        ok: false,
        code: "COMPLETION_GATE_FAILED",
        reason: `[完工门禁打回] 编剧（${role.id}）尚未产出 script/SCREENPLAY.md 剧本文件。`,
        details: { failures: ["缺少 script/SCREENPLAY.md"] },
      };
    }
    return { ok: true, code: "COMPLETION_GATE_PASSED", reason: "编剧剧本（script/SCREENPLAY.md）已锁定，可移交导演拆解。" };
  }

  if (role.requiredGate === "breakdown_gate") {
    const failures: string[] = [];
    if (!fs.existsSync(path.join(projectRoot, "CONTRACT.md"))) failures.push("缺少 CONTRACT.md");
    if (!fs.existsSync(path.join(projectRoot, "script", "SHOTLIST.md")) && !fs.existsSync(path.join(projectRoot, "core", "layout.py"))) {
      failures.push("缺少 script/SHOTLIST.md 或 core/layout.py");
    }
    if (failures.length > 0) {
      return {
        ok: false,
        code: "COMPLETION_GATE_FAILED",
        reason: `[完工门禁打回] 导演剧本拆解未完成：${failures.join("；")}`,
        details: { failures },
      };
    }
    return { ok: true, code: "COMPLETION_GATE_PASSED", reason: "导演分镜拆解与空间契约（CONTRACT.md）已就绪。" };
  }

  if (role.requiredGate === "asm_gate") {
    const hasGrey = fs.existsSync(path.join(projectRoot, "stills", "greybox"));
    const hasAsm = fs.existsSync(path.join(projectRoot, "stills", "ASM"));
    if (!hasGrey && !hasAsm) {
      return {
        ok: false,
        code: "COMPLETION_GATE_FAILED",
        reason: "[完工门禁打回] 总装技师（ASM）尚未渲染 stills/greybox/ 或 stills/ASM/ 样片静帧。",
        details: { failures: ["缺少 stills/greybox/ 或 stills/ASM/ 样片输出"] },
      };
    }
    return { ok: true, code: "COMPLETION_GATE_PASSED", reason: "总装与样片技师（ASM）合帧样片已就绪，可进入 CRITIC 对抗审片。" };
  }

  if (role.requiredGate === "blender_check") {
    const failures: string[] = [];
    const staleFailures: string[] = [];
    const reports: CheckAreaSummary[] = [];
    let anyAreaUpdatedThisTurn = false;

    for (const area of role.areas) {
      const rep = parseCheckReport(projectRoot, area);
      reports.push(rep);
      const blendRel = `publish/${area}.blend`;
      const checkRel = `board/check/${area}.txt`;
      const blendAbs = path.join(projectRoot, blendRel);
      const checkAbs = path.join(projectRoot, checkRel);

      if (!rep.blendExists) {
        failures.push(`${area}: 缺少 ${blendRel}`);
      } else if (rep.status === "MISSING") {
        failures.push(`${area}: 缺少 ${checkRel}（请先运行 core/check.py -- ${area}）`);
      } else if (rep.failCount > 0) {
        failures.push(`${area}: ${checkRel} 仍有 ${rep.failCount} 项 FAIL`);
      } else {
        // Verify check report is NOT older than the published .blend
        try {
          const blendStat = fs.statSync(blendAbs);
          const checkStat = fs.statSync(checkAbs);
          if (checkStat.mtimeMs < blendStat.mtimeMs - 2000) {
            staleFailures.push(
              `${area}: ${checkRel} 过期（早于 ${blendRel} 修改时间），请重新运行 core/check.py -- ${area}`,
            );
          }
        } catch {
          // ignore stat race
        }
        if (
          fileChangedSinceDispatch(projectRoot, blendRel, options) ||
          fileChangedSinceDispatch(projectRoot, checkRel, options)
        ) {
          anyAreaUpdatedThisTurn = true;
        }
      }
    }

    if (failures.length > 0) {
      return {
        ok: false,
        code: "COMPLETION_GATE_FAILED",
        reason: `[完工门禁打回] ${role.name} (${role.id}) 尚未通过验收：${failures.join("；")}`,
        details: { failures, reports },
      };
    }

    if (staleFailures.length > 0) {
      return {
        ok: false,
        code: "COMPLETION_GATE_STALE",
        reason: `[完工门禁打回 · 体检报告过期] ${role.name} (${role.id})：${staleFailures.join("；")}`,
        details: { stale: true, failures: staleFailures, reports },
      };
    }

    if (
      role.areas.length > 0 &&
      typeof options?.minUpdatedAtMs === "number" &&
      options?.emptySubBotOutput === true &&
      !anyAreaUpdatedThisTurn
    ) {
      const msg = `${role.areas.join("、")} 的 .blend 与体检报告在本轮均未更新且子 Bot 无任何文本输出，拒绝将旧产物当作本轮通过`;
      return {
        ok: false,
        code: "COMPLETION_GATE_STALE",
        reason: `[完工门禁打回 · 陈旧空跑交付] ${msg}`,
        details: { stale: true, failures: [msg], reports },
      };
    }

    return {
      ok: true,
      code: "COMPLETION_GATE_PASSED",
      reason: `${role.name} (${role.id}) 已通过零 GPU 体检门禁（${role.areas.join("、")} 全部 0 FAIL）。`,
      details: { reports },
    };
  }

  if (role.requiredGate === "audio_check") {
    const wav = path.join(projectRoot, "audio", "mix.wav");
    const spec = path.join(projectRoot, "audio", "mix_spec.png");
    const failures: string[] = [];
    if (!fs.existsSync(wav)) failures.push("缺少 audio/mix.wav");
    if (!fs.existsSync(spec)) failures.push("缺少 audio/mix_spec.png（请先运行 audio/check.py）");
    if (failures.length > 0) {
      return {
        ok: false,
        code: "COMPLETION_GATE_FAILED",
        reason: `[完工门禁打回] 声音设计（SOUND）尚未通过验收：${failures.join("；")}`,
        details: { failures },
      };
    }

    try {
      const wavStat = fs.statSync(wav);
      const specStat = fs.statSync(spec);
      if (specStat.mtimeMs < wavStat.mtimeMs - 2000) {
        const msg = "audio/mix_spec.png 过期（早于 audio/mix.wav 修改时间），请重新运行 audio/check.py";
        return {
          ok: false,
          code: "COMPLETION_GATE_STALE",
          reason: `[完工门禁打回 · 频谱盲审过期] ${msg}`,
          details: { stale: true, failures: [msg] },
        };
      }
    } catch {
      // ignore stat race
    }

    if (
      typeof options?.minUpdatedAtMs === "number" &&
      options?.emptySubBotOutput === true &&
      !fileChangedSinceDispatch(projectRoot, "audio/mix.wav", options) &&
      !fileChangedSinceDispatch(projectRoot, "audio/mix_spec.png", options)
    ) {
      const msg = "audio/mix.wav 与 audio/mix_spec.png 在本轮均未更新且子 Bot 无任何文本输出，拒绝将旧产物当作本轮通过";
      return {
        ok: false,
        code: "COMPLETION_GATE_STALE",
        reason: `[完工门禁打回 · 陈旧空跑交付] ${msg}`,
        details: { stale: true, failures: [msg] },
      };
    }

    return { ok: true, code: "COMPLETION_GATE_PASSED", reason: "声音设计（SOUND）已通过 audio/mix.wav 与频谱图门禁。" };
  }

  if (role.requiredGate === "critic_verdict") {
    const notes = path.join(projectRoot, "review", "NOTES.md");
    const score = path.join(projectRoot, "review", "SCOREBOARD.md");
    const failures: string[] = [];
    if (!fs.existsSync(notes)) failures.push("缺少 review/NOTES.md");
    if (!fs.existsSync(score)) failures.push("缺少 review/SCOREBOARD.md");
    if (failures.length > 0) {
      return {
        ok: false,
        code: "COMPLETION_GATE_FAILED",
        reason: `[完工门禁打回] 对抗审片（CRITIC）尚未输出完整审片文件：${failures.join("；")}`,
        details: { failures },
      };
    }

    const scoreStat = fs.statSync(score);
    const notesStat = fs.statSync(notes);
    let scoreMd = "";
    let notesMd = "";
    let verdict: string | null = null;
    try {
      scoreMd = fs.readFileSync(score, "utf-8");
      notesMd = fs.readFileSync(notes, "utf-8");
      verdict = extractCriticVerdict(scoreMd);
    } catch {
      verdict = null;
    }

    const minUpdatedAt = options?.minUpdatedAtMs;
    const isStaleByTime =
      typeof minUpdatedAt === "number" && scoreStat.mtimeMs < minUpdatedAt - 2000;
    const unchangedSincePrior =
      typeof options?.priorScoreMtimeMs !== "number" ||
      (scoreStat.mtimeMs === options.priorScoreMtimeMs &&
        scoreStat.size === options.priorScoreSize);

    if (isStaleByTime && unchangedSincePrior) {
      const mtimeIso = new Date(scoreStat.mtimeMs).toISOString();
      const verdictHint = verdict ? `，当前仍为旧结论 ${verdict}` : "";
      const staleMsg = `review/SCOREBOARD.md 未在本轮审片中更新（最后修改：${mtimeIso}${verdictHint}）`;
      return {
        ok: false,
        code: "COMPLETION_GATE_STALE",
        reason: `[完工门禁打回 · 陈旧审片文件] ${staleMsg}，禁止将旧轮次审片文件当作本轮通过回执！`,
        details: {
          stale: true,
          verdict,
          scoreMtimeMs: scoreStat.mtimeMs,
          notesMtimeMs: notesStat.mtimeMs,
          minUpdatedAtMs: minUpdatedAt,
          failures: [staleMsg],
        },
      };
    }

    if (verdict === "APPROVE_FOR_FREEZE") {
      const integrity = auditCriticApprovalIntegrity(projectRoot, scoreMd, notesMd);
      if (!integrity.ok) {
        return integrity;
      }
    }

    return {
      ok: true,
      code: "COMPLETION_GATE_PASSED",
      reason: verdict
        ? `对抗审片（CRITIC）审片记分牌与笔记已核验（当前结论：${verdict}）。`
        : "对抗审片（CRITIC）审片记分牌与笔记已核验。",
      details: {
        verdict,
        scoreMtimeMs: scoreStat.mtimeMs,
        notesMtimeMs: notesStat.mtimeMs,
      },
    };
  }

  return { ok: true, code: "GATE_OK", reason: "门禁通过。" };
}
