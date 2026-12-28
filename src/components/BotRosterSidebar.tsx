import * as Tooltip from "@radix-ui/react-tooltip";
import {
  Activity,
  AudioLines,
  Boxes,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  Clapperboard,
  ClipboardCheck,
  Eye,
  Film,
  Home,
  Images,
  LayoutDashboard,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Trees,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import type {
  BotDepartment,
  BotRosterItem,
  CrewPresetId,
  PipelineJobSnapshot,
  ProjectSnapshot,
  RosterSummary,
  WorkflowGraphSnapshot,
} from "../types";

interface BotRosterSidebarProps {
  roster: RosterSummary | null;
  project: ProjectSnapshot | null;
  workflow: WorkflowGraphSnapshot | null;
  pipelineJobs: PipelineJobSnapshot[];
  activeBotId: string;
  activeStageTab: string;
  onSelectBot: (botId: string) => void;
  onSelectStageTab: (tab: string) => void;
  onConfigureBot: (botId: string) => void;
  onDeleteBot: (botId: string) => Promise<void>;
  onOpenAddBuilder: () => void;
  onSwitchPreset: (preset: CrewPresetId) => Promise<void>;
  onCollapseSidebar: () => void;
}

/** Crisp Geometric Aperture / Burst Brand Mark (Video-Calibrated) */
function StudioBrandMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-[19px] w-[19px] shrink-0 text-[var(--hc-text)]"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 2.5v4.2M12 17.3v4.2M2.5 12h4.2M17.3 12h4.2M5.28 5.28l2.97 2.97M15.75 15.75l2.97 2.97M18.72 5.28l-2.97 2.97M8.25 15.75l-2.97 2.97"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <circle cx="12" cy="12" r="2.2" fill="var(--hc-accent)" />
    </svg>
  );
}

/** Tactile Jewel Solid Rounded-Square Icon Tile (matching FinTrack's vibrant category icons) */
function IconTile({
  bg,
  children,
}: {
  bg: string;
  children: ReactNode;
}) {
  return (
    <span
      className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[6px] text-white shadow-[0_1px_2px_rgba(17,17,19,0.14)]"
      style={{ backgroundColor: bg }}
    >
      {children}
    </span>
  );
}

/** Nested Tree Child Agent Row with L-Connector & Active-Only Glow */
function RosterBotTreeRow({
  item,
  active,
  gateStatus,
  onSelect,
  onConfigure,
  onDelete,
}: {
  item: BotRosterItem;
  active: boolean;
  gateStatus?: "PASS" | "WARN" | "FAIL" | "MISSING" | "NA";
  onSelect: () => void;
  onConfigure: () => void;
  onDelete?: () => void;
}) {
  const { L, botDisplayName, statusLabel } = useI18n();
  const r = item.role;
  const displayName = botDisplayName(r.id, r.name);
  const isWorking = item.status === "working";
  const isBlocked = item.status === "blocked" || item.status === "error" || gateStatus === "FAIL";
  const isPassed = gateStatus === "PASS";

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <div
          role="button"
          tabIndex={0}
          onClick={onSelect}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onSelect()}
          className={cn(
            "group relative flex h-[30px] w-full items-center justify-between gap-1.5 rounded-[8px] px-2.5 text-left transition-all duration-150 cursor-pointer",
            // Delicate horizontal L-branch tick connecting to vertical parent tree line
            "before:pointer-events-none before:absolute before:-left-[12px] before:top-1/2 before:h-px before:w-[10px] before:bg-[var(--hc-tree-line)]",
            isWorking
              ? "bg-[var(--hc-accent-soft)] text-[var(--hc-accent-text)] font-medium"
              : active
                ? "bg-[var(--hc-active)] text-[var(--hc-text)] font-medium"
                : "text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {/* Active-Only Illumination Dot */}
            <span
              className={cn(
                "h-[6px] w-[6px] shrink-0 rounded-full transition-all",
                isWorking
                  ? "bg-[var(--hc-accent)] shadow-[0_0_0_3px_var(--hc-accent-soft)] animate-pulse"
                  : isBlocked
                    ? "bg-[var(--hc-fail)]"
                    : isPassed
                      ? "bg-[var(--hc-ok)]"
                      : "bg-[var(--hc-dot-subtle)]",
              )}
              title={statusLabel(item.status)}
            />
            <span className="truncate text-[12.5px] leading-none">{displayName}</span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {isWorking && (
              <span className="font-mono-code text-[9.5px] font-medium text-[var(--hc-accent-text)]">
                LIVE
              </span>
            )}

            {item.status === "blocked" ? (
              <span
                className="inline-flex items-center gap-0.5 font-mono-code text-[9.5px] font-medium text-[var(--hc-fail-text)]"
                title={L(
                  item.lastError || "当前角色已触发预算或围栏熔断",
                  item.lastError || "Bot currently blocked by budget or guardrail breaker",
                )}
              >
                <ShieldAlert className="h-3 w-3" />
              </span>
            ) : isWorking && (item.currentRunGuardrailBlocks ?? 0) > 0 ? (
              <span
                className="inline-flex items-center gap-0.5 font-mono-code text-[9.5px] text-[var(--hc-accent-text)]"
                title={L(
                  `本轮执行安全围栏已自动防护 ${item.currentRunGuardrailBlocks} 次`,
                  `Guardrail protected ${item.currentRunGuardrailBlocks}x in active run`,
                )}
              >
                <ShieldCheck className="h-3 w-3" />
                {item.currentRunGuardrailBlocks}
              </span>
            ) : null}

            {r.isCustom && onDelete && (
              <button
                type="button"
                title={L(`删除自定义 Bot ${displayName}`, `Delete custom bot ${displayName}`)}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete();
                }}
                className="flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--hc-text-3)] opacity-0 transition-opacity hover:bg-[var(--hc-fail-soft)] hover:text-[var(--hc-fail-text)] group-hover:opacity-100 cursor-pointer"
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            )}

            <button
              type="button"
              title={L(`配置 ${displayName}`, `Configure ${displayName}`)}
              onClick={(e) => {
                e.stopPropagation();
                onConfigure();
              }}
              className={cn(
                "flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--hc-text-3)] transition-opacity hover:bg-[var(--hc-surface)] hover:text-[var(--hc-text)] cursor-pointer",
                active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-100",
              )}
            >
              <SlidersHorizontal className="h-2.5 w-2.5" />
            </button>
          </div>
        </div>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="right"
          sideOffset={10}
          className="z-50 max-w-[260px] rounded-[11px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] p-3 text-xs text-[var(--hc-text-2)] shadow-[var(--hc-popover-shadow)]"
        >
          <div className="flex items-center justify-between gap-2 font-semibold text-[var(--hc-text)]">
            <span>{displayName}</span>
            <span className="font-mono-code text-[10px] font-normal text-[var(--hc-text-3)]">
              {r.id}
            </span>
          </div>
          {r.areas.length > 0 && (
            <div className="mt-1 font-mono-code text-[10px] font-medium text-[var(--hc-accent-text)]">
              {r.areas.join(" · ")}
            </div>
          )}
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--hc-text-2)]">
            {r.description}
          </p>
          <div className="mt-2.5 flex items-center justify-between border-t border-[var(--hc-border)] pt-2 font-mono-code text-[10px] text-[var(--hc-text-3)]">
            <span className="truncate">{item.modelLabel}</span>
            <span className="shrink-0">cap ${r.budgetUsd.toFixed(2)}</span>
          </div>
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** Collapsible Department Tree Node with Jewel Icon Tile & L-Shaped Children Spine */
function DepartmentTreeGroup({
  label,
  tileBg,
  icon,
  count,
  workingCount,
  hasSelected,
  forceOpen,
  action,
  defaultOpen = true,
  children,
}: {
  label: string;
  tileBg: string;
  icon: ReactNode;
  count: number;
  workingCount: number;
  hasSelected?: boolean;
  forceOpen?: boolean;
  action?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const isOpen = forceOpen || open || Boolean(hasSelected) || workingCount > 0;

  return (
    <div className="space-y-0.5">
      <div className="group flex h-[32px] items-center justify-between gap-1.5 rounded-[8px] px-2 transition-colors hover:bg-[var(--hc-hover)]">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
        >
          <IconTile bg={tileBg}>{icon}</IconTile>
          <span className="truncate text-[12.5px] font-medium text-[var(--hc-text)]">
            {label}
          </span>
          {workingCount > 0 && (
            <span
              className="h-[6px] w-[6px] shrink-0 rounded-full bg-[var(--hc-accent)] shadow-[0_0_0_3px_var(--hc-accent-soft)] animate-pulse"
              title={`${workingCount} active`}
            />
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {action}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex items-center gap-0.5 font-mono-code text-[11px] tabular-nums text-[var(--hc-text-3)] hover:text-[var(--hc-text)] cursor-pointer"
          >
            <span>{count}</span>
            {isOpen ? (
              <ChevronDown className="h-3 w-3 opacity-70" />
            ) : (
              <ChevronRight className="h-3 w-3 opacity-70" />
            )}
          </button>
        </div>
      </div>

      {/* Delicate Vertical Tree Rail Connecting Sub-Agents */}
      {isOpen && (
        <div className="relative ml-[18px] space-y-0.5 border-l border-[var(--hc-tree-line)] pl-3 py-0.5">
          {children}
        </div>
      )}
    </div>
  );
}

/** Calm Title-Case Collapsible Section Label (Zero Shouting ALL-CAPS) */
function SidebarSectionHeader({
  title,
  open,
  onToggle,
  right,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  right?: ReactNode;
}) {
  return (
    <div className="mb-1.5 flex items-center justify-between px-2">
      <button
        type="button"
        onClick={onToggle}
        className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--hc-text-3)] transition-colors hover:text-[var(--hc-text)] cursor-pointer"
      >
        <span>{title}</span>
        {open ? (
          <ChevronDown className="h-3 w-3 opacity-75" />
        ) : (
          <ChevronRight className="h-3 w-3 opacity-75" />
        )}
      </button>
      {right}
    </div>
  );
}

export function BotRosterSidebar({
  roster,
  project,
  workflow,
  pipelineJobs,
  activeBotId,
  activeStageTab,
  onSelectBot,
  onSelectStageTab,
  onConfigureBot,
  onDeleteBot,
  onOpenAddBuilder,
  onSwitchPreset,
  onCollapseSidebar,
}: BotRosterSidebarProps) {
  const { L } = useI18n();
  const [filterText, setFilterText] = useState("");
  const [onlyActive, setOnlyActive] = useState(false);
  const [crewSectionOpen, setCrewSectionOpen] = useState(true);
  const [viewsSectionOpen, setViewsSectionOpen] = useState(true);

  const q = filterText.trim().toLowerCase();
  const bots = (roster?.bots || []).filter((b) => {
    if (onlyActive && b.status === "idle" && b.role.id !== activeBotId) {
      return false;
    }
    if (!q) return true;
    return `${b.role.id} ${b.role.name} ${b.role.title} ${b.role.areas.join(" ")}`
      .toLowerCase()
      .includes(q);
  });

  const gateByBot = new Map<string, "PASS" | "WARN" | "FAIL" | "MISSING" | "NA">();
  for (const n of workflow?.nodes || []) {
    gateByBot.set(n.id, n.gateStatus);
  }

  const activePreset: CrewPresetId =
    roster?.preset || (bots.length >= 12 ? "cinema-22" : "compact-7");
  const isFullCinema =
    activePreset === "cinema-22" ||
    (roster?.bots || []).some((b) => b.role.id === "WRITER" || b.role.id === "SHELL");

  const byDept = (depts: BotDepartment[]) =>
    bots.filter(
      (b) => !b.role.isCustom && b.role.department && depts.includes(b.role.department),
    );

  const devDirBots = byDept(["development", "direction"]);
  const postQaBots = byDept(["post_qa"]);
  const houseBots = byDept(["house"]);
  const gardenBots = byDept(["garden"]);
  const charBots = byDept(["character"]);
  const customBots = bots.filter((b) => b.role.isCustom);

  const primaryBots = bots.filter((b) => b.role.isPrimary);
  const specialistBots = bots.filter((b) => !b.role.isPrimary && b.role.modelTier === "high");
  const builderBots = bots.filter((b) => !b.role.isPrimary && b.role.modelTier === "fast");
  const totalBots = roster?.bots.length ?? 0;

  const workingCount = (list: BotRosterItem[]) =>
    list.filter((b) => b.status === "working").length;

  const hasSearch = Boolean(q || onlyActive);
  const hasWorkingAgent = Boolean(workflow && workflow.summary.activeWorkingBots.length > 0);
  const hasRunningJob = pipelineJobs.some((j) => j.status === "running");
  const hasQaFail = Boolean(project?.checks.some((c) => c.status === "FAIL"));
  const hasFinalCut = Boolean(project?.phase.finalVideoReady);

  const studioViews = [
    {
      id: "stills",
      label: L("静帧对比", "Compare"),
      tileBg: "#18181b",
      icon: <Images className="h-3 w-3" />,
      count: project?.comparePairs.length || undefined,
      dot: null as "fail" | "ok" | null,
    },
    {
      id: "qa",
      label: L("质检门禁", "QA Gates"),
      tileBg: "#2563eb",
      icon: <ClipboardCheck className="h-3 w-3" />,
      count: project?.checks.length || undefined,
      dot: hasQaFail ? ("fail" as const) : null,
    },
    {
      id: "audio",
      label: L("音频工坊", "Audio Lab"),
      tileBg: "#f97316",
      icon: <AudioLines className="h-3 w-3" />,
      count: undefined,
      dot: project?.audio.wavRel ? ("ok" as const) : null,
    },
    {
      id: "video",
      label: L("成片放映", "Final Cut"),
      tileBg: "#16a34a",
      icon: <Film className="h-3 w-3" />,
      count: project?.render.videos.length || undefined,
      dot: hasFinalCut ? ("ok" as const) : null,
    },
  ];

  return (
    <aside className="flex h-full min-h-0 flex-col bg-[var(--hc-sidebar)] select-none">
      {/* Aligned 52px Brand Header + Bordered Collapse Button (Video-Exact Proportions) */}
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-[var(--hc-border)] px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <StudioBrandMark />
          <span className="truncate text-[14.5px] font-semibold tracking-[-0.025em] text-[var(--hc-text)]">
            headless-cinema
          </span>
        </div>
        <button
          type="button"
          onClick={onCollapseSidebar}
          title={L("收起侧栏 (Ctrl+B)", "Collapse Sidebar (Ctrl+B)")}
          aria-label={L("收起侧栏", "Collapse Sidebar")}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] shadow-[0_1px_2px_rgba(17,17,19,0.03)] transition-colors hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] cursor-pointer"
        >
          <ChevronsLeft className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Scrollable Navigation Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 space-y-5">
        {/* Primary Top-Level Navigation (Dashboard & Pipeline) */}
        <nav className="space-y-0.5" aria-label={L("主导航", "Primary Navigation")}>
          <button
            type="button"
            onClick={() => onSelectStageTab("flow")}
            className={cn(
              "flex h-[34px] w-full items-center justify-between gap-2 rounded-[9px] px-2.5 text-[13px] transition-all cursor-pointer",
              activeStageTab === "flow"
                ? "bg-[var(--hc-active)] font-medium text-[var(--hc-text)]"
                : "text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
            )}
          >
            <span className="flex items-center gap-2.5">
              <LayoutDashboard
                className={cn(
                  "h-4 w-4 shrink-0",
                  activeStageTab === "flow" ? "text-[var(--hc-text)]" : "text-[var(--hc-text-3)]",
                )}
              />
              <span>{L("工作流总览", "Overview")}</span>
            </span>
            {hasWorkingAgent && (
              <span className="inline-flex items-center gap-1 font-mono-code text-[10px] font-semibold text-[var(--hc-accent-text)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--hc-accent)] animate-pulse" />
                {workflow!.summary.activeWorkingBots.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectStageTab("render")}
            className={cn(
              "flex h-[34px] w-full items-center justify-between gap-2 rounded-[9px] px-2.5 text-[13px] transition-all cursor-pointer",
              activeStageTab === "render"
                ? "bg-[var(--hc-active)] font-medium text-[var(--hc-text)]"
                : "text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
            )}
          >
            <span className="flex items-center gap-2.5">
              <Activity
                className={cn(
                  "h-4 w-4 shrink-0",
                  activeStageTab === "render" ? "text-[var(--hc-text)]" : "text-[var(--hc-text-3)]",
                )}
              />
              <span>{L("管线调度", "Pipeline")}</span>
            </span>
            {hasRunningJob && (
              <span className="h-2 w-2 rounded-full bg-[var(--hc-accent)] animate-pulse" />
            )}
          </button>
        </nav>

        {/* Section 1: Crew Agent Tree (with L-Connectors & Solid Icon Tiles) */}
        <div>
          <SidebarSectionHeader
            title={L("剧组智能体", "Crew Agents")}
            open={crewSectionOpen}
            onToggle={() => setCrewSectionOpen((v) => !v)}
            right={
              <button
                type="button"
                onClick={onOpenAddBuilder}
                title={L("新增自定义建景 Bot", "Add Custom Builder Bot")}
                className="inline-flex items-center gap-0.5 rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--hc-text-3)] transition-colors hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>{L("扩编", "Add")}</span>
              </button>
            }
          />

          {crewSectionOpen && (
            <div className="space-y-2">
              {/* Calm Search + Active Filter */}
              <div className="flex items-center gap-1.5 px-0.5">
                <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[8px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-2.5 py-1.5 shadow-[0_1px_2px_rgba(17,17,19,0.02)] focus-within:border-[var(--hc-border-strong)]">
                  <Search className="h-3 w-3 shrink-0 text-[var(--hc-text-3)]" />
                  <input
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    placeholder={L("筛选角色...", "Filter agents...")}
                    className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setOnlyActive((v) => !v)}
                  title={L("仅显示运行中或当前选中的角色", "Show active or selected agents only")}
                  className={cn(
                    "h-[30px] shrink-0 rounded-[8px] border px-2 text-[11px] font-medium transition-colors cursor-pointer",
                    onlyActive
                      ? "border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] text-[var(--hc-accent-text)]"
                      : "border-[var(--hc-border)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] hover:text-[var(--hc-text)]",
                  )}
                >
                  {L("活跃", "Live")}
                </button>
              </div>

              {/* Department Trees */}
              <div className="space-y-1">
                {isFullCinema ? (
                  <>
                    {devDirBots.length > 0 && (
                      <DepartmentTreeGroup
                        key="dept-dev"
                        label={L("剧本与总控", "Script & Direction")}
                        tileBg="#18181b"
                        icon={<Clapperboard className="h-3 w-3" />}
                        count={devDirBots.length}
                        workingCount={workingCount(devDirBots)}
                        hasSelected={devDirBots.some((b) => b.role.id === activeBotId)}
                        forceOpen={hasSearch}
                        defaultOpen
                      >
                        {devDirBots.map((b) => (
                          <RosterBotTreeRow
                            key={b.role.id}
                            item={b}
                            active={activeBotId === b.role.id}
                            gateStatus={gateByBot.get(b.role.id)}
                            onSelect={() => onSelectBot(b.role.id)}
                            onConfigure={() => onConfigureBot(b.role.id)}
                          />
                        ))}
                      </DepartmentTreeGroup>
                    )}

                    {postQaBots.length > 0 && (
                      <DepartmentTreeGroup
                        key="dept-post"
                        label={L("声光与审片", "Post & Critic QA")}
                        tileBg="#f97316"
                        icon={<Sparkles className="h-3 w-3" />}
                        count={postQaBots.length}
                        workingCount={workingCount(postQaBots)}
                        hasSelected={postQaBots.some((b) => b.role.id === activeBotId)}
                        forceOpen={hasSearch}
                        defaultOpen
                      >
                        {postQaBots.map((b) => (
                          <RosterBotTreeRow
                            key={b.role.id}
                            item={b}
                            active={activeBotId === b.role.id}
                            gateStatus={gateByBot.get(b.role.id)}
                            onSelect={() => onSelectBot(b.role.id)}
                            onConfigure={() => onConfigureBot(b.role.id)}
                          />
                        ))}
                      </DepartmentTreeGroup>
                    )}

                    {houseBots.length > 0 && (
                      <DepartmentTreeGroup
                        key="dept-house"
                        label={L("房屋与室内", "House & Interior")}
                        tileBg="#2563eb"
                        icon={<Home className="h-3 w-3" />}
                        count={houseBots.length}
                        workingCount={workingCount(houseBots)}
                        hasSelected={houseBots.some((b) => b.role.id === activeBotId)}
                        forceOpen={hasSearch}
                        defaultOpen={false}
                      >
                        {houseBots.map((b) => (
                          <RosterBotTreeRow
                            key={b.role.id}
                            item={b}
                            active={activeBotId === b.role.id}
                            gateStatus={gateByBot.get(b.role.id)}
                            onSelect={() => onSelectBot(b.role.id)}
                            onConfigure={() => onConfigureBot(b.role.id)}
                          />
                        ))}
                      </DepartmentTreeGroup>
                    )}

                    {gardenBots.length > 0 && (
                      <DepartmentTreeGroup
                        key="dept-garden"
                        label={L("花园与远景", "Garden & Vista")}
                        tileBg="#16a34a"
                        icon={<Trees className="h-3 w-3" />}
                        count={gardenBots.length}
                        workingCount={workingCount(gardenBots)}
                        hasSelected={gardenBots.some((b) => b.role.id === activeBotId)}
                        forceOpen={hasSearch}
                        defaultOpen={false}
                      >
                        {gardenBots.map((b) => (
                          <RosterBotTreeRow
                            key={b.role.id}
                            item={b}
                            active={activeBotId === b.role.id}
                            gateStatus={gateByBot.get(b.role.id)}
                            onSelect={() => onSelectBot(b.role.id)}
                            onConfigure={() => onConfigureBot(b.role.id)}
                          />
                        ))}
                      </DepartmentTreeGroup>
                    )}

                    {charBots.length > 0 && (
                      <DepartmentTreeGroup
                        key="dept-char"
                        label={L("人物与视效", "Character & Optics")}
                        tileBg="#7c3aed"
                        icon={<Eye className="h-3 w-3" />}
                        count={charBots.length}
                        workingCount={workingCount(charBots)}
                        hasSelected={charBots.some((b) => b.role.id === activeBotId)}
                        forceOpen={hasSearch}
                        defaultOpen={false}
                      >
                        {charBots.map((b) => (
                          <RosterBotTreeRow
                            key={b.role.id}
                            item={b}
                            active={activeBotId === b.role.id}
                            gateStatus={gateByBot.get(b.role.id)}
                            onSelect={() => onSelectBot(b.role.id)}
                            onConfigure={() => onConfigureBot(b.role.id)}
                          />
                        ))}
                      </DepartmentTreeGroup>
                    )}

                    {customBots.length > 0 && (
                      <DepartmentTreeGroup
                        key="dept-custom"
                        label={L("自定义扩编", "Custom Builders")}
                        tileBg="#475569"
                        icon={<Boxes className="h-3 w-3" />}
                        count={customBots.length}
                        workingCount={workingCount(customBots)}
                        hasSelected={customBots.some((b) => b.role.id === activeBotId)}
                        forceOpen={hasSearch}
                        defaultOpen
                      >
                        {customBots.map((b) => (
                          <RosterBotTreeRow
                            key={b.role.id}
                            item={b}
                            active={activeBotId === b.role.id}
                            gateStatus={gateByBot.get(b.role.id)}
                            onSelect={() => onSelectBot(b.role.id)}
                            onConfigure={() => onConfigureBot(b.role.id)}
                            onDelete={() => onDeleteBot(b.role.id)}
                          />
                        ))}
                      </DepartmentTreeGroup>
                    )}
                  </>
                ) : (
                  <>
                    <DepartmentTreeGroup
                      key="compact-primary"
                      label={L("总控导演", "Orchestrator")}
                      tileBg="#18181b"
                      icon={<Clapperboard className="h-3 w-3" />}
                      count={primaryBots.length}
                      workingCount={workingCount(primaryBots)}
                      forceOpen
                    >
                      {primaryBots.map((b) => (
                        <RosterBotTreeRow
                          key={b.role.id}
                          item={b}
                          active={activeBotId === b.role.id}
                          gateStatus={gateByBot.get(b.role.id)}
                          onSelect={() => onSelectBot(b.role.id)}
                          onConfigure={() => onConfigureBot(b.role.id)}
                        />
                      ))}
                    </DepartmentTreeGroup>

                    <DepartmentTreeGroup
                      key="compact-spec"
                      label={L("专家剧组", "Specialists")}
                      tileBg="#f97316"
                      icon={<Sparkles className="h-3 w-3" />}
                      count={specialistBots.length}
                      workingCount={workingCount(specialistBots)}
                      forceOpen
                    >
                      {specialistBots.map((b) => (
                        <RosterBotTreeRow
                          key={b.role.id}
                          item={b}
                          active={activeBotId === b.role.id}
                          gateStatus={gateByBot.get(b.role.id)}
                          onSelect={() => onSelectBot(b.role.id)}
                          onConfigure={() => onConfigureBot(b.role.id)}
                        />
                      ))}
                    </DepartmentTreeGroup>

                    <DepartmentTreeGroup
                      key="compact-build"
                      label={L("并行建景", "Builders")}
                      tileBg="#2563eb"
                      icon={<Boxes className="h-3 w-3" />}
                      count={builderBots.length}
                      workingCount={workingCount(builderBots)}
                      forceOpen
                    >
                      {builderBots.map((b) => (
                        <RosterBotTreeRow
                          key={b.role.id}
                          item={b}
                          active={activeBotId === b.role.id}
                          gateStatus={gateByBot.get(b.role.id)}
                          onSelect={() => onSelectBot(b.role.id)}
                          onConfigure={() => onConfigureBot(b.role.id)}
                          onDelete={b.role.isCustom ? () => onDeleteBot(b.role.id) : undefined}
                        />
                      ))}
                    </DepartmentTreeGroup>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Section 2: Studio Views with Signature Jewel-Colored Icon Tiles (Video Accounts Pattern) */}
        <div>
          <SidebarSectionHeader
            title={L("影棚视图", "Studio Views")}
            open={viewsSectionOpen}
            onToggle={() => setViewsSectionOpen((v) => !v)}
          />
          {viewsSectionOpen && (
            <div className="space-y-0.5">
              {studioViews.map((v) => {
                const active = activeStageTab === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => onSelectStageTab(v.id)}
                    className={cn(
                      "flex h-[34px] w-full items-center justify-between gap-2 rounded-[9px] px-2 text-[12.5px] transition-colors cursor-pointer",
                      active
                        ? "bg-[var(--hc-active)] font-medium text-[var(--hc-text)]"
                        : "text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <IconTile bg={v.tileBg}>{v.icon}</IconTile>
                      <span className="truncate">{v.label}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {v.dot === "fail" && (
                        <span className="h-[6px] w-[6px] rounded-full bg-[var(--hc-fail)]" />
                      )}
                      {v.dot === "ok" && (
                        <span className="h-[6px] w-[6px] rounded-full bg-[var(--hc-ok)]" />
                      )}
                      {v.count !== undefined && (
                        <span className="font-mono-code text-[11px] tabular-nums text-[var(--hc-text-3)]">
                          {v.count}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Calm Minimal Rail Footer */}
      <div className="flex items-center justify-between border-t border-[var(--hc-border)] px-3.5 py-2.5 font-mono-code text-[10.5px] text-[var(--hc-text-3)]">
        <span className="tabular-nums">{totalBots} agents</span>
        <button
          type="button"
          onClick={() => onSwitchPreset(activePreset === "cinema-22" ? "compact-7" : "cinema-22")}
          title={L("切换剧组编制：22人全组 / 7人精简", "Switch Crew Preset: 22-Agent Cinema / 7-Agent Compact")}
          className="rounded-[6px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--hc-text-2)] shadow-[0_1px_2px_rgba(17,17,19,0.03)] transition-colors hover:text-[var(--hc-text)] cursor-pointer"
        >
          {activePreset === "cinema-22" ? L("22人 ⇄ 7人", "22 ⇄ 7") : L("7人 ⇄ 22人", "7 ⇄ 22")}
        </button>
      </div>
    </aside>
  );
}
