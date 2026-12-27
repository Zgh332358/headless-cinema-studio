import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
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
import { cn, fmtTime, STATUS_DOT_CLASS } from "../lib/utils";
import type {
  A2ATaskState,
  CrewPresetId,
  ProjectSnapshot,
  WorkflowGraphSnapshot,
  WorkflowNode,
  WorkflowWaveInfo,
} from "../types";
import { Badge, Button } from "./ui/primitives";

interface WorkflowGraphPaneProps {
  workflow: WorkflowGraphSnapshot | null;
  project: ProjectSnapshot | null;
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
  submitted: { label: "SUBMITTED", cls: "border-[#33302d] bg-[#191817] text-[#9c9891]" },
  working: { label: "WORKING", cls: "border-[#d89b60]/45 bg-[#d89b60]/12 text-[#e4b584]" },
  "input-required": { label: "REWORK", cls: "border-[#d49e54]/40 bg-[#d49e54]/12 text-[#dfb16f]" },
  completed: { label: "DONE", cls: "border-[#63b97f]/35 bg-[#63b97f]/10 text-[#77c991]" },
  failed: { label: "FAIL", cls: "border-[#d66560]/40 bg-[#d66560]/12 text-[#e07d78]" },
  rejected: { label: "BLOCKED", cls: "border-[#d66560]/45 bg-[#d66560]/15 text-[#ee908b]" },
};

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
  if (node.status === "working") return "bg-[#d89b60] animate-pulse";
  if (node.gateStatus === "FAIL" || node.status === "blocked" || node.status === "error") {
    return "bg-[#d66560]";
  }
  if (node.gateStatus === "WARN") return "bg-[#d49e54]";
  if (node.gateStatus === "PASS") return "bg-[#63b97f]";
  return STATUS_DOT_CLASS[node.status] || "bg-[#4f4c48]";
}

function waveBarColor(wave: WorkflowWaveInfo): string {
  if (wave.status === "done" || wave.progressPct >= 100) return "bg-[#63b97f]";
  if (wave.status === "blocked") return "bg-[#d66560]";
  if (wave.workingCount > 0) return "bg-gradient-to-r from-[#c8884c] to-[#ebc18e]";
  if (wave.progressPct > 0) return "bg-[#d89b60]/80";
  return "bg-[#383532]";
}

/**
 * Real-Time Film Production Progress & Multi-Agent Workflow Monitor:
 * - Overall weighted production progress bar + 6-stage interactive W0–W5 mini progress matrix
 * - Overflow-safe live execution strip with tool indicator, ticking elapsed timer, and 1-click abort
 * - Every wave (W0–W5) shows a dedicated real-time progress bar, live step summary, artifact checks,
 *   and progressive-disclosure agent telemetry cards
 */
export function WorkflowGraphPane({
  workflow,
  project,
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

  const activeWorkingCount = workflow?.summary.activeWorkingBots.length || 0;

  // Tick elapsed timer every 1s ONLY while at least one agent is actively running
  useEffect(() => {
    if (activeWorkingCount === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeWorkingCount]);

  const nodesById = useMemo(() => {
    const map = new Map<string, WorkflowNode>();
    for (const n of workflow?.nodes || []) map.set(n.id, n);
    return map;
  }, [workflow]);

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
      <div className="flex h-full items-center justify-center font-mono-code text-xs text-[#6d6a65]">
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

  const isWaveExpanded = (waveNum: number) => {
    if (expandedWaves[waveNum] !== undefined) return expandedWaves[waveNum];
    if (focusedWave !== null) return true;
    const w = waves.find((x) => x.wave === waveNum);
    return waveNum === summary.currentWave || waveNum === 5 || Boolean(w && w.workingCount > 0);
  };

  const toggleWave = (waveNum: number) => {
    setExpandedWaves((prev) => ({ ...prev, [waveNum]: !isWaveExpanded(waveNum) }));
  };

  const formatWaveStep = (wave: WorkflowWaveInfo, wNodes: WorkflowNode[]): string => {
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
    return "Waiting for upstream wave";
  };

  const waveStatusPill = (wave: WorkflowWaveInfo) => {
    if (wave.workingCount > 0) {
      return {
        label: L(`执行中 · ${wave.workingCount}`, `Running · ${wave.workingCount}`),
        cls: "border-[#d89b60]/45 bg-[#d89b60]/12 text-[#f0d0a8]",
      };
    }
    if (wave.status === "blocked") {
      return {
        label: L(`阻塞 · ${wave.blockedCount}`, `Blocked · ${wave.blockedCount}`),
        cls: "border-[#d66560]/40 bg-[#d66560]/12 text-[#e07d78]",
      };
    }
    if (wave.status === "done" || wave.progressPct >= 100) {
      return {
        label: L("已完成", "Done"),
        cls: "border-[#63b97f]/35 bg-[#63b97f]/10 text-[#77c991]",
      };
    }
    if (wave.status === "active" || wave.progressPct > 0) {
      return {
        label: L("进行中", "In Progress"),
        cls: "border-[#d89b60]/30 bg-[#d89b60]/[0.07] text-[#d89b60]",
      };
    }
    return {
      label: L("待开始", "Pending"),
      cls: "border-[#2a2725] bg-[#161514] text-[#78746e]",
    };
  };

  const visibleWorkingBots = showAllWorking
    ? summary.activeWorkingBots
    : summary.activeWorkingBots.slice(0, 3);
  const hiddenWorkingCount = Math.max(0, summary.activeWorkingBots.length - visibleWorkingBots.length);

  return (
    <div className="space-y-3.5">
      {/* 1. PRODUCTION TELEMETRY & OVERALL PROGRESS HERO CARD */}
      <div className="space-y-3 rounded-[8px] border border-[#242221] bg-[#121111] p-3.5">
        {/* Top Title + Percentage + Crew Switch */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                activeWorkingCount > 0
                  ? "bg-[#d89b60] animate-pulse"
                  : summary.blockedBots.length > 0
                    ? "bg-[#d66560]"
                    : overallPct >= 100
                      ? "bg-[#63b97f]"
                      : "bg-[#78746e]",
              )}
            />
            <span className="truncate text-[13px] font-semibold tracking-tight text-[#f0eee9]">
              {summary.currentWaveCode} · {waveLabel(summary.currentWave, summary.currentWaveLabel)}
            </span>
            <span
              className={cn(
                "rounded-[4px] border px-1.5 py-[1px] font-mono-code text-[11px] font-semibold tabular-nums",
                overallPct >= 100
                  ? "border-[#63b97f]/35 bg-[#63b97f]/10 text-[#77c991]"
                  : "border-[#d89b60]/35 bg-[#d89b60]/10 text-[#e4b584]",
              )}
            >
              {overallPct}%
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* Director Dispatch Concurrency Stepper */}
            <div
              title={L(
                "总控并行派活并发上限（超出自动排队，防止触发 API 429）",
                "Director max parallel sub-bot dispatches (excess tasks queue automatically)",
              )}
              className="inline-flex items-center rounded-[5px] border border-[#282523] bg-[#0d0c0c] px-1 py-0.5 font-mono-code text-[10px] text-[#c7c3bc]"
            >
              <Gauge className="mr-1 h-3 w-3 text-[#d89b60]" />
              <span className="mr-1 text-[#7c7872]">{L("并发", "Pool")}</span>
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
                className="rounded-[3px] p-0.5 text-[#8a867f] hover:bg-[#1f1d1c] hover:text-[#eceae6] disabled:opacity-30 cursor-pointer"
                aria-label="decrease concurrency"
              >
                <Minus className="h-2.5 w-2.5" />
              </button>
              <span className="min-w-[16px] text-center font-semibold tabular-nums text-[#f0d0a8]">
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
                className="rounded-[3px] p-0.5 text-[#8a867f] hover:bg-[#1f1d1c] hover:text-[#eceae6] disabled:opacity-30 cursor-pointer"
                aria-label="increase concurrency"
              >
                <Plus className="h-2.5 w-2.5" />
              </button>
            </div>

            <div className="inline-flex rounded-[5px] border border-[#282523] bg-[#0d0c0c] p-0.5 font-mono-code text-[10px]">
              <button
                type="button"
                onClick={() => void onSwitchPreset("cinema-22")}
                className={cn(
                  "rounded-[3px] px-2 py-0.5 transition-colors cursor-pointer",
                  workflow.preset === "cinema-22"
                    ? "bg-[#232120] text-[#eceae6]"
                    : "text-[#78746e] hover:text-[#c7c3bc]",
                )}
              >
                {L("22人", "22-Agent")}
              </button>
              <button
                type="button"
                onClick={() => void onSwitchPreset("compact-7")}
                className={cn(
                  "rounded-[3px] px-2 py-0.5 transition-colors cursor-pointer",
                  workflow.preset === "compact-7"
                    ? "bg-[#232120] text-[#eceae6]"
                    : "text-[#78746e] hover:text-[#c7c3bc]",
                )}
              >
                {L("7人", "7-Agent")}
              </button>
            </div>
            {onSyncRosterAreas && (
              <button
                type="button"
                onClick={() => void onSyncRosterAreas()}
                title={L("按当前项目 config.json['scene_areas'] 自动同步建景剧组、写路径白名单与完工门禁", "Sync builder bots, write fences, and completion gates to config.json['scene_areas']")}
                className="inline-flex h-6 items-center gap-1 rounded-[5px] border border-[#282523] bg-[#0d0c0c] px-2 font-mono-code text-[10px] text-[#c7c3bc] transition-colors hover:border-[#d89b60]/50 hover:text-[#eceae6] cursor-pointer"
              >
                {L("同步区域", "Sync Areas")}
              </button>
            )}
            <Button
              size="icon"
              variant="ghost"
              onClick={onRefreshState}
              title={L("刷新状态", "Refresh")}
              className="h-6 w-6"
            >
              <RefreshCw className="h-3 w-3" />
            </Button>
          </div>
        </div>

        {/* Continuous Overall Progress Bar + Telemetry Strip */}
        <div className="space-y-1.5">
          <div className="h-[6px] w-full overflow-hidden rounded-full bg-[#1d1b1a]">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-500",
                overallPct >= 100
                  ? "bg-[#63b97f]"
                  : activeWorkingCount > 0
                    ? "bg-gradient-to-r from-[#c8884c] via-[#e4b584] to-[#d89b60]"
                    : "bg-[#d89b60]",
              )}
              style={{ width: `${Math.max(overallPct > 0 ? 2 : 0, overallPct)}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono-code text-[10.5px] text-[#7c7872]">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                {L("总门禁", "Gates")}{" "}
                <span
                  className={cn(
                    "tabular-nums",
                    summary.passedGates === summary.totalGates && summary.totalGates > 0
                      ? "text-[#77c991]"
                      : "text-[#dcd9d3]",
                  )}
                >
                  {summary.passedGates}/{summary.totalGates}
                </span>
              </span>
              <span>
                {L("派活", "Dispatches")}{" "}
                <span className="tabular-nums text-[#dcd9d3]">{summary.totalDispatches}</span>
                {summary.reworkDispatches > 0 && (
                  <span className="text-[#dfb16f]">
                    {" "}
                    · {L("返工", "Rework")} {summary.reworkDispatches}
                  </span>
                )}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {activeWorkingCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-[#e4b584]">
                  <Activity className="h-3 w-3 animate-pulse" />
                  {L(`${activeWorkingCount} 个角色运行中`, `${activeWorkingCount} active`)}
                  {(summary.concurrency?.queuedDispatches ?? 0) > 0 && (
                    <span className="ml-1 rounded-[3px] bg-[#d89b60]/15 px-1 text-[#f0d0a8]">
                      {L(
                        `排队 ${summary.concurrency!.queuedDispatches}`,
                        `Queued ${summary.concurrency!.queuedDispatches}`,
                      )}
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-[#66635e]">{L("当前空闲待命", "All idle")}</span>
              )}
              {focusedWave !== null && (
                <button
                  type="button"
                  onClick={() => setFocusedWave(null)}
                  className="text-[#d89b60] hover:underline cursor-pointer"
                >
                  {L("显示全部", "Show all")}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 6-Stage Mini Progress Matrix (W0–W5, each with live % and mini progress bar) */}
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
          {waves.map((w) => {
            const isCurrent = w.wave === summary.currentWave;
            const isFiltered = focusedWave === w.wave;
            return (
              <button
                key={w.wave}
                type="button"
                onClick={() => setFocusedWave((curr) => (curr === w.wave ? null : w.wave))}
                title={`${w.code} ${waveLabel(w.wave, w.label)} (${w.progressPct}%) · ${w.subtitle}`}
                className={cn(
                  "flex flex-col gap-1 rounded-[5px] border px-2 py-1.5 text-left transition-colors cursor-pointer",
                  isFiltered
                    ? "border-[#d89b60] bg-[#d89b60]/14"
                    : isCurrent
                      ? "border-[#d89b60]/45 bg-[#1a1816]"
                      : w.status === "done"
                        ? "border-[#232120] bg-[#0f100f] hover:border-[#343230]"
                        : "border-[#1f1d1c] bg-[#0e0d0d] hover:border-[#302d2b]",
                )}
              >
                <div className="flex w-full items-center justify-between gap-1 font-mono-code text-[10px]">
                  <span
                    className={cn(
                      "font-semibold",
                      w.workingCount > 0 || isCurrent
                        ? "text-[#d89b60]"
                        : w.status === "done"
                          ? "text-[#77c991]"
                          : w.status === "blocked"
                            ? "text-[#e07d78]"
                            : "text-[#78746e]",
                    )}
                  >
                    {w.code}
                  </span>
                  <span
                    className={cn(
                      "tabular-nums text-[9.5px]",
                      w.progressPct >= 100
                        ? "text-[#77c991]"
                        : w.workingCount > 0
                          ? "text-[#f0d0a8]"
                          : "text-[#8a867f]",
                    )}
                  >
                    {w.progressPct}%
                  </span>
                </div>
                <span className="w-full truncate text-[10.5px] text-[#c7c3bc]">
                  {waveLabel(w.wave, w.label)}
                </span>
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-[#1e1c1b]">
                  <div
                    className={cn("h-full rounded-full transition-all duration-500", waveBarColor(w))}
                    style={{ width: `${Math.max(w.progressPct > 0 ? 6 : 0, w.progressPct)}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>

        {/* Live Running Agents Panel (Clean compact rows with tool badge, ticking timer & 1-click stop) */}
        {summary.activeWorkingBots.length > 0 && (
          <div className="space-y-1.5 border-t border-[#1e1c1b] pt-2.5">
            {visibleWorkingBots.map((wb) => {
              const elapsed = fmtElapsed(wb.workingStartedAt, nowMs);
              const activity = cleanLiveActivity(wb.task);
              return (
                <div
                  key={wb.id}
                  className="flex items-center justify-between gap-2 rounded-[5px] border border-[#d89b60]/35 bg-[#d89b60]/[0.07] px-2.5 py-1.5 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => onSelectBot(wb.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#d89b60] animate-pulse" />
                    <span className="shrink-0 font-medium text-[#f5dec0]">
                      {botDisplayName(wb.id, wb.name)}
                    </span>
                    <span className="shrink-0 rounded-[3px] border border-[#d89b60]/30 bg-[#0d0c0c]/70 px-1 py-[0.5px] font-mono-code text-[9.5px] text-[#d89b60]">
                      W{wb.wave}
                    </span>
                    {wb.liveToolName && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-[3px] bg-[#221f1c] px-1.5 py-[0.5px] font-mono-code text-[9.5px] text-[#e4b584]">
                        <Terminal className="h-2.5 w-2.5" />
                        {wb.liveToolName}
                      </span>
                    )}
                    {activity && (
                      <span className="min-w-0 truncate text-[#b8afa2]">{activity}</span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    {elapsed && (
                      <span className="inline-flex items-center gap-1 font-mono-code text-[10px] tabular-nums text-[#d89b60]">
                        <Clock className="h-2.5 w-2.5" />
                        {elapsed}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void onAbortBot(wb.id)}
                      title={L(`中止 ${wb.name}`, `Abort ${wb.id}`)}
                      className="inline-flex items-center gap-1 rounded-[4px] border border-[#d66560]/40 bg-[#d66560]/12 px-1.5 py-0.5 font-mono-code text-[9.5px] text-[#ee908b] transition-colors hover:bg-[#d66560]/25 cursor-pointer"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      {L("中止", "Stop")}
                    </button>
                  </div>
                </div>
              );
            })}

            {(hiddenWorkingCount > 0 || (showAllWorking && summary.activeWorkingBots.length > 3)) && (
              <button
                type="button"
                onClick={() => setShowAllWorking((s) => !s)}
                className="font-mono-code text-[10.5px] text-[#d89b60] hover:underline cursor-pointer"
              >
                {showAllWorking
                  ? L("收起运行中列表", "Collapse running list")
                  : L(`展开其余 ${hiddenWorkingCount} 个运行中角色`, `Show ${hiddenWorkingCount} more running`)}
              </button>
            )}

            {(summary.concurrency?.queuedBotIds?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-[5px] border border-[#2a2725] bg-[#161514] px-2.5 py-1.5 font-mono-code text-[10.5px] text-[#b8b4ad]">
                <span className="text-[#d89b60]">
                  {L(
                    `并发排队中（${summary.concurrency!.queuedBotIds.length}）：`,
                    `Queued (${summary.concurrency!.queuedBotIds.length}):`,
                  )}
                </span>
                {summary.concurrency!.queuedBotIds.map((qid, i) => (
                  <button
                    key={`${qid}-${i}`}
                    type="button"
                    onClick={() => onSelectBot(qid)}
                    className="rounded-[3px] border border-[#2e2b29] bg-[#0d0c0c] px-1.5 py-0.5 text-[10px] text-[#dcd9d3] hover:border-[#d89b60]/50 cursor-pointer"
                  >
                    {qid}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Blocked / Attention Strip */}
        {summary.blockedBots.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[#1e1c1b] pt-2 text-[11px]">
            <span className="inline-flex items-center gap-1 font-mono-code text-[10px] text-[#e07d78]">
              <AlertTriangle className="h-3 w-3" />
              {L("待处理", "Attention")}
            </span>
            {summary.blockedBots.slice(0, 4).map((bb) => (
              <button
                key={bb.id}
                type="button"
                onClick={() => onSelectBot(bb.id)}
                title={bb.reason}
                className="inline-flex items-center gap-1 rounded-[4px] border border-[#d66560]/35 bg-[#d66560]/10 px-2 py-0.5 text-[10.5px] text-[#ee908b] hover:bg-[#d66560]/20 cursor-pointer"
              >
                {botDisplayName(bb.id, bb.name)}
              </button>
            ))}
            {summary.blockedBots.length > 4 && (
              <span className="font-mono-code text-[10px] text-[#8a867f]">
                +{summary.blockedBots.length - 4}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 2. PER-WAVE REAL-TIME PROGRESS CARDS (W0–W5) */}
      <div className="space-y-2">
        {visibleWaves.map((wave) => {
          const wNodes = wave.nodeIds
            .map((id) => nodesById.get(id))
            .filter((x): x is WorkflowNode => Boolean(x));
          const isCurrent = wave.wave === summary.currentWave;
          const isDelivery = wave.wave === 5;
          const expanded = isWaveExpanded(wave.wave);
          const pill = waveStatusPill(wave);
          const stepText = formatWaveStep(wave, wNodes);

          return (
            <div
              key={wave.wave}
              className={cn(
                "rounded-[7px] border transition-colors",
                wave.workingCount > 0
                  ? "border-[#d89b60]/50 bg-[#141210]"
                  : isCurrent
                    ? "border-[#d89b60]/30 bg-[#131211]"
                    : "border-[#211f1e] bg-[#100f0f]",
              )}
            >
              {/* Collapsible Header + Dedicated Per-Wave Progress Bar */}
              <div className="space-y-2 px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => toggleWave(wave.wave)}
                    className="flex min-w-0 items-center gap-2 text-left cursor-pointer"
                  >
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#6d6a65]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#6d6a65]" />
                    )}
                    <span
                      className={cn(
                        "font-mono-code text-[10.5px] font-semibold",
                        wave.workingCount > 0 || isCurrent
                          ? "text-[#d89b60]"
                          : wave.status === "done"
                            ? "text-[#77c991]"
                            : "text-[#78746e]",
                      )}
                    >
                      {wave.code}
                    </span>
                    <span className="truncate text-[12px] font-medium text-[#eceae6]">
                      {waveLabel(wave.wave, wave.label)}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 rounded-[4px] border px-1.5 py-[0.5px] font-mono-code text-[9.5px]",
                        pill.cls,
                      )}
                    >
                      {pill.label}
                    </span>
                    {wave.wave === 4 && (
                      <span
                        title={L(
                          "审片官发现缺陷可经由导演定向打回返工（最多 3 轮）",
                          "Adversarial critic routes visual defects back via Director for up to 3 rework rounds",
                        )}
                        className="hidden items-center gap-1 rounded-[4px] border border-[#d66560]/25 bg-[#d66560]/[0.07] px-1.5 py-[1px] font-mono-code text-[9.5px] text-[#e07d78] xl:inline-flex"
                      >
                        <RotateCcw className="h-2.5 w-2.5" />
                        {L("返工闭环", "Rework Loop")}
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-2 font-mono-code text-[10.5px]">
                    {wave.artifacts.slice(0, 2).map((art) => (
                      <span
                        key={art.label}
                        className={cn(
                          "hidden items-center gap-1 rounded-[4px] text-[10px] lg:inline-flex",
                          art.ready ? "text-[#77c991]" : "text-[#5e5b56]",
                        )}
                      >
                        {art.ready ? (
                          <CheckCircle2 className="h-2.5 w-2.5" />
                        ) : (
                          <Circle className="h-2 w-2" />
                        )}
                        {art.label}
                      </span>
                    ))}
                    {!isDelivery && wave.totalCount > 0 && (
                      <span className="tabular-nums text-[10px] text-[#78746e]">
                        {wave.passedCount}/{wave.totalCount}
                      </span>
                    )}
                    <span
                      className={cn(
                        "w-[34px] text-right font-semibold tabular-nums",
                        wave.progressPct >= 100
                          ? "text-[#77c991]"
                          : wave.workingCount > 0
                            ? "text-[#f0d0a8]"
                            : wave.progressPct > 0
                              ? "text-[#dcd9d3]"
                              : "text-[#66635e]",
                      )}
                    >
                      {wave.progressPct}%
                    </span>
                  </div>
                </div>

                {/* Real-Time Wave Progress Bar + Live Step Caption */}
                <div className="space-y-1 pl-5">
                  <div className="h-[5px] w-full overflow-hidden rounded-full bg-[#1b1918]">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-500",
                        waveBarColor(wave),
                        wave.workingCount > 0 && "animate-pulse",
                      )}
                      style={{ width: `${Math.max(wave.progressPct > 0 ? 3 : 0, wave.progressPct)}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10.5px]">
                    <span
                      className={cn(
                        "truncate",
                        wave.workingCount > 0
                          ? "text-[#e4b584]"
                          : wave.status === "blocked"
                            ? "text-[#e07d78]"
                            : "text-[#7c7872]",
                      )}
                    >
                      {stepText}
                    </span>
                  </div>
                </div>
              </div>

              {/* Collapsed Compact Chip Strip */}
              {!expanded && !isDelivery && wNodes.length > 0 && (
                <div className="flex flex-wrap gap-1.5 border-t border-[#1c1a19] px-3 py-2">
                  {wNodes.map((node) => {
                    const isSelected = node.id === activeBotId;
                    const isRelated = upstreamSet.has(node.id) || downstreamSet.has(node.id);
                    const elapsed = node.status === "working" ? fmtElapsed(node.workingStartedAt, nowMs) : null;
                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => onSelectBot(node.id)}
                        title={`${botDisplayName(node.id, node.name)} (${node.id}) · ${statusLabel(node.status)} · ${node.modelLabel}`}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-1 text-[11px] transition-colors cursor-pointer",
                          node.status === "working"
                            ? "border-[#d89b60]/55 bg-[#d89b60]/12 text-[#f0d0a8]"
                            : isSelected
                              ? "border-[#eceae6]/60 bg-[#22201f] text-[#f5f3ef]"
                              : isRelated
                                ? "border-[#d89b60]/35 bg-[#d89b60]/[0.06] text-[#e4b584]"
                                : "border-[#232120] bg-[#0d0c0c] text-[#b8b4ad] hover:border-[#3a3634] hover:text-[#eceae6]",
                        )}
                      >
                        <span className={cn("h-1.5 w-1.5 rounded-full", nodeSignalDot(node))} />
                        <span>{botDisplayName(node.id, node.name)}</span>
                        {elapsed ? (
                          <span className="font-mono-code text-[9.5px] tabular-nums text-[#d89b60]">
                            {elapsed}
                          </span>
                        ) : node.gateStatus === "PASS" ? (
                          <span className="font-mono-code text-[9px] text-[#77c991]">✓</span>
                        ) : node.gateStatus === "FAIL" ? (
                          <span className="font-mono-code text-[9px] text-[#e07d78]">✕</span>
                        ) : null}
                        {node.status === "blocked" ? (
                          <span
                            className="inline-flex items-center gap-0.5 font-mono-code text-[9px] text-[#e07d78]"
                            title={L("当前已触发熔断停止", "Currently blocked")}
                          >
                            <ShieldAlert className="h-2.5 w-2.5" />
                          </span>
                        ) : node.status === "working" && (node.currentRunGuardrailBlocks ?? 0) > 0 ? (
                          <span
                            className="inline-flex items-center gap-0.5 font-mono-code text-[9px] text-[#e4b584]"
                            title={L(
                              `本轮已自动防护 ${node.currentRunGuardrailBlocks} 次越权`,
                              `Protected ${node.currentRunGuardrailBlocks}x in current run`,
                            )}
                          >
                            <ShieldCheck className="h-2.5 w-2.5" />
                            {node.currentRunGuardrailBlocks}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Expanded Agent Cards / W5 Delivery Real Progress Meters */}
              {expanded && (
                <div className="border-t border-[#1d1b1a] p-2.5">
                  {isDelivery ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {/* HITL + Frozen Snapshot */}
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="flex flex-col justify-between gap-2 rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2.5 py-2 text-left transition-colors hover:border-[#3c3936] cursor-pointer"
                      >
                        <div className="flex items-center justify-between font-mono-code text-[9.5px] text-[#6d6a65]">
                          <span>{L("人工放行 · 冻结快照", "HITL GATE · SNAPSHOT")}</span>
                          <span className={project?.render.approved ? "text-[#77c991]" : "text-[#dfb16f]"}>
                            {project?.render.approved ? L("已放行 ✓", "Approved ✓") : L("待放行", "Pending")}
                          </span>
                        </div>
                        <div className="truncate font-mono-code text-[11px] text-[#dcd9d3]">
                          {project?.render.frozenScene
                            ? `${L("快照", "Frozen")}: ${project.render.frozenScene}`
                            : L("尚未冻结不可变场景快照", "No frozen snapshot yet")}
                        </div>
                      </button>

                      {/* Final MP4 Cut */}
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("video")}
                        className="flex flex-col justify-between gap-2 rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2.5 py-2 text-left transition-colors hover:border-[#3c3936] cursor-pointer"
                      >
                        <div className="flex items-center justify-between font-mono-code text-[9.5px] text-[#6d6a65]">
                          <span>{L("最终压片交付", "FINAL CUT MP4")}</span>
                          <span className={project?.phase.finalVideoReady ? "text-[#77c991]" : "text-[#78746e]"}>
                            {project?.phase.finalVideoReady ? "100%" : "0%"}
                          </span>
                        </div>
                        <div className="text-[11.5px] font-medium">
                          {project?.phase.finalVideoReady ? (
                            <span className="text-[#77c991]">
                              {L(
                                `${project.render.videos.length} 个成片已就绪 →`,
                                `${project.render.videos.length} MP4 Ready →`,
                              )}
                            </span>
                          ) : (
                            <span className="text-[#78746e]">{L("等待 EXR 与洗片完成", "Awaiting EXR & optical develop")}</span>
                          )}
                        </div>
                      </button>

                      {/* EXR Batch Render Real Progress Bar */}
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="space-y-1.5 rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2.5 py-2 text-left transition-colors hover:border-[#3c3936] cursor-pointer"
                      >
                        <div className="flex items-center justify-between font-mono-code text-[10px]">
                          <span className="text-[#8a867f]">{L("EXR 全片渲染", "EXR Batch Render")}</span>
                          <span className="tabular-nums text-[#eceae6]">
                            {exrCount}/{totalFrames} · {exrPct}%
                          </span>
                        </div>
                        <div className="h-[5px] w-full overflow-hidden rounded-full bg-[#1c1a19]">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all duration-500",
                              exrPct >= 100 ? "bg-[#63b97f]" : "bg-[#d89b60]",
                            )}
                            style={{ width: `${exrPct}%` }}
                          />
                        </div>
                      </button>

                      {/* Optical Develop Real Progress Bar */}
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="space-y-1.5 rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2.5 py-2 text-left transition-colors hover:border-[#3c3936] cursor-pointer"
                      >
                        <div className="flex items-center justify-between font-mono-code text-[10px]">
                          <span className="text-[#8a867f]">{L("人眼光学洗片", "Optical Develop")}</span>
                          <span className="tabular-nums text-[#eceae6]">
                            {devCount}/{totalFrames} · {devPct}%
                          </span>
                        </div>
                        <div className="h-[5px] w-full overflow-hidden rounded-full bg-[#1c1a19]">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all duration-500",
                              devPct >= 100 ? "bg-[#63b97f]" : "bg-[#d89b60]",
                            )}
                            style={{ width: `${devPct}%` }}
                          />
                        </div>
                      </button>
                    </div>
                  ) : wNodes.length === 0 ? (
                    <div className="flex items-center justify-between px-1 py-1 text-[11px] text-[#6d6a65]">
                      <span>
                        {L(
                          "7 人精简编制下由总控导演合并承担",
                          "Handled by Director in 7-agent compact mode",
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => void onSwitchPreset("cinema-22")}
                        className="font-mono-code text-[10.5px] text-[#d89b60] hover:underline cursor-pointer"
                      >
                        {L("切到 22 人全组 →", "Switch to 22-Agent Crew →")}
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {wNodes.map((node) => {
                        const isSelected = node.id === activeBotId;
                        const isWorking = node.status === "working";
                        const elapsed = isWorking ? fmtElapsed(node.workingStartedAt, nowMs) : null;
                        const liveText = cleanLiveActivity(node.currentTask) || (node.gateHint ? node.gateHint : null);
                        return (
                          <div
                            key={node.id}
                            className={cn(
                              "flex flex-col gap-1 rounded-[5px] border px-2.5 py-2 transition-colors",
                              isWorking
                                ? "border-[#d89b60]/65 bg-[#d89b60]/[0.08]"
                                : isSelected
                                  ? "border-[#eceae6]/55 bg-[#1b1a19]"
                                  : "border-[#22201f] bg-[#0d0c0c] hover:border-[#383533] hover:bg-[#141312]",
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => onSelectBot(node.id)}
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                              >
                                <span
                                  className={cn(
                                    "h-1.5 w-1.5 shrink-0 rounded-full",
                                    nodeSignalDot(node),
                                  )}
                                />
                                <span className="truncate text-[12px] font-medium text-[#eceae6]">
                                  {botDisplayName(node.id, node.name)}
                                </span>
                                <span className="shrink-0 font-mono-code text-[9.5px] text-[#66635e]">
                                  {node.id}
                                </span>
                              </button>

                              <div className="flex shrink-0 items-center gap-1.5 font-mono-code text-[9.5px]">
                                {isWorking ? (
                                  <>
                                    {(node.currentRunGuardrailBlocks ?? 0) > 0 && (
                                      <span
                                        className="inline-flex items-center gap-0.5 text-[#e4b584]"
                                        title={L(
                                          `本轮运行中安全围栏已防护 ${node.currentRunGuardrailBlocks} 次（正常运行）`,
                                          `Guardrail protected ${node.currentRunGuardrailBlocks}x during current run`,
                                        )}
                                      >
                                        <ShieldCheck className="h-2.5 w-2.5" />
                                        {node.currentRunGuardrailBlocks}
                                      </span>
                                    )}
                                    {elapsed && (
                                      <span className="tabular-nums text-[#e4b584]">{elapsed}</span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => void onAbortBot(node.id)}
                                      title={L(`中止 ${node.name}`, `Stop ${node.id}`)}
                                      className="rounded-[3px] border border-[#d66560]/40 bg-[#d66560]/12 p-0.5 text-[#ee908b] hover:bg-[#d66560]/25 cursor-pointer"
                                    >
                                      <Square className="h-2.5 w-2.5 fill-current" />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {node.costUsd > 0 && (
                                      <span className="tabular-nums text-[#8a867f]">
                                        ${node.costUsd.toFixed(2)}
                                      </span>
                                    )}
                                    {node.status === "blocked" ? (
                                      <span
                                        className="inline-flex items-center gap-0.5 text-[#e07d78]"
                                        title={L(
                                          node.lastError || "已触发熔断保护",
                                          node.lastError || "Blocked by safety breaker",
                                        )}
                                      >
                                        <ShieldAlert className="h-2.5 w-2.5" />
                                        {L("熔断", "BLK")}
                                      </span>
                                    ) : node.guardrailBlocks > 0 ? (
                                      <span
                                        className="inline-flex items-center gap-0.5 text-[#6d6a65]"
                                        title={L(
                                          `历史安全围栏防护 ${node.guardrailBlocks} 次（已自动拦截，非当前故障或卡死）`,
                                          `Historical guardrail protections: ${node.guardrailBlocks} (audit count, not active error)`,
                                        )}
                                      >
                                        <ShieldCheck className="h-2.5 w-2.5" />
                                        {node.guardrailBlocks}
                                      </span>
                                    ) : null}
                                    {node.gateStatus === "PASS" && (
                                      <span className="text-[#77c991]">PASS</span>
                                    )}
                                    {node.gateStatus === "WARN" && (
                                      <span className="text-[#dfb16f]">WARN</span>
                                    )}
                                    {node.gateStatus === "FAIL" && (
                                      <span className="text-[#e07d78]">FAIL</span>
                                    )}
                                    {node.gateStatus === "MISSING" && (
                                      <span className="text-[#66635e]">WAIT</span>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>

                            {(node.liveToolName || liveText) && (
                              <button
                                type="button"
                                onClick={() => onSelectBot(node.id)}
                                className="flex items-center gap-1.5 text-left cursor-pointer"
                              >
                                {node.liveToolName && (
                                  <span className="shrink-0 rounded-[3px] bg-[#24201c] px-1 py-[0.5px] font-mono-code text-[9px] text-[#e4b584]">
                                    {node.liveToolName}
                                  </span>
                                )}
                                <span
                                  className={cn(
                                    "truncate text-[10.5px]",
                                    isWorking ? "text-[#d5cabd]" : "text-[#7c7872]",
                                  )}
                                >
                                  {liveText}
                                </span>
                              </button>
                            )}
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

      {/* 3. CLEAN TABBED BOTTOM INSPECTOR (A2A Activity Feed | Selected Agent Card) */}
      <div className="rounded-[7px] border border-[#22201f] bg-[#100f0f]">
        <div className="flex items-center justify-between border-b border-[#1e1c1b] px-3 py-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setBottomTab("feed")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[4px] px-2 py-1 text-[11.5px] transition-colors cursor-pointer",
                bottomTab === "feed"
                  ? "bg-[#1f1d1c] font-medium text-[#eceae6]"
                  : "text-[#7c7872] hover:text-[#d6d3cd]",
              )}
            >
              <Network className="h-3 w-3 text-[#d89b60]" />
              {L("派活轨迹", "A2A Dispatches")}
              <span className="font-mono-code text-[10px] text-[#78746e]">
                {recentDispatches.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setBottomTab("card")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[4px] px-2 py-1 text-[11.5px] transition-colors cursor-pointer",
                bottomTab === "card"
                  ? "bg-[#1f1d1c] font-medium text-[#eceae6]"
                  : "text-[#7c7872] hover:text-[#d6d3cd]",
              )}
            >
              <Layers className="h-3 w-3 text-[#9c9891]" />
              {L("角色契约", "Agent Card")} ·{" "}
              {selectedNode ? botDisplayName(selectedNode.id, selectedNode.name) : ""}
            </button>
          </div>

          {bottomTab === "card" && selectedNode && (
            <Button size="xs" variant="secondary" onClick={() => onConfigureBot(selectedNode.id)}>
              <SlidersHorizontal className="h-3 w-3" />
              {L("配置", "Configure")}
            </Button>
          )}
        </div>

        <div className="p-2.5">
          {bottomTab === "feed" ? (
            recentDispatches.length === 0 ? (
              <div className="py-5 text-center font-mono-code text-[11px] text-[#66635e]">
                {L(
                  "暂无派活记录 · 向总控导演发送指令即可追踪全剧组协同",
                  "No A2A dispatches yet · Send a prompt to Director to track crew handoffs",
                )}
              </div>
            ) : (
              <div className="max-h-[200px] divide-y divide-[#1a1817] overflow-y-auto">
                {recentDispatches.map((d) => {
                  const st = A2A_STATE_STYLE[d.state];
                  return (
                    <button
                      key={d.dispatchId}
                      type="button"
                      onClick={() => onSelectBot(d.toId)}
                      className="flex w-full flex-col gap-0.5 rounded-[4px] px-2 py-2 text-left transition-colors hover:bg-[#171615] cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono-code text-[10.5px]">
                        <span className="flex min-w-0 items-center gap-1 text-[#eceae6]">
                          <span className="shrink-0 text-[#8a867f]">{d.fromId}</span>
                          <ArrowRight className="h-2.5 w-2.5 shrink-0 text-[#d89b60]" />
                          <span className="truncate font-medium">
                            {botDisplayName(d.toId, d.toName)}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span className={cn("rounded-[3px] border px-1.5 py-[1px] text-[9px]", st.cls)}>
                            {st.label} · r{d.attempts}
                          </span>
                          <span className="text-[9.5px] text-[#5e5b56]">{fmtTime(d.ts)}</span>
                        </span>
                      </div>
                      <div className="truncate text-[11px] text-[#8a867f]">{d.firstLine}</div>
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            selectedNode && (
              <div className="space-y-2.5 font-mono-code text-[11px]">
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
                <div className="grid grid-cols-1 gap-2 border-t border-[#1c1a19] pt-2 sm:grid-cols-2">
                  <div>
                    <div className="text-[9.5px] text-[#66635e]">{L("上游依赖", "UPSTREAM")}</div>
                    <div className="mt-0.5 text-[#c7c3bc]">
                      {selectedNode.upstreamIds.length
                        ? selectedNode.upstreamIds.join(", ")
                        : L("无前置依赖", "None (Root)")}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9.5px] text-[#66635e]">{L("交付产物", "ARTIFACTS")}</div>
                    <div
                      className="mt-0.5 truncate text-[#c7c3bc]"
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
      </div>
    </div>
  );
}
