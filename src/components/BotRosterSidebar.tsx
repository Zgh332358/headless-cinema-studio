import * as Tooltip from "@radix-ui/react-tooltip";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { useI18n } from "../lib/i18n";
import { cn, STATUS_DOT_CLASS } from "../lib/utils";
import type { BotDepartment, BotRosterItem, CrewPresetId, RosterSummary } from "../types";

interface BotRosterSidebarProps {
  roster: RosterSummary | null;
  activeBotId: string;
  onSelectBot: (botId: string) => void;
  onConfigureBot: (botId: string) => void;
  onDeleteBot: (botId: string) => Promise<void>;
  onOpenAddBuilder: () => void;
  onSwitchPreset: (preset: CrewPresetId) => Promise<void>;
}

/**
 * Linear / Cursor / OpenCode Single-Line Agent Row:
 * Ultra-calm scannable row — status LED + name + subtle signal only when active/blocked.
 * Full role details (areas, model, budget, description) live cleanly in the hover tooltip.
 */
function RosterBotRow({
  item,
  active,
  onSelect,
  onConfigure,
  onDelete,
}: {
  item: BotRosterItem;
  active: boolean;
  onSelect: () => void;
  onConfigure: () => void;
  onDelete?: () => void;
}) {
  const { L, botDisplayName, statusLabel } = useI18n();
  const r = item.role;
  const displayName = botDisplayName(r.id, r.name);

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <div
          role="button"
          tabIndex={0}
          onClick={onSelect}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onSelect()}
          className={cn(
            "group relative flex h-[30px] w-full items-center justify-between gap-1.5 rounded-[5px] pl-2.5 pr-1.5 text-left transition-colors duration-100 cursor-pointer",
            active
              ? "bg-[#1e1c1b] text-[#f2f0ec]"
              : "text-[#a9a59e] hover:bg-[#171615] hover:text-[#dcd9d3]",
          )}
        >
          <span
            className={cn(
              "absolute bottom-1.5 left-0 top-1.5 w-[2px] rounded-r-[1px] transition-colors",
              active ? "bg-[#d89b60]" : "bg-transparent",
            )}
          />

          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn("h-1.5 w-1.5 shrink-0 rounded-full", STATUS_DOT_CLASS[item.status])}
              title={statusLabel(item.status)}
            />
            <span className={cn("truncate text-[12px]", active ? "font-medium" : "font-normal")}>
              {displayName}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {!item.botConfig?.hasKey && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-[#dfb16f]"
                title={L("尚未配置 API 密钥", "API Key not configured")}
              />
            )}

            {item.status === "blocked" ? (
              <span
                className="inline-flex items-center gap-0.5 rounded-[3px] bg-[#d66560]/15 px-1 py-[1px] font-mono-code text-[9.5px] leading-none text-[#e07d78]"
                title={L(
                  item.lastError || "当前角色已触发预算或围栏熔断",
                  item.lastError || "Bot currently blocked by budget or guardrail breaker",
                )}
              >
                <ShieldAlert className="h-2.5 w-2.5" />
                {L("熔断", "BLK")}
              </span>
            ) : item.status === "working" && (item.currentRunGuardrailBlocks ?? 0) > 0 ? (
              <span
                className="inline-flex items-center gap-0.5 rounded-[3px] bg-[#d89b60]/15 px-1 py-[1px] font-mono-code text-[9.5px] leading-none text-[#e4b584]"
                title={L(
                  `本轮执行安全围栏已自动防护 ${item.currentRunGuardrailBlocks} 次（正常运行中，非报错卡死）`,
                  `Guardrail protected ${item.currentRunGuardrailBlocks}x in active run (healthy, not stuck)`,
                )}
              >
                <ShieldCheck className="h-2.5 w-2.5" />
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
                className="flex h-5 w-5 items-center justify-center rounded-[3px] text-[#6d6a65] opacity-0 transition-opacity hover:bg-[#d66560]/18 hover:text-[#e07d78] group-hover:opacity-100 cursor-pointer"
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
                "flex h-5 w-5 items-center justify-center rounded-[3px] text-[#78746e] transition-opacity hover:bg-[#2a2826] hover:text-[#eceae6] cursor-pointer",
                active ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-100",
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
          sideOffset={8}
          className="z-50 max-w-[250px] rounded-[6px] border border-[#2d2a28] bg-[#161514] p-2.5 text-xs text-[#d6d3cd] shadow-[0_12px_32px_rgba(0,0,0,0.65)]"
        >
          <div className="flex items-center justify-between gap-2 font-medium text-[#eceae6]">
            <span>{displayName}</span>
            <span className="font-mono-code text-[10px] text-[#8a867f]">{r.id}</span>
          </div>
          {r.areas.length > 0 && (
            <div className="mt-0.5 font-mono-code text-[10px] text-[#d89b60]">
              {r.areas.join(" · ")}
            </div>
          )}
          <p className="mt-1 text-[11px] leading-relaxed text-[#9c9891]">{r.description}</p>
          {item.guardrailBlocks > 0 && (
            <div className="mt-1.5 flex items-center gap-1.5 rounded-[4px] border border-[#242221] bg-[#111010] px-2 py-1 font-mono-code text-[10px] text-[#8a867f]">
              <ShieldCheck className="h-3 w-3 shrink-0 text-[#78746e]" />
              <span>
                {L(
                  `历史围栏防护 ${item.guardrailBlocks} 次（正常拦截记录，非当前报错）`,
                  `Historical guardrail protections: ${item.guardrailBlocks} (audit log, not active error)`,
                )}
              </span>
            </div>
          )}
          <div className="mt-2 flex items-center justify-between border-t border-[#232120] pt-1.5 font-mono-code text-[10px] text-[#78746e]">
            <span>{item.modelLabel}</span>
            <span>cap ${r.budgetUsd.toFixed(2)}</span>
          </div>
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function RosterGroup({
  label,
  count,
  activeCount,
  hasSelected,
  forceOpen,
  action,
  defaultOpen = true,
  children,
}: {
  label: string;
  count: number;
  activeCount?: number;
  hasSelected?: boolean;
  forceOpen?: boolean;
  action?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const isOpen = forceOpen || open || Boolean(hasSelected);

  return (
    <div className="mb-2.5 last:mb-0">
      <div className="mb-0.5 flex items-center justify-between px-1.5 py-0.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex min-w-0 items-center gap-1.5 text-[10.5px] font-medium text-[#7c7872] transition-colors hover:text-[#d6d3cd] cursor-pointer"
        >
          {isOpen ? (
            <ChevronDown className="h-3 w-3 shrink-0" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" />
          )}
          <span className="truncate">{label}</span>
          <span className="font-mono-code text-[9.5px] text-[#5a5753]">{count}</span>
          {Boolean(activeCount && activeCount > 0) && (
            <span className="h-1.5 w-1.5 rounded-full bg-[#d89b60] animate-pulse" />
          )}
        </button>
        {action}
      </div>
      {isOpen && <div className="space-y-[1px]">{children}</div>}
    </div>
  );
}

export function BotRosterSidebar({
  roster,
  activeBotId,
  onSelectBot,
  onConfigureBot,
  onDeleteBot,
  onOpenAddBuilder,
  onSwitchPreset,
}: BotRosterSidebarProps) {
  const { L } = useI18n();
  const [filterText, setFilterText] = useState("");
  const [onlyActive, setOnlyActive] = useState(false);

  const q = filterText.trim().toLowerCase();
  const bots = (roster?.bots || []).filter((b) => {
    if (onlyActive && b.status === "idle" && b.role.id !== activeBotId && !b.role.isPrimary) {
      return false;
    }
    if (!q) return true;
    return `${b.role.id} ${b.role.name} ${b.role.title} ${b.role.areas.join(" ")}`
      .toLowerCase()
      .includes(q);
  });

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
    list.filter((b) => b.status === "working" || b.status === "blocked" || b.status === "error").length;

  const hasSearch = Boolean(q || onlyActive);

  return (
    <aside className="flex h-full min-h-0 flex-col bg-[#111010]">
      {/* Calm 1-row search + active filter (workspace path switcher moved cleanly to TopBar) */}
      <div className="flex items-center gap-1.5 border-b border-[#22201f] px-2.5 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[5px] border border-[#242221] bg-[#0d0c0c] px-2 py-1 focus-within:border-[#3d3936]">
          <Search className="h-3 w-3 shrink-0 text-[#5a5753]" />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={L("筛选角色...", "Filter agents...")}
            className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[#dcd9d3] placeholder:text-[#55524e] focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => setOnlyActive((v) => !v)}
          title={L("仅显示活跃或当前选中的角色", "Show active or selected agents only")}
          className={cn(
            "h-[26px] shrink-0 rounded-[5px] border px-2 text-[10.5px] transition-colors cursor-pointer",
            onlyActive
              ? "border-[#d89b60]/50 bg-[#d89b60]/12 text-[#e4b584]"
              : "border-[#242221] bg-[#151413] text-[#7c7872] hover:text-[#dcd9d3]",
          )}
        >
          {L("活跃", "Active")}
        </button>
      </div>

      {/* Scannable Department Groups (large builder groups default collapsed until clicked/active/searched) */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {isFullCinema ? (
          <>
            {devDirBots.length > 0 && (
              <RosterGroup
                label={L("剧本与总控", "Script & Direction")}
                count={devDirBots.length}
                activeCount={workingCount(devDirBots)}
                hasSelected={devDirBots.some((b) => b.role.id === activeBotId)}
                forceOpen={hasSearch}
                defaultOpen
              >
                {devDirBots.map((b) => (
                  <RosterBotRow
                    key={b.role.id}
                    item={b}
                    active={activeBotId === b.role.id}
                    onSelect={() => onSelectBot(b.role.id)}
                    onConfigure={() => onConfigureBot(b.role.id)}
                  />
                ))}
              </RosterGroup>
            )}

            {postQaBots.length > 0 && (
              <RosterGroup
                label={L("声光与审片", "Post & Critic QA")}
                count={postQaBots.length}
                activeCount={workingCount(postQaBots)}
                hasSelected={postQaBots.some((b) => b.role.id === activeBotId)}
                forceOpen={hasSearch}
                defaultOpen
              >
                {postQaBots.map((b) => (
                  <RosterBotRow
                    key={b.role.id}
                    item={b}
                    active={activeBotId === b.role.id}
                    onSelect={() => onSelectBot(b.role.id)}
                    onConfigure={() => onConfigureBot(b.role.id)}
                  />
                ))}
              </RosterGroup>
            )}

            {houseBots.length > 0 && (
              <RosterGroup
                label={L("房屋与室内", "House & Interior")}
                count={houseBots.length}
                activeCount={workingCount(houseBots)}
                hasSelected={houseBots.some((b) => b.role.id === activeBotId)}
                forceOpen={hasSearch}
                defaultOpen={false}
                action={
                  <button
                    type="button"
                    onClick={onOpenAddBuilder}
                    className="inline-flex items-center gap-0.5 rounded-[3px] px-1 py-0.5 text-[10px] text-[#7c7872] transition-colors hover:bg-[#1e1c1b] hover:text-[#e4b584] cursor-pointer"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    {L("新增", "Add")}
                  </button>
                }
              >
                {houseBots.map((b) => (
                  <RosterBotRow
                    key={b.role.id}
                    item={b}
                    active={activeBotId === b.role.id}
                    onSelect={() => onSelectBot(b.role.id)}
                    onConfigure={() => onConfigureBot(b.role.id)}
                  />
                ))}
              </RosterGroup>
            )}

            {gardenBots.length > 0 && (
              <RosterGroup
                label={L("花园与远景", "Garden & Vista")}
                count={gardenBots.length}
                activeCount={workingCount(gardenBots)}
                hasSelected={gardenBots.some((b) => b.role.id === activeBotId)}
                forceOpen={hasSearch}
                defaultOpen={false}
              >
                {gardenBots.map((b) => (
                  <RosterBotRow
                    key={b.role.id}
                    item={b}
                    active={activeBotId === b.role.id}
                    onSelect={() => onSelectBot(b.role.id)}
                    onConfigure={() => onConfigureBot(b.role.id)}
                  />
                ))}
              </RosterGroup>
            )}

            {charBots.length > 0 && (
              <RosterGroup
                label={L("人物与视效", "Character & Optics")}
                count={charBots.length}
                activeCount={workingCount(charBots)}
                hasSelected={charBots.some((b) => b.role.id === activeBotId)}
                forceOpen={hasSearch}
                defaultOpen={false}
              >
                {charBots.map((b) => (
                  <RosterBotRow
                    key={b.role.id}
                    item={b}
                    active={activeBotId === b.role.id}
                    onSelect={() => onSelectBot(b.role.id)}
                    onConfigure={() => onConfigureBot(b.role.id)}
                  />
                ))}
              </RosterGroup>
            )}

            {customBots.length > 0 && (
              <RosterGroup
                label={L("自定义扩编", "Custom Builders")}
                count={customBots.length}
                activeCount={workingCount(customBots)}
                hasSelected={customBots.some((b) => b.role.id === activeBotId)}
                forceOpen={hasSearch}
                defaultOpen
              >
                {customBots.map((b) => (
                  <RosterBotRow
                    key={b.role.id}
                    item={b}
                    active={activeBotId === b.role.id}
                    onSelect={() => onSelectBot(b.role.id)}
                    onConfigure={() => onConfigureBot(b.role.id)}
                    onDelete={() => onDeleteBot(b.role.id)}
                  />
                ))}
              </RosterGroup>
            )}
          </>
        ) : (
          <>
            <RosterGroup label={L("总控", "Orchestrator")} count={primaryBots.length} forceOpen>
              {primaryBots.map((b) => (
                <RosterBotRow
                  key={b.role.id}
                  item={b}
                  active={activeBotId === b.role.id}
                  onSelect={() => onSelectBot(b.role.id)}
                  onConfigure={() => onConfigureBot(b.role.id)}
                />
              ))}
            </RosterGroup>

            <RosterGroup label={L("专家剧组", "Specialists")} count={specialistBots.length} forceOpen>
              {specialistBots.map((b) => (
                <RosterBotRow
                  key={b.role.id}
                  item={b}
                  active={activeBotId === b.role.id}
                  onSelect={() => onSelectBot(b.role.id)}
                  onConfigure={() => onConfigureBot(b.role.id)}
                />
              ))}
            </RosterGroup>

            <RosterGroup
              label={L("并行建景", "Parallel Builders")}
              count={builderBots.length}
              forceOpen
              action={
                <button
                  type="button"
                  onClick={onOpenAddBuilder}
                  className="inline-flex items-center gap-0.5 rounded-[3px] px-1 py-0.5 text-[10px] text-[#7c7872] transition-colors hover:bg-[#1e1c1b] hover:text-[#e4b584] cursor-pointer"
                >
                  <Plus className="h-2.5 w-2.5" />
                  {L("新增", "Add")}
                </button>
              }
            >
              {builderBots.map((b) => (
                <RosterBotRow
                  key={b.role.id}
                  item={b}
                  active={activeBotId === b.role.id}
                  onSelect={() => onSelectBot(b.role.id)}
                  onConfigure={() => onConfigureBot(b.role.id)}
                  onDelete={b.role.isCustom ? () => onDeleteBot(b.role.id) : undefined}
                />
              ))}
            </RosterGroup>
          </>
        )}
      </div>

      {/* Quiet minimal rail footer */}
      <div className="flex items-center justify-between border-t border-[#22201f] px-2.5 py-1.5 font-mono-code text-[10px] text-[#75716b]">
        <span>{totalBots} agents</span>
        <button
          type="button"
          onClick={() => onSwitchPreset(activePreset === "cinema-22" ? "compact-7" : "cinema-22")}
          title={L("切换剧组编制：22人全组 / 7人精简", "Switch Crew Preset: 22-Agent Cinema / 7-Agent Compact")}
          className="rounded-[4px] border border-[#2a2725] bg-[#161514] px-1.5 py-[1px] text-[9.5px] text-[#b8b4ad] transition-colors hover:border-[#d89b60]/50 hover:text-[#eceae6] cursor-pointer"
        >
          {activePreset === "cinema-22" ? L("22人 ⇄ 7人", "22 ⇄ 7") : L("7人 ⇄ 22人", "7 ⇄ 22")}
        </button>
      </div>
    </aside>
  );
}
