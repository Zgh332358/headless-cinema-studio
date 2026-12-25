import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Layers,
  Network,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import { cn, fmtTime, STATUS_DOT_CLASS } from "../lib/utils";
import type {
  A2ATaskState,
  BotDepartment,
  CrewPresetId,
  ProjectSnapshot,
  WorkflowGraphSnapshot,
  WorkflowNode,
} from "../types";
import { Badge, Button } from "./ui/primitives";

interface WorkflowGraphPaneProps {
  workflow: WorkflowGraphSnapshot | null;
  project: ProjectSnapshot | null;
  activeBotId: string;
  onSelectBot: (botId: string) => void;
  onConfigureBot: (botId: string) => void;
  onSwitchPreset: (preset: CrewPresetId) => Promise<void>;
  onSelectStageTab: (tab: string) => void;
  onRefreshState: () => Promise<void>;
}

const DEPT_LABEL: Record<BotDepartment, string> = {
  development: "剧本开发",
  direction: "导演 / 总装",
  house: "房屋与室内",
  garden: "花园与远景",
  character: "人物与视效",
  post_qa: "声光与审片",
};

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

function nodeSignalDot(node: WorkflowNode): string {
  if (node.status === "working") return "bg-[#d89b60] animate-pulse";
  if (node.gateStatus === "FAIL" || node.status === "blocked" || node.status === "error") {
    return "bg-[#d66560]";
  }
  if (node.gateStatus === "WARN") return "bg-[#d49e54]";
  if (node.gateStatus === "PASS") return "bg-[#63b97f]";
  return STATUS_DOT_CLASS[node.status] || "bg-[#4f4c48]";
}

/**
 * Progressive-Disclosure Harness Workflow Monitor (Linear / LangGraph Studio / Temporal aesthetic):
 * - Horizontal W0–W5 stage stepper at top for 1-second situational awareness
 * - Active wave expands into clean signal-rich cards; waiting/completed waves stay as crisp single-line chips
 * - Single clean tabbed inspector at the bottom (A2A Handoffs | Selected Agent Contract)
 */
export function WorkflowGraphPane({
  workflow,
  project,
  activeBotId,
  onSelectBot,
  onConfigureBot,
  onSwitchPreset,
  onSelectStageTab,
  onRefreshState,
}: WorkflowGraphPaneProps) {
  const { L, botDisplayName, statusLabel, deptLabel, waveLabel } = useI18n();
  const [focusedWave, setFocusedWave] = useState<number | null>(null);
  const [expandedWaves, setExpandedWaves] = useState<Record<number, boolean>>({});
  const [bottomTab, setBottomTab] = useState<"feed" | "card">("feed");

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
  const exrPct = Math.min(100, Math.round(((project?.render.exrCount || 0) / totalFrames) * 100));
  const devPct = Math.min(100, Math.round(((project?.render.developedCount || 0) / totalFrames) * 100));

  const visibleWaves = focusedWave === null ? waves : waves.filter((w) => w.wave === focusedWave);

  const isWaveExpanded = (waveNum: number) => {
    if (expandedWaves[waveNum] !== undefined) return expandedWaves[waveNum];
    if (focusedWave !== null) return true;
    return waveNum === summary.currentWave || waveNum === 5;
  };

  const toggleWave = (waveNum: number) => {
    setExpandedWaves((prev) => ({ ...prev, [waveNum]: !isWaveExpanded(waveNum) }));
  };

  return (
    <div className="space-y-4">
      {/* 1. CLEAN TOP PIPELINE HEADER + HORIZONTAL W0–W5 STEPPER */}
      <div className="space-y-3 rounded-[8px] border border-[#242221] bg-[#121111] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[13px] font-semibold tracking-tight text-[#f0eee9]">
              {summary.currentWaveCode} · {waveLabel(summary.currentWave, summary.currentWaveLabel)}
            </span>
            <span className="font-mono-code text-[11px] text-[#7c7872]">
              {L("门禁", "Gates")}{" "}
              <span
                className={
                  summary.passedGates === summary.totalGates && summary.totalGates > 0
                    ? "text-[#77c991]"
                    : "text-[#dcd9d3]"
                }
              >
                {summary.passedGates}/{summary.totalGates}
              </span>
            </span>
            {summary.totalDispatches > 0 && (
              <span className="font-mono-code text-[11px] text-[#7c7872]">
                {L("派活", "Dispatches")}{" "}
                <span className="text-[#dcd9d3]">{summary.totalDispatches}</span>
                {summary.reworkDispatches > 0 && (
                  <span className="text-[#dfb16f]">
                    {" "}
                    · {L("返工", "Rework")} {summary.reworkDispatches}
                  </span>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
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
            <Button size="icon" variant="ghost" onClick={onRefreshState} title={L("刷新状态", "Refresh")} className="h-6 w-6">
              <RefreshCw className="h-3 w-3" />
            </Button>
          </div>
        </div>

        {/* Horizontal 6-Wave Stepper (click to filter / click again to show all) */}
        <div className="grid grid-cols-3 gap-1 sm:grid-cols-6">
          {waves.map((w) => {
            const isCurrent = w.wave === summary.currentWave;
            const isFiltered = focusedWave === w.wave;
            return (
              <button
                key={w.wave}
                type="button"
                onClick={() => setFocusedWave((curr) => (curr === w.wave ? null : w.wave))}
                title={`${w.code} ${w.label}：${w.subtitle}`}
                className={cn(
                  "flex flex-col items-start rounded-[5px] border px-2 py-1.5 text-left transition-colors cursor-pointer",
                  isFiltered
                    ? "border-[#d89b60] bg-[#d89b60]/14"
                    : isCurrent
                      ? "border-[#d89b60]/45 bg-[#1a1816]"
                      : w.status === "done"
                        ? "border-[#242221] bg-[#0f100f] hover:border-[#343230]"
                        : "border-[#1f1d1c] bg-[#0e0d0d] hover:border-[#302d2b]",
                )}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span
                    className={cn(
                      "font-mono-code text-[10px] font-semibold",
                      isCurrent
                        ? "text-[#d89b60]"
                        : w.status === "done"
                          ? "text-[#77c991]"
                          : "text-[#78746e]",
                    )}
                  >
                    {w.code}
                  </span>
                  {w.status === "done" ? (
                    <CheckCircle2 className="h-2.5 w-2.5 text-[#63b97f]" />
                  ) : isCurrent ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-[#d89b60] animate-pulse" />
                  ) : (
                    <Circle className="h-2 w-2 text-[#3a3735]" />
                  )}
                </div>
                <span className="mt-0.5 w-full truncate text-[10.5px] text-[#c7c3bc]">
                  {waveLabel(w.wave, w.label)}
                </span>
              </button>
            );
          })}
        </div>

        {/* High-Signal Attention Strip (ONLY shown when agents are working or blocked) */}
        {(summary.activeWorkingBots.length > 0 || summary.blockedBots.length > 0) && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[#1e1c1b] pt-2 text-[11px]">
            {summary.activeWorkingBots.map((wb) => (
              <button
                key={wb.id}
                type="button"
                onClick={() => onSelectBot(wb.id)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#d89b60]/40 bg-[#d89b60]/12 px-2.5 py-0.5 text-[#f0d0a8] hover:bg-[#d89b60]/20 cursor-pointer"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#d89b60] animate-pulse" />
                {L("执行中", "Working")} · {botDisplayName(wb.id, wb.name)}
              </button>
            ))}
            {summary.blockedBots.slice(0, 3).map((bb) => (
              <button
                key={bb.id}
                type="button"
                onClick={() => onSelectBot(bb.id)}
                className="inline-flex items-center gap-1 rounded-full border border-[#d66560]/35 bg-[#d66560]/10 px-2.5 py-0.5 text-[#e07d78] hover:bg-[#d66560]/18 cursor-pointer"
              >
                <AlertTriangle className="h-3 w-3" />
                {L("待处理", "Attention")} · {botDisplayName(bb.id, bb.name)}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 2. PROGRESSIVE-DISCLOSURE WAVE SWIMLANES (Calm chips when collapsed, airy cards when expanded) */}
      <div className="space-y-2">
        {visibleWaves.map((wave) => {
          const wNodes = wave.nodeIds
            .map((id) => nodesById.get(id))
            .filter((x): x is WorkflowNode => Boolean(x));
          const isCurrent = wave.wave === summary.currentWave;
          const isDelivery = wave.wave === 5;
          const expanded = isWaveExpanded(wave.wave);
          const passCount = wNodes.filter((n) => n.gateStatus === "PASS").length;

          return (
            <div
              key={wave.wave}
              className={cn(
                "rounded-[7px] border transition-colors",
                isCurrent
                  ? "border-[#d89b60]/35 bg-[#131211]"
                  : "border-[#211f1e] bg-[#100f0f]",
              )}
            >
              {/* Collapsible Wave Header */}
              <div className="flex items-center justify-between gap-2 px-3 py-2">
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
                      isCurrent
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
                  {wNodes.length > 0 && (
                    <span className="font-mono-code text-[10px] text-[#66635e]">
                      {passCount}/{wNodes.length}
                    </span>
                  )}
                  {wave.wave === 4 && (
                    <span
                      title={L(
                        "审片官发现缺陷可经由导演定向打回返工（最多 3 轮）",
                        "Adversarial critic routes visual defects back via Director for up to 3 rework rounds",
                      )}
                      className="hidden items-center gap-1 rounded-[4px] border border-[#d66560]/25 bg-[#d66560]/[0.07] px-1.5 py-[1px] font-mono-code text-[9.5px] text-[#e07d78] sm:inline-flex"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      {L("审片返工闭环", "Critic Rework Loop")}
                    </span>
                  )}
                </button>

                <div className="flex shrink-0 items-center gap-1.5 font-mono-code text-[10px]">
                  {wave.artifacts.slice(0, 2).map((art) => (
                    <span
                      key={art.label}
                      className={cn(
                        "hidden items-center gap-1 rounded-[4px] px-1.5 py-0.5 sm:inline-flex",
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
                </div>
              </div>

              {/* Collapsed Compact Chip Strip (replaces noisy wall of 23 identical boxes!) */}
              {!expanded && !isDelivery && wNodes.length > 0 && (
                <div className="flex flex-wrap gap-1.5 border-t border-[#1c1a19] px-3 py-2">
                  {wNodes.map((node) => {
                    const isSelected = node.id === activeBotId;
                    const isRelated = upstreamSet.has(node.id) || downstreamSet.has(node.id);
                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => onSelectBot(node.id)}
                        title={`${botDisplayName(node.id, node.name)} (${node.id}) · ${statusLabel(node.status)} · ${node.modelLabel}`}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-1 text-[11px] transition-colors cursor-pointer",
                          isSelected
                            ? "border-[#eceae6]/60 bg-[#22201f] text-[#f5f3ef]"
                            : isRelated
                              ? "border-[#d89b60]/40 bg-[#d89b60]/[0.07] text-[#e4b584]"
                              : "border-[#232120] bg-[#0d0c0c] text-[#b8b4ad] hover:border-[#3a3634] hover:text-[#eceae6]",
                        )}
                      >
                        <span className={cn("h-1.5 w-1.5 rounded-full", nodeSignalDot(node))} />
                        <span>{botDisplayName(node.id, node.name)}</span>
                        {node.gateStatus === "PASS" && (
                          <span className="font-mono-code text-[9px] text-[#77c991]">✓</span>
                        )}
                        {node.guardrailBlocks > 0 && (
                          <span className="font-mono-code text-[9px] text-[#e07d78]">
                            !{node.guardrailBlocks}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Expanded Airy Detail Cards (only for Active Wave / Delivery / user-expanded Wave) */}
              {expanded && (
                <div className="border-t border-[#1d1b1a] p-2.5">
                  {isDelivery ? (
                    <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2.5 py-2 text-left transition-colors hover:border-[#3c3936] cursor-pointer"
                      >
                        <div className="font-mono-code text-[9.5px] text-[#6d6a65]">
                          {L("批渲放行", "HITL GATE")}
                        </div>
                        <div className="mt-0.5 text-[11.5px] font-medium">
                          {project?.render.approved ? (
                            <span className="text-[#77c991]">{L("已放行 ✓", "Approved ✓")}</span>
                          ) : (
                            <span className="text-[#dfb16f]">{L("待人工放行", "Pending Approval")}</span>
                          )}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2.5 py-2 text-left transition-colors hover:border-[#3c3936] cursor-pointer"
                      >
                        <div className="font-mono-code text-[9.5px] text-[#6d6a65]">
                          {L("冻结快照", "SNAPSHOT")}
                        </div>
                        <div className="mt-0.5 truncate font-mono-code text-[11.5px] text-[#eceae6]">
                          {project?.render.frozenScene || L("尚未冻结", "Not Frozen")}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("render")}
                        className="rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2.5 py-2 text-left transition-colors hover:border-[#3c3936] cursor-pointer"
                      >
                        <div className="font-mono-code text-[9.5px] text-[#6d6a65]">
                          {L("EXR / 洗片", "EXR / DEV")}
                        </div>
                        <div className="mt-0.5 font-mono-code text-[11.5px] text-[#eceae6]">
                          {exrPct}% · {devPct}%
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectStageTab("video")}
                        className="rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2.5 py-2 text-left transition-colors hover:border-[#3c3936] cursor-pointer"
                      >
                        <div className="font-mono-code text-[9.5px] text-[#6d6a65]">
                          {L("成片交付", "FINAL CUT")}
                        </div>
                        <div className="mt-0.5 text-[11.5px] font-medium">
                          {project?.phase.finalVideoReady ? (
                            <span className="text-[#77c991]">
                              {L(
                                `${project.render.videos.length} 个成片 →`,
                                `${project.render.videos.length} MP4 Ready →`,
                              )}
                            </span>
                          ) : (
                            <span className="text-[#78746e]">{L("尚未压片", "Not Encoded")}</span>
                          )}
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
                        const liveText = cleanLiveActivity(node.currentTask);
                        return (
                          <button
                            key={node.id}
                            type="button"
                            onClick={() => onSelectBot(node.id)}
                            className={cn(
                              "flex flex-col gap-1 rounded-[5px] border px-2.5 py-2 text-left transition-colors cursor-pointer",
                              isWorking
                                ? "border-[#d89b60]/70 bg-[#d89b60]/[0.08]"
                                : isSelected
                                  ? "border-[#eceae6]/55 bg-[#1b1a19]"
                                  : "border-[#22201f] bg-[#0d0c0c] hover:border-[#383533] hover:bg-[#141312]",
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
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
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5 font-mono-code text-[9.5px]">
                                {node.costUsd > 0 && (
                                  <span className="text-[#8a867f]">${node.costUsd.toFixed(2)}</span>
                                )}
                                {node.guardrailBlocks > 0 && (
                                  <span className="inline-flex items-center gap-0.5 text-[#e07d78]">
                                    <ShieldAlert className="h-2.5 w-2.5" />
                                    {node.guardrailBlocks}
                                  </span>
                                )}
                                {node.gateStatus === "PASS" && (
                                  <span className="text-[#77c991]">PASS</span>
                                )}
                                {node.gateStatus === "WARN" && (
                                  <span className="text-[#dfb16f]">WARN</span>
                                )}
                                {node.gateStatus === "FAIL" && (
                                  <span className="text-[#e07d78]">FAIL</span>
                                )}
                              </div>
                            </div>
                            {liveText && (
                              <div className="truncate text-[11px] text-[#8a867f]">{liveText}</div>
                            )}
                          </button>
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
