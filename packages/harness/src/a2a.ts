import fs from "node:fs";
import path from "node:path";
import { checkCompletionGate, parseCheckReport } from "./guardrails.js";
import type { ProjectSnapshot } from "./project-state.js";
import type {
  A2AAgentCard,
  A2ATaskState,
  BotDepartment,
  BotRole,
  BotRuntimeStatus,
  ConcurrencyRuntimeSnapshot,
  CrewPresetId,
  DispatchRecord,
  WorkflowEdge,
  WorkflowGraphSnapshot,
  WorkflowNode,
  WorkflowWaveInfo,
} from "./types.js";

export const A2A_PROTOCOL_VERSION = "0.2.5-cinema";

export interface BotWorkflowSource {
  role: BotRole;
  status: BotRuntimeStatus;
  costUsd: number;
  guardrailBlocks: number;
  currentRunGuardrailBlocks: number;
  modelLabel: string;
  lastError: string | null;
  workingStartedAt?: number | null;
  liveToolName?: string | null;
  liveActivity?: string;
  latestEventTitle?: string;
  latestEventTs?: number;
}

const WAVE_META: { wave: number; code: string; label: string; subtitle: string; keyArtifacts: string[] }[] = [
  {
    wave: 0,
    code: "W0",
    label: "剧本开发",
    subtitle: "编剧定叙事与感官节拍",
    keyArtifacts: ["script/SCREENPLAY.md"],
  },
  {
    wave: 1,
    code: "W1",
    label: "导演拆解与定标",
    subtitle: "分镜契约 · 坐标 · 光照与动态灰盒审批",
    keyArtifacts: ["script/SHOTLIST.md", "core/camera.json", "board/GREYBOX_APPROVED"],
  },
  {
    wave: 2,
    code: "W2",
    label: "主体骨架并行",
    subtitle: "建筑壳体 / 外立面 / 门 / 地形 / 主角骨架",
    keyArtifacts: ["publish/*.blend"],
  },
  {
    wave: 3,
    code: "W3",
    label: "置景动效与视听",
    subtitle: "室内陈设 / 植被生态 / 动画 / 光学 / 实录声",
    keyArtifacts: ["audio/mix.wav", "core/eye.json"],
  },
  {
    wave: 4,
    code: "W4",
    label: "总装与对抗审片",
    subtitle: "ASM 合帧样片 ⇄ CRITIC 真照打分定向打回",
    keyArtifacts: ["stills/ASM/", "review/SCOREBOARD.md"],
  },
  {
    wave: 5,
    code: "W5",
    label: "人工放行与成片交付",
    subtitle: "render/APPROVED → 冻结快照 → EXR 洗片 → MP4",
    keyArtifacts: ["render/APPROVED", "render/*.mp4"],
  },
];

export function inferDepartment(role: BotRole): BotDepartment {
  if (role.department) return role.department;
  const id = role.id.toUpperCase();
  if (id === "WRITER") return "development";
  if (role.isPrimary || id === "DIRECTOR" || id === "ASM") return "direction";
  if (["LIGHT", "SOUND", "CRITIC"].includes(id)) return "post_qa";
  if (["CAMERA", "BODY", "BODYANIM", "VISION"].includes(id)) return "character";
  if (["LAWN", "TREES", "PLANTS", "YARD", "HORIZON", "LIFE", "BUILDER-C"].includes(id)) return "garden";
  return "house";
}

export function inferWave(role: BotRole): number {
  if (typeof role.wave === "number" && role.wave >= 0 && role.wave <= 5) return role.wave;
  const id = role.id.toUpperCase();
  if (id === "WRITER") return 0;
  if (id === "DIRECTOR" || id === "LIGHT" || id === "CAMERA") return 1;
  if (id === "CRITIC" || id === "ASM") return 4;
  if (["SOUND", "VISION", "LIVING", "KITCHEN", "PROPS", "TREES", "PLANTS", "LIFE", "BODYANIM"].includes(id)) {
    return 3;
  }
  return 2;
}

export function mapDispatchToA2AState(rec: Pick<DispatchRecord, "status" | "ok" | "gateOk">): A2ATaskState {
  if (rec.status === "working") return "working";
  if (rec.ok && rec.gateOk) return "completed";
  if (rec.status === "blocked") return "rejected";
  if (rec.status === "needs_input" || !rec.gateOk) return "input-required";
  return "failed";
}

/**
 * Standard Google A2A-compatible Agent Card for each crew member, enriched with
 * Headless Cinema guardrails, wave dependency graph, and adversarial QA contract.
 */
export function buildA2AAgentCards(bots: BotWorkflowSource[], baseUrl: string): A2AAgentCard[] {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  return bots.map((b) => {
    const dept = inferDepartment(b.role);
    const wave = inferWave(b.role);
    return {
      protocolVersion: A2A_PROTOCOL_VERSION,
      id: b.role.id,
      name: b.role.name,
      title: b.role.title,
      description: b.role.description,
      url: `${cleanBase}/api/bots/${encodeURIComponent(b.role.id)}/prompt`,
      department: dept,
      wave,
      isPrimary: Boolean(b.role.isPrimary),
      isAdversarialSubAgent: b.role.isAdversarialSubAgent !== false && !b.role.isPrimary && b.role.id !== "WRITER" && b.role.id !== "CRITIC",
      model: b.modelLabel,
      status: b.status,
      capabilities: {
        streaming: true,
        asyncDispatch: true,
        autoRework: true,
        hardPathFence: true,
        hardCommandFence: true,
        zeroPrivilegeEscalation: true,
      },
      upstreamIds: b.role.upstreamIds || (wave > 1 ? ["DIRECTOR"] : []),
      outputArtifacts: b.role.outputArtifacts || b.role.areas.map((a) => `publish/${a}.blend`),
      allowedWritePrefixes: b.role.allowedWritePrefixes,
      requiredGate: b.role.requiredGate,
      budgetUsd: b.role.budgetUsd,
      costUsd: b.costUsd,
    };
  });
}

/** Top-level `/.well-known/agent.json` orchestrator card for A2A discovery. */
export function buildOrchestratorAgentCard(bots: BotWorkflowSource[], baseUrl: string) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    name: "Headless Cinema Studio Orchestrator",
    description:
      "Traditional film-production multi-agent 3D cinema harness (Screenwriter -> Director Breakdown -> Wave-gated Execution Departments -> Adversarial Critic Review -> Final Delivery) with code-enforced Pi guardrails.",
    url: `${cleanBase}/api/a2a/cards`,
    capabilities: {
      streaming: true,
      pushNotifications: true,
      stateTransitionHistory: true,
      adversarialReviewLoop: true,
      waveDependencyRouting: true,
    },
    authentication: {
      schemes: ["Bearer"],
    },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json", "image/jpeg"],
    agentsCount: bots.length,
    skills: [
      { id: "screenplay", name: "Wave 0 编剧剧本开发", description: "产出 script/SCREENPLAY.md 感官节拍剧本" },
      { id: "director-breakdown", name: "Wave 1 导演拆解与派活", description: "产出分镜脚本、CONTRACT.md 与并行 A2A 工单" },
      { id: "zone-production", name: "Wave 2–3 多部门并行制作", description: "室内/花园/人物/灯光/声音在代码级围栏内并行产出" },
      { id: "adversarial-critic", name: "Wave 4 对抗审片闭环", description: "ASM 合帧 + CRITIC 对照真照打分并定向打回返工" },
      { id: "final-delivery", name: "Wave 5 人工放行成片交付", description: "render/APPROVED → 冻结快照 → EXR 光学洗片 → MP4" },
    ],
  };
}

/**
 * Advisory Wave dependency check before dispatching a sub-bot over A2A.
 * Surfaces missing upstream film artifacts clearly without deadlocking legacy projects.
 */
export function checkWaveDependencies(
  projectRoot: string,
  targetRole: BotRole,
): { satisfied: boolean; warnings: string[] } {
  if (!projectRoot || !fs.existsSync(projectRoot)) {
    return { satisfied: true, warnings: [] };
  }
  const wave = inferWave(targetRole);
  const warnings: string[] = [];

  if (wave >= 2) {
    const hasContract =
      fs.existsSync(path.join(projectRoot, "CONTRACT.md")) ||
      fs.existsSync(path.join(projectRoot, "core", "layout.py"));
    if (!hasContract) {
      warnings.push("上游 Wave 1 产物缺失（尚未发现 CONTRACT.md 或 core/layout.py），建议先由导演完成剧本拆解与坐标定标。");
    }
  }
  if (targetRole.id === "CRITIC") {
    const hasStills =
      fs.existsSync(path.join(projectRoot, "stills", "ASM")) ||
      fs.existsSync(path.join(projectRoot, "stills", "greybox"));
    if (!hasStills) {
      warnings.push("上游样片缺失（stills/ASM 或 stills/greybox 为空），建议先由 ASM 合帧渲染样片再进入对抗审片。");
    }
  }

  return { satisfied: warnings.length === 0, warnings };
}

function hasAnyFileInDir(dirPath: string, ext?: string): boolean {
  if (!fs.existsSync(dirPath)) return false;
  try {
    const entries = fs.readdirSync(dirPath);
    if (!ext) return entries.length > 0;
    const lowerExt = ext.toLowerCase();
    return entries.some((f) => f.toLowerCase().endsWith(lowerExt));
  } catch {
    return false;
  }
}

function hasNonEmptyFile(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  try {
    return fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function hasSubstantiveScoreboard(filePath: string): boolean {
  if (!hasNonEmptyFile(filePath)) return false;
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const isStarterTemplate =
      raw.includes("Pending v1 publish") && raw.includes("Baseline layout & framing check only");
    if (!isStarterTemplate) return true;
    const hasVerdict = /\b(APPROVE_FOR_FREEZE|BLOCK_FREEZE|NEEDS_REWORK|REJECTED)\b/i.test(raw);
    const hasScoredRound = /\bround_[1-9]\b/i.test(raw);
    return hasVerdict || hasScoredRound;
  } catch {
    return false;
  }
}

/**
 * Compute the live Film Production + A2A Agent Collaboration Flowchart snapshot.
 * Directly answers: "Which stage is the project in right now, and which Agent is actively working?"
 */
export function buildWorkflowGraph(
  projectRoot: string,
  project: ProjectSnapshot | null,
  bots: BotWorkflowSource[],
  dispatches: DispatchRecord[],
  pendingDispatchIds: Set<string>,
  preset: CrewPresetId,
  concurrency?: ConcurrencyRuntimeSnapshot,
): WorkflowGraphSnapshot {
  const hasRoot = Boolean(projectRoot && fs.existsSync(projectRoot));

  const screenplayExists =
    hasRoot &&
    (hasNonEmptyFile(path.join(projectRoot, "script", "SCREENPLAY.md")) ||
      hasNonEmptyFile(path.join(projectRoot, "SCREENPLAY.md")));
  const shotlistExists =
    hasRoot && hasNonEmptyFile(path.join(projectRoot, "script", "SHOTLIST.md"));
  const cameraJsonExists =
    hasRoot && hasNonEmptyFile(path.join(projectRoot, "core", "camera.json"));
  const greyboxApprovedExists =
    Boolean(project?.phase.greyboxApproved) ||
    (hasRoot && fs.existsSync(path.join(projectRoot, "board", "GREYBOX_APPROVED")));
  const greyboxReadyExists =
    cameraJsonExists ||
    greyboxApprovedExists ||
    Boolean(project?.render.greyboxPrevisRel) ||
    (hasRoot && fs.existsSync(path.join(projectRoot, "stills", "greybox", "sheet.jpg")));
  const anyPublishBlend =
    Boolean(project?.checks.some((c) => c.blendExists)) ||
    (hasRoot && hasAnyFileInDir(path.join(projectRoot, "publish"), ".blend"));
  const contractExists =
    hasRoot &&
    (fs.existsSync(path.join(projectRoot, "CONTRACT.md")) ||
      shotlistExists ||
      fs.existsSync(path.join(projectRoot, "core", "layout.py")));
  // Template projects ship boilerplate CONTRACT.md & core/layout.py on Day 0, so only mark
  // DIRECTOR breakdown ready once genuine film breakdown / greybox / downstream work exists.
  const directorBreakdownDone =
    shotlistExists ||
    greyboxReadyExists ||
    (contractExists &&
      (anyPublishBlend ||
        dispatches.some((d) => d.parentBotId === "DIRECTOR" && d.botId !== "WRITER")));
  const asmStillsReady =
    hasRoot &&
    (hasAnyFileInDir(path.join(projectRoot, "stills", "ASM")) ||
      hasAnyFileInDir(path.join(projectRoot, "stills", "greybox")));
  const criticReady =
    hasRoot &&
    hasSubstantiveScoreboard(path.join(projectRoot, "review", "SCOREBOARD.md"));

  // Map latest dispatch per target bot
  const latestDispatchByBot = new Map<string, DispatchRecord>();
  for (const d of dispatches) {
    const key = d.botId.toUpperCase();
    const prev = latestDispatchByBot.get(key);
    if (!prev || d.createdAt > prev.createdAt) {
      latestDispatchByBot.set(key, d);
    }
  }

  const nodes: WorkflowNode[] = bots.map((b) => {
    const wave = inferWave(b.role);
    const dept = inferDepartment(b.role);
    const lastDsp = latestDispatchByBot.get(b.role.id.toUpperCase());

    let gateStatus: WorkflowNode["gateStatus"] = "NA";
    let gateHint = "";

    if (hasRoot) {
      if (b.role.requiredGate === "blender_check" && b.role.areas.length > 0) {
        const reps = b.role.areas.map((a) => parseCheckReport(projectRoot, a));
        const anyFail = reps.some((r) => r.status === "FAIL");
        const anyMissing = reps.some((r) => r.status === "MISSING");
        const anyWarn = reps.some((r) => r.status === "WARN");
        gateStatus = anyFail ? "FAIL" : anyMissing ? "MISSING" : anyWarn ? "WARN" : "PASS";
        if (anyFail) {
          gateHint = reps.filter((r) => r.status === "FAIL").map((r) => `${r.area} FAIL`).join(" · ");
        } else if (anyMissing) {
          gateHint = `待构建 ${b.role.areas.join(" / ")}`;
        } else if (anyWarn) {
          gateHint = reps.map((r) => `${r.area}:${r.status}`).join(" ");
        } else {
          gateHint = `门禁通过 · ${b.role.areas.join(" / ")}`;
        }
      } else if (b.role.requiredGate === "critic_verdict") {
        if (!criticReady) {
          gateStatus = "MISSING";
          gateHint = "待首轮审片打分";
        } else {
          const g = checkCompletionGate(projectRoot, b.role);
          gateStatus = g.ok ? "PASS" : "MISSING";
          gateHint = g.ok ? "审片门禁通过" : "待更新审片结论";
        }
      } else if (b.role.requiredGate !== "none") {
        const g = checkCompletionGate(projectRoot, b.role);
        gateStatus = g.ok ? "PASS" : "MISSING";
        if (g.ok) {
          gateHint = "门禁通过";
        } else if (b.role.requiredGate === "script_gate") {
          gateHint = "待撰写 script/SCREENPLAY.md";
        } else if (b.role.requiredGate === "breakdown_gate") {
          gateHint = "待输出分镜与空间契约";
        } else if (b.role.requiredGate === "asm_gate") {
          gateHint = "待合帧渲染样片";
        } else if (b.role.requiredGate === "audio_check") {
          gateHint = "待混音与频谱盲审";
        } else {
          gateHint = g.code;
        }
      } else if (b.role.id === "DIRECTOR") {
        gateStatus = directorBreakdownDone ? "PASS" : "MISSING";
        gateHint = directorBreakdownDone ? "分镜与定标就绪" : "待拆解剧本与定标";
      } else if (b.role.id === "VISION") {
        const eyeReady = fs.existsSync(path.join(projectRoot, "core", "eye.json"));
        gateStatus = eyeReady ? "PASS" : "MISSING";
        gateHint = eyeReady ? "eye.json 就绪" : "待标定光学";
      }
    }

    const isWorking =
      b.status === "working" ||
      Boolean(lastDsp && pendingDispatchIds.has(lastDsp.dispatchId));

    const currentTask = isWorking
      ? b.liveActivity || (b.liveToolName ? `Tool: ${b.liveToolName}` : lastDsp?.task || b.latestEventTitle || "正在执行任务...")
      : b.liveActivity || (lastDsp ? lastDsp.firstLine : b.latestEventTitle || "");

    return {
      id: b.role.id,
      name: b.role.name,
      title: b.role.title,
      department: dept,
      wave,
      isPrimary: Boolean(b.role.isPrimary),
      isCustom: Boolean(b.role.isCustom),
      isAdversarialSubAgent:
        b.role.isAdversarialSubAgent !== false &&
        !b.role.isPrimary &&
        b.role.id !== "WRITER" &&
        b.role.id !== "CRITIC",
      status: isWorking ? "working" : b.status,
      gateStatus,
      gateHint,
      areas: b.role.areas,
      upstreamIds: b.role.upstreamIds || [],
      outputArtifacts: b.role.outputArtifacts || [],
      modelLabel: b.modelLabel,
      costUsd: b.costUsd,
      guardrailBlocks: b.guardrailBlocks,
      currentRunGuardrailBlocks: b.currentRunGuardrailBlocks,
      currentTask: currentTask.slice(0, 140),
      workingStartedAt: isWorking ? (b.workingStartedAt ?? null) : null,
      liveToolName: isWorking ? (b.liveToolName ?? null) : null,
      lastDispatchId: lastDsp?.dispatchId,
      lastDispatchState: lastDsp ? mapDispatchToA2AState(lastDsp) : undefined,
      lastDispatchAttempts: lastDsp?.attempts,
      lastError: b.lastError,
    };
  });

  // Compute live Wave 0..5 statuses
  const waveNodesMap = new Map<number, WorkflowNode[]>();
  for (const n of nodes) {
    const arr = waveNodesMap.get(n.wave) || [];
    arr.push(n);
    waveNodesMap.set(n.wave, arr);
  }

  const waves: WorkflowWaveInfo[] = WAVE_META.map((wm) => {
    const wNodes = waveNodesMap.get(wm.wave) || [];
    const workingCount = wNodes.filter((n) => n.status === "working").length;
    const blockedCount = wNodes.filter((n) => n.status === "blocked" || n.status === "error" || n.gateStatus === "FAIL").length;
    const passable = wNodes.filter((n) => n.gateStatus !== "NA");
    const passedCount = passable.filter((n) => n.gateStatus === "PASS" || n.gateStatus === "WARN").length;

    let done = false;
    if (wm.wave === 0) {
      // Strictly require an actual screenplay artifact — never mark W0 100% done from template boilerplate!
      done = screenplayExists;
    } else if (wm.wave === 1) {
      done =
        directorBreakdownDone &&
        (passable.length === 0 || passedCount >= Math.max(1, passable.length - 1));
    } else if (wm.wave === 2 || wm.wave === 3) {
      done = passable.length > 0 && passedCount === passable.length;
    } else if (wm.wave === 4) {
      done = asmStillsReady && criticReady;
    } else if (wm.wave === 5) {
      done = Boolean(project?.phase.finalVideoReady);
    }

    let status: WorkflowWaveInfo["status"] = "pending";
    if (workingCount > 0) status = "active";
    else if (blockedCount > 0) status = "blocked";
    else if (done) status = "done";
    else if (wm.wave === 5 && (project?.render.approved || project?.render.frozenScene)) status = "active";
    else if (passedCount > 0) status = "active";

    const artifactChecks = wm.keyArtifacts.map((label) => {
      let ready = false;
      if (label === "script/SCREENPLAY.md") ready = screenplayExists;
      else if (label === "script/SHOTLIST.md") ready = shotlistExists;
      else if (label === "core/camera.json") ready = cameraJsonExists;
      else if (label === "CONTRACT.md") ready = hasRoot && fs.existsSync(path.join(projectRoot, "CONTRACT.md"));
      else if (label === "core/layout.py") ready = hasRoot && fs.existsSync(path.join(projectRoot, "core", "layout.py"));
      else if (label === "board/GREYBOX_APPROVED") ready = greyboxApprovedExists;
      else if (label === "publish/*.blend") ready = anyPublishBlend;
      else if (label === "audio/mix.wav") ready = Boolean(project?.audio.wavRel);
      else if (label === "core/eye.json") ready = hasRoot && fs.existsSync(path.join(projectRoot, "core", "eye.json"));
      else if (label === "stills/ASM/") ready = asmStillsReady;
      else if (label === "review/SCOREBOARD.md") ready = criticReady;
      else if (label === "render/APPROVED") ready = Boolean(project?.render.approved);
      else if (label === "render/*.mp4") ready = Boolean(project?.phase.finalVideoReady);
      return { label, ready };
    });

    const totalFrames = Math.max(1, project?.render.totalFrames || 1);
    const exrRatio = Math.min(1, (project?.render.exrCount || 0) / totalFrames);
    const devRatio = Math.min(1, (project?.render.developedCount || 0) / totalFrames);

    let progressPct = 0;
    if (wm.wave === 0) {
      progressPct = done ? 100 : workingCount > 0 ? 50 : 0;
    } else if (wm.wave === 5) {
      if (project?.phase.finalVideoReady) {
        progressPct = 100;
      } else {
        const w5Score =
          (project?.render.approved ? 15 : 0) +
          (project?.render.frozenScene ? 15 : 0) +
          Math.round(exrRatio * 35) +
          Math.round(devRatio * 25);
        progressPct = Math.min(99, w5Score);
      }
    } else if (done) {
      progressPct = 100;
    } else {
      const denom = Math.max(1, passable.length || wNodes.length);
      const effectiveDone = passedCount + workingCount * 0.35;
      progressPct = Math.min(99, Math.round((effectiveDone / denom) * 100));
    }

    const workingNames = wNodes.filter((n) => n.status === "working").map((n) => n.name);
    let activeStepLabel = "";
    if (workingNames.length > 0) {
      activeStepLabel = `执行中：${workingNames.slice(0, 3).join("、")}${workingNames.length > 3 ? ` 等 ${workingNames.length} 个` : ""}`;
    } else if (blockedCount > 0) {
      activeStepLabel = `${blockedCount} 项待修复 / 阻塞`;
    } else if (wm.wave === 5) {
      if (project?.phase.finalVideoReady) {
        activeStepLabel = `成片已交付（${project.render.videos.length} 个 MP4）`;
      } else if (project?.render.exrCount) {
        activeStepLabel = `EXR ${Math.round(exrRatio * 100)}% · 洗片 ${Math.round(devRatio * 100)}%`;
      } else if (project?.render.frozenScene) {
        activeStepLabel = `快照已冻结（${project.render.frozenScene}），待批渲`;
      } else if (project?.render.approved) {
        activeStepLabel = "已人工放行，待冻结快照与批渲";
      } else {
        activeStepLabel = "待人工写入 render/APPROVED 放行";
      }
    } else if (done) {
      const total = passable.length || wNodes.length;
      activeStepLabel =
        passedCount >= total
          ? `本阶段门禁全部通过（${passedCount}/${total}）`
          : `核心产物已就绪（${passedCount}/${total} 项门禁通过）`;
    } else if (passedCount > 0) {
      activeStepLabel = `已通过 ${passedCount}/${passable.length || wNodes.length} 项门禁`;
    } else {
      activeStepLabel = wm.subtitle;
    }

    return {
      wave: wm.wave,
      code: wm.code,
      label: wm.label,
      subtitle: wm.subtitle,
      status,
      progressPct,
      activeStepLabel,
      nodeIds: wNodes.map((n) => n.id),
      workingCount,
      blockedCount,
      passedCount,
      totalCount: passable.length || wNodes.length,
      artifacts: artifactChecks,
    };
  });

  // Weighted overall production progress across W0..W5
  const WAVE_WEIGHTS = [8, 12, 28, 22, 12, 18];
  const overallProgressPct = Math.min(
    100,
    Math.round(
      waves.reduce((acc, w, i) => acc + (w.progressPct * (WAVE_WEIGHTS[i] ?? 15)) / 100, 0),
    ),
  );

  // Determine the single primary active wave right now
  const activeWorking = nodes.filter((n) => n.status === "working");
  let currentWave = 0;
  if (activeWorking.length > 0) {
    currentWave = Math.min(...activeWorking.map((n) => n.wave));
  } else {
    const firstNotDone = waves.find((w) => w.status !== "done");
    currentWave = firstNotDone ? firstNotDone.wave : 5;
  }
  const currentWaveObj = waves.find((w) => w.wave === currentWave) || waves[0];

  // Build explicit A2A handoff edges (recent dispatches + adversarial rework loops)
  const edges: WorkflowEdge[] = [];
  const seenEdge = new Set<string>();

  for (const d of dispatches.slice(0, 16)) {
    const isActive = pendingDispatchIds.has(d.dispatchId) || d.status === "working";
    const isRework = d.attempts > 1 || (!d.gateOk && d.status !== "working");
    const key = `${d.parentBotId}->${d.botId}`;
    if (!seenEdge.has(key)) {
      seenEdge.add(key);
      edges.push({
        id: d.dispatchId,
        fromId: d.parentBotId,
        toId: d.botId,
        kind: isRework ? "rework" : "dispatch",
        state: mapDispatchToA2AState(d),
        active: isActive,
        label: isActive
          ? "A2A 执行中"
          : d.ok && d.gateOk
            ? `r${d.attempts} 验收通过`
            : `r${d.attempts} ${d.gateCode}`,
        attempts: d.attempts,
        ts: d.finishedAt || d.createdAt,
      });
    }
  }

  // Always show structural adversarial review link CRITIC -> DIRECTOR if both exist
  if (nodes.some((n) => n.id === "CRITIC") && nodes.some((n) => n.id === "DIRECTOR")) {
    edges.push({
      id: "edge_critic_loop",
      fromId: "CRITIC",
      toId: "DIRECTOR",
      kind: "adversarial_review",
      state: criticReady ? "completed" : "submitted",
      active: nodes.some((n) => n.id === "CRITIC" && n.status === "working"),
      label: "对抗审片定向打回",
      attempts: 1,
      ts: Date.now(),
    });
  }

  const gateNodes = nodes.filter((n) => n.gateStatus !== "NA");
  const passedGates = gateNodes.filter((n) => n.gateStatus === "PASS" || n.gateStatus === "WARN").length;
  const blockedBots = nodes
    .filter((n) => n.status === "blocked" || n.status === "error" || n.gateStatus === "FAIL")
    .map((n) => ({ id: n.id, name: n.name, reason: n.lastError || n.gateHint || n.status }));

  const activeWaves = waves.filter((w) => w.workingCount > 0).map((w) => w.wave);

  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    preset,
    updatedAt: Date.now(),
    summary: {
      overallProgressPct,
      currentWave,
      currentWaveCode: currentWaveObj.code,
      currentWaveLabel: currentWaveObj.label,
      activeWaves,
      activeWorkingBots: activeWorking.map((n) => ({
        id: n.id,
        name: n.name,
        wave: n.wave,
        task: n.currentTask,
        workingStartedAt: n.workingStartedAt ?? null,
        liveToolName: n.liveToolName ?? null,
      })),
      blockedBots,
      passedGates,
      totalGates: gateNodes.length,
      totalBots: nodes.length,
      adversarialSubAgents: nodes.filter((n) => n.isAdversarialSubAgent).length,
      totalDispatches: dispatches.length,
      activeDispatches: pendingDispatchIds.size,
      reworkDispatches: dispatches.filter((d) => d.attempts > 1).length,
      ...(concurrency ? { concurrency } : {}),
    },
    waves,
    nodes,
    edges,
    recentDispatches: dispatches.slice(0, 12).map((d) => ({
      dispatchId: d.dispatchId,
      fromId: d.parentBotId,
      toId: d.botId,
      toName: d.botName,
      state: mapDispatchToA2AState(d),
      attempts: d.attempts,
      gateOk: d.gateOk,
      gateCode: d.gateCode,
      costUsd: d.costUsd,
      firstLine: d.firstLine,
      ts: d.finishedAt || d.createdAt,
    })),
  };
}
