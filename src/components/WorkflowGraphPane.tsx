import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Film,
  Gauge,
  Layers,
  Minus,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Terminal,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import { cn, fmtTime } from "../lib/utils";
import type {
  A2ATaskState,
  CrewPresetId,
  PipelineJobSnapshot,
  PipelineTaskId,
  ProjectSnapshot,
  WorkflowGraphSnapshot,
  WorkflowNode,
  WorkflowWaveInfo,
} from "../types";
import { Badge, Button } from "./ui/primitives";

interface WorkflowGraphPaneProps {
  workflow: WorkflowGraphSnapshot | null;
  project: ProjectSnapshot | null;
  pipelineJobs: PipelineJobSnapshot[];
  activeBotId: string;
  onSelectBot: (botId: string) => void;
  onConfigureBot: (botId: string) => void;
  onAbortBot: (botId: string) => Promise<void>;
  onUpdateConcurrency: (patch: { maxConcurrentDispatches?: number }) => Promise<boolean>;
  onSwitchPreset: (preset: CrewPresetId) => Promise<void>;
  onSyncRosterAreas?: () => Promise<void>;
  onSelectStageTab: (tab: string) => void;
  onRefreshState: () => Promise<void>;
}

const A2A_STATE_STYLE: Record<A2ATaskState, { label: string; cls: string }> = {
  submitted: {
    label: "SUBMITTED",
    cls: "border-[var(--hc-border)] bg-[var(--hc-tray)] text-[var(--hc-text-2)]",
  },
  working: {
    label: "WORKING",
    cls: "border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] text-[var(--hc-accent-text)]",
  },
  "input-required": {
    label: "REWORK",
    cls: "border-[var(--hc-warn-border)] bg-[var(--hc-warn-soft)] text-[var(--hc-warn-text)]",
  },
  completed: {
    label: "DONE",
    cls: "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]",
  },
  failed: {
    label: "FAIL",
    cls: "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)]",
  },
  rejected: {
    label: "BLOCKED",
    cls: "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)]",
  },
};

const WAVE_SHORT_LABELS: Record<number, { zh: string; en: string }> = {
  0: { zh: "剧本开发", en: "Script" },
  1: { zh: "导演定标", en: "Direct" },
  2: { zh: "主体骨架", en: "Core 3D" },
  3: { zh: "置景视听", en: "Dress" },
  4: { zh: "总装审片", en: "Review" },
  5: { zh: "放行交付", en: "Deliver" },
};

function mapPipelineTaskToWave(taskId: PipelineTaskId): number {
  switch (taskId) {
    case "doctor":
    case "greybox":
    case "greybox_previs":
      return 1;
    case "check_area":
    case "clash":
      return 2;
    case "audio_check":
      return 3;
    case "freeze":
    case "batch_test":
    case "batch_run":
    case "develop":
    case "encode":
      return 5;
    default:
      return 5;
  }
}

/** Filter out noisy idle boilerplate so only genuine live activity shows on cards. */
function cleanLiveActivity(text?: string | null): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("Pi 内核就绪") ||
    trimmed.startsWith("已切换项目工作区") ||
    trimmed.startsWith("已保存「") ||
    trimmed.startsWith("已更新「")
  ) {
    return null;
  }
  return trimmed;
}

function fmtElapsed(startedAt: number | null | undefined, nowMs: number): string | null {
  if (!startedAt || startedAt <= 0) return null;
  const sec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function nodeSignalDot(node: WorkflowNode): string {
  if (node.status === "working") {
    return "bg-[var(--hc-accent)] shadow-[0_0_0_3px_var(--hc-accent-soft)] animate-pulse";
  }
  if (node.gateStatus === "FAIL" || node.status === "blocked" || node.status === "error") {
    return "bg-[var(--hc-fail)]";
  }
  if (node.gateStatus === "WARN") return "bg-[var(--hc-warn)]";
  if (node.gateStatus === "PASS") return "bg-[var(--hc-ok)]";
  return "bg-[var(--hc-dot-subtle)]";
}

function waveBarColor(wave: WorkflowWaveInfo, isLive: boolean): string {
  if (isLive) return "bg-[var(--hc-accent)]";
  if (wave.status === "blocked") return "bg-[var(--hc-fail)]";
  if (wave.status === "done" || wave.progressPct >= 100) return "bg-[var(--hc-ok)]";
  if (wave.progressPct > 0) return "bg-[var(--hc-text-2)]";
  return "bg-transparent";
}

/**
 * Video-Calibrated Dot-Matrix Micro-Visualizer (inspired by FinTrack's dot-matrix bar chart):
 * Each wave renders a crisp 5-row × 4-column tactile dot grid:
 * - Active / Running wave: vibrant coral-orange animated dots ("哪里在做事情亮那里")
 * - Completed wave: calm emerald green dots
 * - Blocked wave: crisp rose dots
 * - Idle / 0% wave: quiet cool-gray neutral dots (never falsely glowing!)
 */
function WaveDotMatrix({
  progressPct,
  isLive,
  isDone,
  isBlocked,
}: {
  progressPct: number;
  isLive: boolean;
  isDone: boolean;
  isBlocked: boolean;
}) {
  const rows = 5;
  const cols = 4;
  // Subtle organic column profile so the matrix feels rhythmic rather than robotic
  const colHeights = [0.78, 1.0, 0.9, 0.68];

  return (
    <div className="flex items-end justify-center gap-[4px] py-1" aria-hidden="true">
      {colHeights.map((mult, cIdx) => {
        const effectivePct = isLive
          ? Math.max(45, progressPct)
          : isBlocked
            ? Math.max(25, progressPct)
            : progressPct;
        const litRows = isDone
          ? rows
          : Math.round((Math.min(100, effectivePct) / 100) * rows * mult);

        return (
          <div key={cIdx} className="flex flex-col-reverse gap-[3.5px]">
            {Array.from({ length: rows }).map((_, rIdx) => {
              const isLit = rIdx < litRows;
              let color = "var(--hc-dot-idle)";
              if (isLit) {
                if (isLive) color = "var(--hc-dot-active)";
                else if (isBlocked) color = "var(--hc-dot-fail)";
                else if (isDone) color = "var(--hc-dot-done)";
                else color = "var(--hc-text-3)";
              }
              return (
                <span
                  key={rIdx}
                  className={cn(
                    "h-[4.5px] w-[4.5px] rounded-full transition-colors duration-300",
                    isLit && isLive && "hc-dot-pulse",
                  )}
                  style={{
                    backgroundColor: color,
                    ...(isLit && isLive
                      ? { animationDelay: `${(cIdx * 130 + rIdx * 90) % 900}ms` }
                      : {}),
                  }}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Video-Calibrated Studio Production Status & Active-Only Workflow Monitor:
 * - Strictly honors "哪里在做事情亮那里" — zero fake active glow when idle!
 * - Hero Overview card with sculptural KPI + tactile dot-matrix 6-stage visualizer
 * - Live Execution Spotlight appears ONLY while agents or pipeline jobs are actively running
 * - Soft neutral wave trays (W0–W5) with nested crisp cards; only active waves illuminate & auto-expand
 */
export function WorkflowGraphPane({
  workflow,
  project,
  pipelineJobs,
  activeBotId,
  onSelectBot,
  onConfigureBot,
  onAbortBot,
  onUpdateConcurrency,
  onSwitchPreset,
  onSyncRosterAreas,
  onSelectStageTab,
  onRefreshState,
}: WorkflowGraphPaneProps) {
  const { lang, L, botDisplayName, statusLabel, deptLabel, waveLabel } = useI18n();
  const [focusedWave, setFocusedWave] = useState<number | null>(null);
  const [expandedWaves, setExpandedWaves] = useState<Record<number, boolean>>({});
  const [showAllWorking, setShowAllWorking] = useState(false);
  const [bottomTab, setBottomTab] = useState<"feed" | "card">("feed");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const runningPipelineJobs = useMemo(
    () => pipelineJobs.filter((j) => j.status === "running"),
    [pipelineJobs],
  );
  const activeWorkingCount = workflow?.summary.activeWorkingBots.length || 0;
  const totalLiveUnits = activeWorkingCount + runningPipelineJobs.length;

  // Tick elapsed timer every 1s ONLY while at least one agent or pipeline job is actively running
  useEffect(() => {
    if (totalLiveUnits === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [totalLiveUnits]);

  const nodesById = useMemo(() => {
    const map = new Map<string, WorkflowNode>();
    for (const n of workflow?.nodes || []) map.set(n.id, n);
    return map;
  }, [workflow]);

  const runningJobsByWave = useMemo(() => {
    const map = new Map<number, PipelineJobSnapshot[]>();
    for (const job of runningPipelineJobs) {
      const w = mapPipelineTaskToWave(job.taskId);
      const list = map.get(w) || [];
      list.push(job);
      map.set(w, list);
    }
    return map;
  }, [runningPipelineJobs]);

  const selectedNode = nodesById.get(activeBotId) || workflow?.nodes[0] || null;

  const { upstreamSet, downstreamSet } = useMemo(() => {
    const up = new Set<string>();
    const down = new Set<string>();
    if (!selectedNode || !workflow) return { upstreamSet: up, downstreamSet: down };
    for (const uid of selectedNode.upstreamIds) up.add(uid);
    for (const n of workflow.nodes) {
      if (n.upstreamIds.includes(selectedNode.id)) down.add(n.id);
    }
    return { upstreamSet: up, downstreamSet: down };
  }, [selectedNode, workflow]);

  if (!workflow) {
    return (
      <div className="flex h-full items-center justify-center font-mono-code text-xs text-[var(--hc-text-3)]">
        {L("正在加载多 Agent 协同视图...", "Loading multi-agent workflow...")}
      </div>
    );
  }

  const { summary, waves, recentDispatches } = workflow;
  const totalFrames = Math.max(1, project?.render.totalFrames || 1);
  const exrCount = project?.render.exrCount || 0;
  const devCount = project?.render.developedCount || 0;
  const exrPct = Math.min(100, Math.round((exrCount / totalFrames) * 100));
  const devPct = Math.min(100, Math.round((devCount / totalFrames) * 100));

  const overallPct = Math.max(0, Math.min(100, summary.overallProgressPct ?? 0));
  const visibleWaves = focusedWave === null ? waves : waves.filter((w) => w.wave === focusedWave);

  const isWaveLive = (wave: WorkflowWaveInfo) =>
    wave.workingCount > 0 || (runningJobsByWave.get(wave.wave)?.length || 0) > 0;

  // Strict Active-Only auto-expand: ONLY waves currently doing work auto-expand;
  // idle waves stay calm & compact until clicked or filtered.
  const isWaveExpanded = (wave: WorkflowWaveInfo) => {
    if (expandedWaves[wave.wave] !== undefined) return expandedWaves[wave.wave];
    if (focusedWave !== null) return true;
    return isWaveLive(wave);
  };

  const toggleWave = (wave: WorkflowWaveInfo) => {
    setExpandedWaves((prev) => ({ ...prev, [wave.wave]: !isWaveExpanded(wave) }));
  };

  const formatWaveStep = (wave: WorkflowWaveInfo, wNodes: WorkflowNode[]): string => {
    const waveJobs = runningJobsByWave.get(wave.wave) || [];
    if (waveJobs.length > 0 && wave.workingCount === 0) {
      return L(
        `管线执行中：${waveJobs.map((j) => j.label).join("、")}`,
        `Pipeline running: ${waveJobs.map((j) => j.label).join(", ")}`,
      );
    }
    if (lang === "zh") return wave.activeStepLabel || wave.subtitle;
    const working = wNodes.filter((n) => n.status === "working");
    if (working.length > 0) {
      const names = working.slice(0, 2).map((n) => botDisplayName(n.id, n.name)).join(", ");
      return `Running: ${names}${working.length > 2 ? ` +${working.length - 2}` : ""}`;
    }
    if (wave.blockedCount > 0) return `${wave.blockedCount} blocked / needs attention`;
    if (wave.wave === 5) {
      if (project?.phase.finalVideoReady) return `Final MP4 delivered (${project.render.videos.length})`;
      if (exrCount > 0) return `EXR ${exrPct}% · Optical Develop ${devPct}%`;
      if (project?.render.frozenScene) return `Snapshot frozen (${project.render.frozenScene})`;
      if (project?.render.approved) return "HITL approved, ready to freeze & render";
      return "Awaiting human render/APPROVED sign-off";
    }
    if (wave.status === "done") {
      return wave.passedCount >= wave.totalCount
        ? `All gates verified (${wave.passedCount}/${wave.totalCount})`
        : `Core artifacts ready (${wave.passedCount}/${wave.totalCount} gates passed)`;
    }
    if (wave.passedCount > 0) return `${wave.passedCount}/${wave.totalCount} gates passed`;
    return "Standby · Waiting to start";
  };

  const waveStatusPill = (wave: WorkflowWaveInfo, live: boolean) => {
    const waveJobsCount = runningJobsByWave.get(wave.wave)?.length || 0;
    const activeTotal = wave.workingCount + waveJobsCount;
    if (live) {
      return {
        label: L(`执行中 · ${activeTotal}`, `Running · ${activeTotal}`),
        cls: "border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] text-[var(--hc-accent-text)]",
        pulse: true,
      };
    }
    if (wave.status === "blocked") {
      return {
        label: L(`阻塞 · ${wave.blockedCount}`, `Blocked · ${wave.blockedCount}`),
        cls: "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)]",
        pulse: false,
      };
    }
    if (wave.status === "done" || wave.progressPct >= 100) {
      return {
        label: L("已完成", "Done"),
        cls: "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]",
        pulse: false,
      };
    }
    if (wave.progressPct > 0) {
      return {
        label: L(`部分完成 · ${wave.progressPct}%`, `Partial · ${wave.progressPct}%`),
        cls: "border-[var(--hc-border-strong)] bg-[var(--hc-surface)] text-[var(--hc-text-2)]",
        pulse: false,
      };
    }
    return {
      label: L("待开始", "Idle"),
      cls: "border-transparent bg-transparent text-[var(--hc-text-3)]",
      pulse: false,
    };
  };

  const visibleWorkingBots = showAllWorking
    ? summary.activeWorkingBots
    : summary.activeWorkingBots.slice(0, 4);
  const hiddenWorkingCount = Math.max(0, summary.activeWorkingBots.length - visibleWorkingBots.length);

  // Honest top-right hero status badge
  const heroStatusBadge =
    totalLiveUnits > 0
      ? {
          text: L(`执行中 · ${totalLiveUnits} 项活跃`, `Active · ${totalLiveUnits} running`),
          cls: "border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] text-[var(--hc-accent-text)]",
          live: true,
        }
      : summary.blockedBots.length > 0
        ? {
            text: L(`需处理 · ${summary.blockedBots.length}`, `Attention · ${summary.blockedBots.length}`),
            cls: "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)]",
            live: false,
          }
        : overallPct >= 100
          ? {
              text: L("全部完成", "Completed"),
              cls: "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]",
              live: false,
            }
          : {
              text: L("待命中 · 无活跃任务", "Standby · Idle"),
              cls: "border-[var(--hc-border)] bg-[var(--hc-tray)] text-[var(--hc-text-2)]",
              live: false,
            };

  return (
    <div className="space-y-4">
      {/* 1. HERO PRODUCTION OVERVIEW CARD (Video Balance Overview + Dot-Matrix Visualizer) */}
      <section className="rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-4 shadow-[var(--hc-card-shadow)]">
        {/* Card Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-[22px] w-[22px] items-center justify-center rounded-[6px] bg-[#f97316] text-white shadow-[0_1px_2px_rgba(249,115,22,0.3)]">
              <Film className="h-3 w-3" />
            </span>
            <span className="text-[13px] font-medium text-[var(--hc-text)]">
              {L("制片状态总览", "Production overview")}
            </span>
          </div>

          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 text-[11px] font-medium",
              heroStatusBadge.cls,
            )}
          >
            {heroStatusBadge.live && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--hc-accent)] animate-pulse" />
            )}
            <span>{heroStatusBadge.text}</span>
          </span>
        </div>

        {/* Sculptural KPI + Compact Crew Controls */}
        <div className="mt-3.5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-baseline gap-2.5">
              <span className="text-[32px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-[var(--hc-text)]">
                {overallPct}%
              </span>
              <span className="text-[12px] text-[var(--hc-text-3)]">
                {L("总完成度", "Overall Progress")}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--hc-text-2)]">
              <span className="tabular-nums">
                {L("门禁", "Gates")}{" "}
                <strong className="font-medium text-[var(--hc-text)]">
                  {summary.passedGates}/{summary.totalGates}
                </strong>
              </span>
              <span className="text-[var(--hc-border-strong)]">·</span>
              <span className="tabular-nums">
                {L("派活", "Dispatches")}{" "}
                <strong className="font-medium text-[var(--hc-text)]">
                  {summary.totalDispatches}
                </strong>
                {summary.reworkDispatches > 0 && (
                  <span className="text-[var(--hc-warn-text)]">
                    {" "}
                    ({L("返工", "rework")} {summary.reworkDispatches})
                  </span>
                )}
              </span>
            </div>
          </div>

          {/* Crisp Compact Controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              title={L(
                "总控并行派活并发上限（超出自动排队，防止触发 API 429）",
                "Director max parallel sub-bot dispatches (excess tasks queue automatically)",
              )}
              className="inline-flex h-7 items-center rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-tray)] px-1.5 font-mono-code text-[10.5px] text-[var(--hc-text-2)]"
            >
              <Gauge className="mr-1 h-3 w-3 text-[var(--hc-text-3)]" />
              <span className="mr-1">{L("并发", "Pool")}</span>
              <button
                type="button"
                disabled={(summary.concurrency?.maxConcurrentDispatches ?? 3) <= 1}
                onClick={() =>
                  void onUpdateConcurrency({
                    maxConcurrentDispatches: Math.max(
                      1,
                      (summary.concurrency?.maxConcurrentDispatches ?? 3) - 1,
                    ),
                  })
                }
                className="rounded-[5px] p-0.5 text-[var(--hc-text-2)] hover:bg-[var(--hc-surface)] hover:text-[var(--hc-text)] disabled:opacity-30 cursor-pointer"
                aria-label="decrease concurrency"
              >
                <Minus className="h-2.5 w-2.5" />
              </button>
              <span className="min-w-[18px] text-center font-semibold tabular-nums text-[var(--hc-text)]">
                {summary.concurrency?.maxConcurrentDispatches ?? 3}
              </span>
              <button
                type="button"
                disabled={(summary.concurrency?.maxConcurrentDispatches ?? 3) >= 12}
                onClick={() =>
                  void onUpdateConcurrency({
                    maxConcurrentDispatches: Math.min(
                      12,
                      (summary.concurrency?.maxConcurrentDispatches ?? 3) + 1,
                    ),
                  })
                }
                className="rounded-[5px] p-0.5 text-[var(--hc-text-2)] hover:bg-[var(--hc-surface)] hover:text-[var(--hc-text)] disabled:opacity-30 cursor-pointer"
                aria-label="increase concurrency"
              >
                <Plus className="h-2.5 w-2.5" />
              </button>
            </div>

            <div className="inline-flex h-7 items-center rounded-[8px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-0.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => void onSwitchPreset("cinema-22")}
                className={cn(
                  "h-full rounded-[6px] px-2 font-medium transition-all cursor-pointer",
                  workflow.preset === "cinema-22"
                    ? "bg-[var(--hc-surface)] text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                    : "text-[var(--hc-text-3)] hover:text-[var(--hc-text)]",
                )}
              >
                {L("22人", "22")}
              </button>
              <button
                type="button"
                onClick={() => void onSwitchPreset("compact-7")}
                className={cn(
                  "h-full rounded-[6px] px-2 font-medium transition-all cursor-pointer",
                  workflow.preset === "compact-7"
                    ? "bg-[var(--hc-surface)] text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                    : "text-[var(--hc-text-3)] hover:text-[var(--hc-text)]",
                )}
              >
                {L("7人", "7")}
              </button>
            </div>

            {onSyncRosterAreas && (
              <Button
                size="xs"
                variant="secondary"
                className="h-7"
                onClick={() => void onSyncRosterAreas()}
                title={L(
                  "按当前项目 config.json['scene_areas'] 自动同步建景剧组、写路径白名单与完工门禁",
                  "Sync builder bots, write fences, and completion gates to config.json['scene_areas']",
                )}
              >
                {L("同步区域", "Sync")}
              </Button>
            )}

            <Button
              size="icon"
              variant="secondary"
              onClick={onRefreshState}
              title={L("刷新状态", "Refresh")}
              className="h-7 w-7"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Signature Video Dot-Matrix 6-Stage Activity Visualizer (W0–W5) */}
        <div className="mt-4 border-t border-[var(--hc-border)] pt-3.5">
          <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--hc-text-3)]">
            <span>
              {totalLiveUnits > 0
                ? L("亮橙色为当前实时执行阶段 · 点击可聚焦筛选", "Lit orange = live active stage · Click to filter")
                : L("各阶段实时点阵状态（有任务执行时自动点亮对应阶段）", "Per-stage dot-matrix status (illuminates automatically where work runs)")}
            </span>
            {focusedWave !== null && (
              <button
                type="button"
                onClick={() => setFocusedWave(null)}
                className="font-medium text-[var(--hc-accent-text)] hover:underline cursor-pointer"
              >
                {L("显示全部阶段", "Show all stages")}
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {waves.map((w) => {
              const live = isWaveLive(w);
              const done = !live && (w.status === "done" || w.progressPct >= 100);
              const blocked = !live && w.status === "blocked";
              const isFiltered = focusedWave === w.wave;

              return (
                <button
                  key={w.wave}
                  type="button"
                  onClick={() => setFocusedWave((curr) => (curr === w.wave ? null : w.wave))}
                  title={`${w.code} ${waveLabel(w.wave, w.label)} (${w.progressPct}%) · ${w.subtitle}`}
                  className={cn(
                    "group flex flex-col items-center rounded-[10px] border px-2 py-2 text-center transition-all cursor-pointer",
                    live
                      ? "border-[var(--hc-active-wave-border)] bg-[var(--hc-active-wave-bg)] shadow-[var(--hc-active-wave-ring)]"
                      : isFiltered
                        ? "border-[var(--hc-text)] bg-[var(--hc-tray)]"
                        : "border-[var(--hc-border)] bg-[var(--hc-surface-alt)] hover:border-[var(--hc-border-strong)] hover:bg-[var(--hc-hover)]",
                  )}
                >
                  <WaveDotMatrix
                    progressPct={w.progressPct}
                    isLive={live}
                    isDone={done}
                    isBlocked={blocked}
                  />

                  <div className="mt-1.5 flex items-center gap-1 font-mono-code text-[10px]">
                    <span
                      className={cn(
                        "font-semibold",
                        live
                          ? "text-[var(--hc-accent-text)]"
                          : done
                            ? "text-[var(--hc-ok-text)]"
                            : blocked
                              ? "text-[var(--hc-fail-text)]"
                              : "text-[var(--hc-text-3)]",
                      )}
                    >
                      {w.code}
                    </span>
                    <span
                      className={cn(
                        "tabular-nums",
                        live
                          ? "font-semibold text-[var(--hc-accent-text)]"
                          : done
                            ? "text-[var(--hc-ok-text)]"
                            : "text-[var(--hc-text-3)]",
                      )}
                    >
                      {w.progressPct}%
                    </span>
                  </div>

                  <span
                    className={cn(
                      "mt-0.5 w-full truncate text-[10.5px]",
                      live
                        ? "font-medium text-[var(--hc-text)]"
                        : "text-[var(--hc-text-2)]",
                    )}
                  >
                    {WAVE_SHORT_LABELS[w.wave]
                      ? L(WAVE_SHORT_LABELS[w.wave].zh, WAVE_SHORT_LABELS[w.wave].en)
                      : waveLabel(w.wave, w.label)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 2. LIVE ACTIVITY SPOTLIGHT (ONLY RENDERED WHEN WORK IS ACTUALLY HAPPENING!) */}
      {totalLiveUnits > 0 && (
        <section className="space-y-2 rounded-[14px] border border-[var(--hc-active-wave-border)] bg-[var(--hc-active-wave-bg)] p-3.5 shadow-[var(--hc-active-wave-ring)]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--hc-accent-text)]">
              <Activity className="h-3.5 w-3.5 animate-pulse" />
              <span>{L("正在实时执行", "Live Active Execution")}</span>
              <span className="font-mono-code text-[11px] font-normal opacity-80">
                {totalLiveUnits}
              </span>
            </div>
            {(summary.concurrency?.queuedDispatches ?? 0) > 0 && (
              <Badge variant="accent" className="font-mono-code">
                {L(
                  `并发排队 ${summary.concurrency!.queuedDispatches}`,
                  `Queued ${summary.concurrency!.queuedDispatches}`,
                )}
              </Badge>
            )}
          </div>

          <div className="space-y-1.5">
            {visibleWorkingBots.map((wb) => {
              const elapsed = fmtElapsed(wb.workingStartedAt, nowMs);
              const activity = cleanLiveActivity(wb.task);
              return (
                <div
                  key={wb.id}
                  className="flex items-center justify-between gap-2.5 rounded-[10px] border border-[var(--hc-active-wave-border)] bg-[var(--hc-surface)] px-3 py-2 shadow-[var(--hc-card-shadow)]"
                >
                  <button
                    type="button"
                    onClick={() => onSelectBot(wb.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--hc-accent)] shadow-[0_0_0_3px_var(--hc-accent-soft)] animate-pulse" />
                    <span className="shrink-0 text-[12.5px] font-semibold text-[var(--hc-text)]">
                      {botDisplayName(wb.id, wb.name)}
                    </span>
                    <span className="shrink-0 rounded-[5px] bg-[var(--hc-accent-soft)] px-1.5 py-0.5 font-mono-code text-[10px] font-semibold text-[var(--hc-accent-text)]">
                      W{wb.wave}
                    </span>
                    {wb.liveToolName && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--hc-text-2)]">
                        <Terminal className="h-2.5 w-2.5 text-[var(--hc-accent)]" />
                        {wb.liveToolName}
                      </span>
                    )}
                    {activity && (
                      <span className="min-w-0 truncate text-[11.5px] text-[var(--hc-text-2)]">
                        {activity}
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    {elapsed && (
                      <span className="inline-flex items-center gap-1 font-mono-code text-[10.5px] font-medium tabular-nums text-[var(--hc-accent-text)]">
                        <Clock className="h-3 w-3" />
                        {elapsed}
                      </span>
                    )}
                    <Button
                      size="xs"
                      variant="danger"
                      onClick={() => void onAbortBot(wb.id)}
                      title={L(`中止 ${wb.name}`, `Abort ${wb.id}`)}
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      {L("中止", "Stop")}
                    </Button>
                  </div>
                </div>
              );
            })}

            {runningPipelineJobs.map((job) => {
              const elapsed = fmtElapsed(job.startedAt, nowMs);
              const waveIdx = mapPipelineTaskToWave(job.taskId);
              return (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => onSelectStageTab("render")}
                  className="flex w-full items-center justify-between gap-2.5 rounded-[10px] border border-[var(--hc-active-wave-border)] bg-[var(--hc-surface)] px-3 py-2 text-left shadow-[var(--hc-card-shadow)] transition-colors hover:bg-[var(--hc-hover)] cursor-pointer"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--hc-accent)] shadow-[0_0_0_3px_var(--hc-accent-soft)] animate-pulse" />
                    <span className="text-[12.5px] font-semibold text-[var(--hc-text)]">
                      {job.label}
                    </span>
                    <span className="rounded-[5px] bg-[var(--hc-accent-soft)] px-1.5 py-0.5 font-mono-code text-[10px] font-semibold text-[var(--hc-accent-text)]">
                      W{waveIdx} · PIPELINE
                    </span>
                  </div>
                  {elapsed && (
                    <span className="inline-flex items-center gap-1 font-mono-code text-[10.5px] tabular-nums text-[var(--hc-accent-text)]">
                      <Clock className="h-3 w-3" />
                      {elapsed}
                    </span>
                  )}
                </button>
              );
            })}

            {(hiddenWorkingCount > 0 || (showAllWorking && summary.activeWorkingBots.length > 4)) && (
              <button
                type="button"
                onClick={() => setShowAllWorking((s) => !s)}
                className="px-1 font-mono-code text-[11px] font-medium text-[var(--hc-accent-text)] hover:underline cursor-pointer"
              >
                {showAllWorking
                  ? L("收起运行中列表", "Collapse running list")
                  : L(
                      `展开其余 ${hiddenWorkingCount} 个运行中角色`,
                      `Show ${hiddenWorkingCount} more running`,
                    )}
              </button>
            )}

            {(summary.concurrency?.queuedBotIds?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-[9px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-2.5 py-1.5 text-[11px] text-[var(--hc-text-2)]">
                <span className="font-medium text-[var(--hc-accent-text)]">
                  {L(
                    `排队等待槽位（${summary.concurrency!.queuedBotIds.length}）：`,
                    `Queued (${summary.concurrency!.queuedBotIds.length}):`,
                  )}
                </span>
                {summary.concurrency!.queuedBotIds.map((qid, i) => (
                  <button
                    key={`${qid}-${i}`}
                    type="button"
                    onClick={() => onSelectBot(qid)}
                    className="rounded-[5px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--hc-text)] hover:border-[var(--hc-border-strong)] cursor-pointer"
                  >
                    {qid}
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Blocked / Attention Strip (ONLY shown when blocked) */}
      {summary.blockedBots.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] px-3.5 py-2.5 text-[11.5px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--hc-fail-text)]">
            <AlertTriangle className="h-3.5 w-3.5" />
            {L("需人工排查", "Needs Attention")}
          </span>
          {summary.blockedBots.slice(0, 5).map((bb) => (
            <button
              key={bb.id}
              type="button"
              onClick={() => onSelectBot(bb.id)}
              title={bb.reason}
              className="rounded-[6px] border border-[var(--hc-fail-border)] bg-[var(--hc-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--hc-fail-text)] transition-colors hover:opacity-85 cursor-pointer"
            >
              {botDisplayName(bb.id, bb.name)}
            </button>
          ))}
          {summary.blockedBots.length > 5 && (
            <span className="font-mono-code text-[10.5px] text-[var(--hc-fail-text)]">
              +{summary.blockedBots.length - 5}
            </span>
          )}
        </div>
      )}

      {/* 3. SOFT-TRAY WAVE BOARDS (W0–W5) — STRICT ACTIVE-ONLY ILLUMINATION */}
      <div className="space-y-2.5">
        {visibleWaves.map((wave) => {
          const wNodes = wave.nodeIds
            .map((id) => nodesById.get(id))
            .filter((x): x is WorkflowNode => Boolean(x));
          const live = isWaveLive(wave);
          const isDelivery = wave.wave === 5;
          const expanded = isWaveExpanded(wave);
          const pill = waveStatusPill(wave, live);
          const stepText = formatWaveStep(wave, wNodes);

          return (
            <div
              key={wave.wave}
              className={cn(
                "rounded-[14px] border transition-all duration-200",
                live
                  ? "border-[var(--hc-active-wave-border)] bg-[var(--hc-active-wave-bg)] shadow-[var(--hc-active-wave-ring)]"
                  : "border-[var(--hc-border)] bg-[var(--hc-tray)]",
              )}
            >
              {/* Tray Header + Dedicated Progress Track */}
              <div className="space-y-2 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => toggleWave(wave)}
                    className="flex min-w-0 items-center gap-2 text-left cursor-pointer"
                  >
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--hc-text-3)]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--hc-text-3)]" />
                    )}

                    <span
                      className={cn(
                        "rounded-[6px] px-1.5 py-0.5 font-mono-code text-[10.5px] font-semibold",
                        live
                          ? "bg-[var(--hc-accent)] text-white"
                          : wave.status === "done"
                            ? "bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]"
                            : wave.status === "blocked"
                              ? "bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)]"
                              : "bg-[var(--hc-surface)] text-[var(--hc-text-2)] border border-[var(--hc-border)]",
                      )}
                    >
                      {wave.code}
                    </span>

                    <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--hc-text)]">
                      {waveLabel(wave.wave, wave.label)}
                    </span>

                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-1.5 py-0.5 text-[10.5px] font-medium",
                        pill.cls,
                      )}
                    >
                      {pill.pulse && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--hc-accent)] animate-pulse" />
                      )}
                      {pill.label}
                    </span>

                    {wave.wave === 4 && (
                      <span
                        title={L(
                          "审片官发现缺陷可经由导演定向打回返工（最多 3 轮）",
                          "Adversarial critic routes visual defects back via Director for up to 3 rework rounds",
                        )}
                        className="hidden items-center gap-1 rounded-[6px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-1.5 py-0.5 text-[10px] text-[var(--hc-text-2)] xl:inline-flex"
                      >
                        <RotateCcw className="h-2.5 w-2.5 text-[var(--hc-text-3)]" />
                        {L("返工闭环", "Rework")}
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-2.5 font-mono-code text-[11px]">
                    {wave.artifacts.slice(0, 2).map((art) => (
                      <span
                        key={art.label}
                        className={cn(
                          "hidden items-center gap-1 text-[10px] lg:inline-flex",
                          art.ready ? "text-[var(--hc-ok-text)]" : "text-[var(--hc-text-3)]",
                        )}
                      >
                        {art.ready ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <Circle className="h-2 w-2 opacity-60" />
                        )}
                        {art.label}
                      </span>
                    ))}
                    {!isDelivery && wave.totalCount > 0 && (
                      <span className="tabular-nums text-[10.5px] text-[var(--hc-text-3)]">
                        {wave.passedCount}/{wave.totalCount}
                      </span>
                    )}
                    <span
                      className={cn(
                        "w-[34px] text-right font-semibold tabular-nums",
                        live
                          ? "text-[var(--hc-accent-text)]"
                          : wave.progressPct >= 100
                            ? "text-[var(--hc-ok-text)]"
                            : wave.progressPct > 0
                              ? "text-[var(--hc-text)]"
                              : "text-[var(--hc-text-3)]",
                      )}
                    >
                      {wave.progressPct}%
                    </span>
                  </div>
                </div>

                {/* Clean Thin Progress Bar & Step Caption */}
                <div className="space-y-1 pl-5">
                  <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--hc-dot-idle)]">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-500",
                        waveBarColor(wave, live),
                        live && "animate-pulse",
                      )}
                      style={{
                        width: `${
                          live
                            ? Math.max(18, wave.progressPct)
                            : wave.progressPct > 0
                              ? Math.max(4, wave.progressPct)
                              : 0
                        }%`,
                      }}
                    />
                  </div>
                  <div
                    className={cn(
                      "truncate text-[11px]",
                      live
                        ? "font-medium text-[var(--hc-accent-text)]"
                        : wave.status === "blocked"
                          ? "text-[var(--hc-fail-text)]"
                          : "text-[var(--hc-text-3)]",
                    )}
                  >
                    {stepText}
                  </div>
                </div>
              </div>

              {/* Collapsed Compact Chip Row (Calm neutral; ONLY active/passed/failed show color) */}
              {!expanded && !isDelivery && wNodes.length > 0 && (
                <div className="flex flex-wrap gap-1.5 border-t border-[var(--hc-border)] px-3.5 py-2.5">
                  {wNodes.map((node) => {
                    const isSelected = node.id === activeBotId;
                    const isWorking = node.status === "working";
                    const isRelated = upstreamSet.has(node.id) || downstreamSet.has(node.id);
                    const elapsed = isWorking ? fmtElapsed(node.workingStartedAt, nowMs) : null;
                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => onSelectBot(node.id)}
                        title={`${botDisplayName(node.id, node.name)} (${node.id}) · ${statusLabel(node.status)} · ${node.modelLabel}`}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-[11.5px] transition-all cursor-pointer",
                          isWorking
                            ? "border-[var(--hc-active-wave-border)] bg-[var(--hc-surface)] font-medium text-[var(--hc-accent-text)] shadow-[var(--hc-card-shadow)]"
                            : isSelected
                              ? "border-[var(--hc-text)] bg-[var(--hc-surface)] font-medium text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                              : isRelated
                                ? "border-[var(--hc-border-strong)] bg-[var(--hc-surface)] text-[var(--hc-text)]"
                                : "border-[var(--hc-border)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] hover:border-[var(--hc-border-strong)] hover:text-[var(--hc-text)]",
                        )}
                      >
                        <span className={cn("h-1.5 w-1.5 rounded-full", nodeSignalDot(node))} />
                        <span>{botDisplayName(node.id, node.name)}</span>
                        {elapsed ? (
                          <span className="font-mono-code text-[10px] tabular-nums text-[var(--hc-accent-text)]">
                            {elapsed}
                          </span>
                        ) : node.gateStatus === "PASS" ? (
                          <span className="font-mono-code text-[10px] text-[var(--hc-ok-text)]">✓</span>
                        ) : node.gateStatus === "FAIL" ? (
                          <span className="font-mono-code text-[10px] text-[var(--hc-fail-text)]">✕</span>
                        ) : null}
                        {node.status === "blocked" ? (
                          <ShieldAlert className="h-3 w-3 text-[var(--hc-fail-text)]" />
                        ) : isWorking && (node.currentRunGuardrailBlocks ?? 0) > 0 ? (
                          <span className="inline-flex items-center gap-0.5 font-mono-code text-[9.5px] text-[var(--hc-accent-text)]">
                            <ShieldCheck className="h-3 w-3" />
                            {node.currentRunGuardrailBlocks}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Expanded Nested Crisp Cards (Video Rent of October / Electric Bill Card Anatomy) */}
              {expanded && (
                <div className="border-t border-[var(--hc-border)] p-3">
                  {isDelivery ? (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {/* HITL + Frozen Snapshot Card */}
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="flex flex-col justify-between gap-2 rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-3 text-left shadow-[var(--hc-card-shadow)] transition-colors hover:border-[var(--hc-border-strong)] cursor-pointer"
                      >
                        <div className="flex items-center justify-between text-[11px] text-[var(--hc-text-3)]">
                          <span>{L("人工放行与快照", "HITL Gate & Snapshot")}</span>
                          <Badge variant={project?.render.approved ? "ok" : "default"}>
                            {project?.render.approved ? L("已放行", "Approved") : L("待放行", "Pending")}
                          </Badge>
                        </div>
                        <div className="truncate text-[12.5px] font-medium text-[var(--hc-text)]">
                          {project?.render.frozenScene
                            ? `${L("快照", "Frozen")}: ${project.render.frozenScene}`
                            : L("尚未冻结不可变场景快照", "No frozen snapshot yet")}
                        </div>
                      </button>

                      {/* Final MP4 Cut Card */}
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("video")}
                        className="flex flex-col justify-between gap-2 rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-3 text-left shadow-[var(--hc-card-shadow)] transition-colors hover:border-[var(--hc-border-strong)] cursor-pointer"
                      >
                        <div className="flex items-center justify-between text-[11px] text-[var(--hc-text-3)]">
                          <span>{L("成片交付", "Final Cut MP4")}</span>
                          <Badge variant={project?.phase.finalVideoReady ? "ok" : "default"}>
                            {project?.phase.finalVideoReady ? "100%" : "0%"}
                          </Badge>
                        </div>
                        <div className="text-[12.5px] font-medium">
                          {project?.phase.finalVideoReady ? (
                            <span className="text-[var(--hc-ok-text)]">
                              {L(
                                `${project.render.videos.length} 个成片已就绪 →`,
                                `${project.render.videos.length} MP4 Ready →`,
                              )}
                            </span>
                          ) : (
                            <span className="text-[var(--hc-text-2)]">
                              {L("等待 EXR 与洗片完成", "Awaiting EXR & optical develop")}
                            </span>
                          )}
                        </div>
                      </button>

                      {/* EXR Batch Render Card */}
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="space-y-2 rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-3 text-left shadow-[var(--hc-card-shadow)] transition-colors hover:border-[var(--hc-border-strong)] cursor-pointer"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[var(--hc-text-2)]">{L("EXR 全片渲染", "EXR Batch Render")}</span>
                          <span className="font-mono-code font-medium tabular-nums text-[var(--hc-text)]">
                            {exrCount}/{totalFrames} · {exrPct}%
                          </span>
                        </div>
                        <div className="h-[5px] w-full overflow-hidden rounded-full bg-[var(--hc-dot-idle)]">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all duration-500",
                              exrPct >= 100 ? "bg-[var(--hc-ok)]" : "bg-[var(--hc-accent)]",
                            )}
                            style={{ width: `${exrPct}%` }}
                          />
                        </div>
                      </button>

                      {/* Optical Develop Card */}
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="space-y-2 rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-3 text-left shadow-[var(--hc-card-shadow)] transition-colors hover:border-[var(--hc-border-strong)] cursor-pointer"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[var(--hc-text-2)]">{L("人眼光学洗片", "Optical Develop")}</span>
                          <span className="font-mono-code font-medium tabular-nums text-[var(--hc-text)]">
                            {devCount}/{totalFrames} · {devPct}%
                          </span>
                        </div>
                        <div className="h-[5px] w-full overflow-hidden rounded-full bg-[var(--hc-dot-idle)]">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all duration-500",
                              devPct >= 100 ? "bg-[var(--hc-ok)]" : "bg-[var(--hc-accent)]",
                            )}
                            style={{ width: `${devPct}%` }}
                          />
                        </div>
                      </button>
                    </div>
                  ) : wNodes.length === 0 ? (
                    <div className="flex items-center justify-between rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-3 py-2.5 text-[11.5px] text-[var(--hc-text-2)]">
                      <span>
                        {L(
                          "7 人精简编制下由总控导演合并承担",
                          "Handled by Director in 7-agent compact mode",
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => void onSwitchPreset("cinema-22")}
                        className="font-medium text-[var(--hc-accent-text)] hover:underline cursor-pointer"
                      >
                        {L("切到 22 人全组 →", "Switch to 22-Agent Crew →")}
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {wNodes.map((node) => {
                        const isSelected = node.id === activeBotId;
                        const isWorking = node.status === "working";
                        const elapsed = isWorking ? fmtElapsed(node.workingStartedAt, nowMs) : null;
                        const liveText =
                          cleanLiveActivity(node.currentTask) ||
                          (node.gateHint ? node.gateHint : null);

                        return (
                          <div
                            key={node.id}
                            className={cn(
                              "flex flex-col rounded-[10px] border bg-[var(--hc-surface)] p-3 shadow-[var(--hc-card-shadow)] transition-all",
                              isWorking
                                ? "border-[var(--hc-active-wave-border)] shadow-[var(--hc-active-wave-ring)]"
                                : isSelected
                                  ? "border-[var(--hc-text)]"
                                  : "border-[var(--hc-border)] hover:border-[var(--hc-border-strong)]",
                            )}
                          >
                            {/* Card Meta Top Row: ID + Soft Status Pill */}
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono-code text-[10px] font-medium text-[var(--hc-text-3)]">
                                {node.id}
                              </span>

                              {isWorking ? (
                                <Badge variant="accent">
                                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--hc-accent)] animate-pulse" />
                                  {L("执行中", "Working")}
                                </Badge>
                              ) : node.status === "blocked" ? (
                                <Badge variant="fail">{L("已熔断", "Blocked")}</Badge>
                              ) : node.gateStatus === "PASS" ? (
                                <Badge variant="ok">PASS</Badge>
                              ) : node.gateStatus === "WARN" ? (
                                <Badge variant="warn">WARN</Badge>
                              ) : node.gateStatus === "FAIL" ? (
                                <Badge variant="fail">FAIL</Badge>
                              ) : (
                                <span className="text-[10.5px] text-[var(--hc-text-3)]">
                                  {L("待命", "Idle")}
                                </span>
                              )}
                            </div>

                            {/* Card Main Title + Activity */}
                            <button
                              type="button"
                              onClick={() => onSelectBot(node.id)}
                              className="mt-1.5 text-left cursor-pointer"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "h-1.5 w-1.5 shrink-0 rounded-full",
                                    nodeSignalDot(node),
                                  )}
                                />
                                <span className="truncate text-[13px] font-semibold text-[var(--hc-text)]">
                                  {botDisplayName(node.id, node.name)}
                                </span>
                              </div>
                              {(node.liveToolName || liveText) && (
                                <div className="mt-1 flex items-center gap-1.5">
                                  {node.liveToolName && (
                                    <span className="shrink-0 rounded-[4px] bg-[var(--hc-accent-soft)] px-1.5 py-[1px] font-mono-code text-[9.5px] font-medium text-[var(--hc-accent-text)]">
                                      {node.liveToolName}
                                    </span>
                                  )}
                                  <span className="truncate text-[11.5px] text-[var(--hc-text-2)]">
                                    {liveText}
                                  </span>
                                </div>
                              )}
                            </button>

                            {/* Card Hairline Footer (Video Card Divider Style) */}
                            <div className="mt-2.5 flex items-center justify-between border-t border-[var(--hc-border)] pt-2 font-mono-code text-[10px] text-[var(--hc-text-3)]">
                              <span className="truncate">{node.modelLabel}</span>

                              <div className="flex shrink-0 items-center gap-1.5">
                                {isWorking ? (
                                  <>
                                    {elapsed && (
                                      <span className="tabular-nums font-medium text-[var(--hc-accent-text)]">
                                        {elapsed}
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => void onAbortBot(node.id)}
                                      title={L(`中止 ${node.name}`, `Stop ${node.id}`)}
                                      className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--hc-fail-text)] hover:opacity-85 cursor-pointer"
                                    >
                                      <Square className="h-2 w-2 fill-current" />
                                      {L("停", "Stop")}
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {node.costUsd > 0 && (
                                      <span className="tabular-nums">${node.costUsd.toFixed(2)}</span>
                                    )}
                                    {node.guardrailBlocks > 0 && (
                                      <span
                                        className="inline-flex items-center gap-0.5"
                                        title={L(
                                          `历史安全围栏防护 ${node.guardrailBlocks} 次`,
                                          `Historical guardrail protections: ${node.guardrailBlocks}`,
                                        )}
                                      >
                                        <ShieldCheck className="h-3 w-3" />
                                        {node.guardrailBlocks}
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 4. CLEAN TABBED BOTTOM INSPECTOR (A2A Activity Feed | Selected Agent Card) */}
      <section className="rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-tray)]">
        <div className="flex items-center justify-between border-b border-[var(--hc-border)] px-3 py-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setBottomTab("feed")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[12px] transition-all cursor-pointer",
                bottomTab === "feed"
                  ? "bg-[var(--hc-surface)] font-medium text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                  : "text-[var(--hc-text-2)] hover:text-[var(--hc-text)]",
              )}
            >
              <Network className="h-3.5 w-3.5 text-[var(--hc-accent)]" />
              <span>{L("派活轨迹", "A2A Dispatches")}</span>
              <span className="font-mono-code text-[10.5px] tabular-nums text-[var(--hc-text-3)]">
                {recentDispatches.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setBottomTab("card")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[12px] transition-all cursor-pointer",
                bottomTab === "card"
                  ? "bg-[var(--hc-surface)] font-medium text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                  : "text-[var(--hc-text-2)] hover:text-[var(--hc-text)]",
              )}
            >
              <Layers className="h-3.5 w-3.5 text-[var(--hc-text-3)]" />
              <span>
                {L("角色契约", "Agent Card")} ·{" "}
                {selectedNode ? botDisplayName(selectedNode.id, selectedNode.name) : ""}
              </span>
            </button>
          </div>

          {bottomTab === "card" && selectedNode && (
            <Button size="xs" variant="secondary" onClick={() => onConfigureBot(selectedNode.id)}>
              <SlidersHorizontal className="h-3 w-3" />
              {L("配置", "Configure")}
            </Button>
          )}
        </div>

        <div className="p-3">
          {bottomTab === "feed" ? (
            recentDispatches.length === 0 ? (
              <div className="rounded-[10px] border border-dashed border-[var(--hc-border-strong)] bg-[var(--hc-surface)] py-6 text-center text-[11.5px] text-[var(--hc-text-3)]">
                {L(
                  "暂无派活记录 · 向总控导演发送指令即可实时点亮对应阶段并追踪协同",
                  "No A2A dispatches yet · Send a prompt to Director to light up active stages",
                )}
              </div>
            ) : (
              <div className="max-h-[210px] space-y-1.5 overflow-y-auto">
                {recentDispatches.map((d) => {
                  const st = A2A_STATE_STYLE[d.state];
                  return (
                    <button
                      key={d.dispatchId}
                      type="button"
                      onClick={() => onSelectBot(d.toId)}
                      className="flex w-full flex-col gap-1 rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-3 py-2 text-left shadow-[var(--hc-card-shadow)] transition-colors hover:border-[var(--hc-border-strong)] cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono-code text-[11px]">
                        <span className="flex min-w-0 items-center gap-1.5 text-[var(--hc-text)]">
                          <span className="shrink-0 text-[var(--hc-text-3)]">{d.fromId}</span>
                          <ArrowRight className="h-3 w-3 shrink-0 text-[var(--hc-accent)]" />
                          <span className="truncate font-semibold">
                            {botDisplayName(d.toId, d.toName)}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span className={cn("rounded-[5px] border px-1.5 py-[1px] text-[9.5px] font-medium", st.cls)}>
                            {st.label} · r{d.attempts}
                          </span>
                          <span className="text-[10px] text-[var(--hc-text-3)]">{fmtTime(d.ts)}</span>
                        </span>
                      </div>
                      <div className="truncate text-[11.5px] text-[var(--hc-text-2)]">{d.firstLine}</div>
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            selectedNode && (
              <div className="space-y-3 rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-3 font-mono-code text-[11px] shadow-[var(--hc-card-shadow)]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="accent">W{selectedNode.wave}</Badge>
                  <Badge>{deptLabel(selectedNode.department)}</Badge>
                  <Badge>{selectedNode.modelLabel}</Badge>
                  <Badge
                    variant={
                      selectedNode.status === "working"
                        ? "accent"
                        : selectedNode.status === "blocked"
                          ? "fail"
                          : "default"
                    }
                  >
                    {statusLabel(selectedNode.status)}
                  </Badge>
                </div>
                <div className="grid grid-cols-1 gap-3 border-t border-[var(--hc-border)] pt-2.5 sm:grid-cols-2">
                  <div>
                    <div className="text-[10px] font-medium text-[var(--hc-text-3)]">
                      {L("上游依赖", "Upstream")}
                    </div>
                    <div className="mt-1 text-[var(--hc-text)]">
                      {selectedNode.upstreamIds.length
                        ? selectedNode.upstreamIds.join(", ")
                        : L("无前置依赖", "None (Root)")}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-medium text-[var(--hc-text-3)]">
                      {L("交付产物", "Artifacts")}
                    </div>
                    <div
                      className="mt-1 truncate text-[var(--hc-text)]"
                      title={selectedNode.outputArtifacts.join(", ")}
                    >
                      {selectedNode.outputArtifacts.length
                        ? selectedNode.outputArtifacts.join(", ")
                        : L("按工单交付", "Task-driven")}
                    </div>
                  </div>
                </div>
              </div>
            )
          )}
        </div>
      </section>
    </div>
  );
}
