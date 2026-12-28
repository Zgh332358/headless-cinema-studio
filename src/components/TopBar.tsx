import {
  ChevronDown,
  ChevronRight,
  ChevronsRight,
  Clapperboard,
  FolderOpen,
  FolderPlus,
  Globe,
  History,
  Maximize2,
  Minimize2,
  Moon,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isTauriDesktop, pickLocalDirectory } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import { cn } from "../lib/utils";
import type { BotRosterItem, ProjectSnapshot, WorkflowGraphSnapshot } from "../types";
import { Button, Kbd } from "./ui/primitives";

interface TopBarProps {
  project: ProjectSnapshot | null;
  workflow: WorkflowGraphSnapshot | null;
  activeBot: BotRosterItem | null;
  recentProjects: string[];
  sidebarVisible: boolean;
  focusStage: boolean;
  activeStageTab: string;
  onToggleSidebar: () => void;
  onToggleFocusStage: () => void;
  onLoadProject: (path: string) => Promise<void>;
  onOpenNewProject: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
}

const STAGE_LABELS: Record<string, { zh: string; en: string }> = {
  flow: { zh: "工作流总览", en: "Overview" },
  stills: { zh: "静帧对比", en: "Compare" },
  qa: { zh: "质检门禁", en: "QA Gates" },
  audio: { zh: "音频工坊", en: "Audio Lab" },
  render: { zh: "管线调度", en: "Pipeline" },
  video: { zh: "成片放映", en: "Final Cut" },
};

/**
 * Video-Calibrated 52px Top Breadcrumb Header:
 * Pixel-aligned horizontally with the left sidebar brand header (52px),
 * featuring crisp icon breadcrumbs, workspace switcher popover, and calm utility controls.
 */
export function TopBar({
  project,
  workflow,
  activeBot,
  recentProjects,
  sidebarVisible,
  focusStage,
  activeStageTab,
  onToggleSidebar,
  onToggleFocusStage,
  onLoadProject,
  onOpenNewProject,
  onOpenCommandPalette,
  onOpenSettings,
}: TopBarProps) {
  const { lang, toggleLang, L, botDisplayName } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [pathInput, setPathInput] = useState(project?.projectRoot || "");
  const [loadingRoot, setLoadingRoot] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPathInput(project?.projectRoot || "");
  }, [project?.projectRoot]);

  useEffect(() => {
    if (!workspaceOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setWorkspaceOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setWorkspaceOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [workspaceOpen]);

  const handleLoad = async (overridePath?: string) => {
    const target = (overridePath ?? pathInput).trim();
    if (!target) return;
    setLoadingRoot(true);
    try {
      await onLoadProject(target);
      setWorkspaceOpen(false);
    } finally {
      setLoadingRoot(false);
    }
  };

  const handleBrowse = async () => {
    const picked = await pickLocalDirectory(
      L("选择已有无头影棚项目目录", "Select Existing Studio Project Directory"),
    );
    if (picked) {
      setPathInput(picked);
      await handleLoad(picked);
    }
  };

  const activeCount = workflow?.summary.activeWorkingBots.length || 0;
  const stageMeta = STAGE_LABELS[activeStageTab] || STAGE_LABELS.flow;

  return (
    <header className="z-30 flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[var(--hc-border)] bg-[var(--hc-bg)] px-4 select-none">
      {/* Left: Optional Sidebar Re-open Button + Crisp Icon Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2">
        {(!sidebarVisible || focusStage) && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title={L("展开侧栏 (Ctrl+B)", "Expand Sidebar (Ctrl+B)")}
            aria-label={L("展开侧栏", "Expand Sidebar")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] shadow-[0_1px_2px_rgba(17,17,19,0.03)] transition-colors hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] cursor-pointer"
          >
            <ChevronsRight className="h-3.5 w-3.5" />
          </button>
        )}

        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13px]">
          {/* Root Studio Crumb */}
          <span className="hidden items-center gap-1.5 text-[var(--hc-text-3)] sm:inline-flex">
            <Clapperboard className="h-3.5 w-3.5" />
            <span>{L("影棚", "Studio")}</span>
          </span>

          <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-[var(--hc-text-3)]/60 sm:block" />

          {/* Workspace Switcher Crumb */}
          <div ref={popoverRef} className="relative flex min-w-0 items-center">
            <button
              type="button"
              onClick={() => setWorkspaceOpen((v) => !v)}
              title={project?.projectRoot || L("切换或打开影棚工程目录", "Switch or Open Project Workspace")}
              className={cn(
                "inline-flex max-w-[220px] items-center gap-1.5 rounded-[7px] px-2 py-1 font-medium transition-colors cursor-pointer",
                workspaceOpen
                  ? "bg-[var(--hc-active)] text-[var(--hc-text)]"
                  : "text-[var(--hc-text)] hover:bg-[var(--hc-hover)]",
              )}
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--hc-text-3)]" />
              <span className="truncate">
                {project?.exists ? project.projectName : L("选择工程", "Select Project")}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--hc-text-3)]" />
            </button>

            {workspaceOpen && (
              <div className="absolute left-0 top-full z-50 mt-2 w-[380px] rounded-[13px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] p-3.5 shadow-[var(--hc-popover-shadow)]">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold text-[var(--hc-text)]">
                    {L("工程工作区", "Project Workspace")}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setWorkspaceOpen(false);
                      onOpenNewProject();
                    }}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--hc-accent-text)] hover:underline cursor-pointer"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    {L("新建工程", "New Project")}
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    value={pathInput}
                    onChange={(e) => setPathInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && void handleLoad()}
                    spellCheck={false}
                    placeholder={L("输入本地工程目录路径...", "Enter local project path...")}
                    className="h-8 min-w-0 flex-1 rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2.5 font-mono-code text-[11.5px] text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:border-[var(--hc-accent)] focus:outline-none"
                  />
                  {isTauriDesktop() && (
                    <Button
                      size="icon"
                      variant="secondary"
                      onClick={() => void handleBrowse()}
                      title={L("浏览文件夹", "Browse Folder")}
                      className="h-8 w-8 shrink-0"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void handleLoad()}
                    disabled={loadingRoot || !pathInput.trim()}
                    className="h-8 shrink-0"
                  >
                    {loadingRoot ? "..." : L("打开", "Open")}
                  </Button>
                </div>

                {recentProjects.length > 0 && (
                  <div className="mt-3 border-t border-[var(--hc-border)] pt-2.5">
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[var(--hc-text-3)]">
                      <History className="h-3 w-3" />
                      {L("最近打开", "Recent Projects")}
                    </div>
                    <div className="max-h-40 space-y-0.5 overflow-y-auto">
                      {recentProjects.slice(0, 6).map((dir) => (
                        <button
                          key={dir}
                          type="button"
                          onClick={() => void handleLoad(dir)}
                          className={cn(
                            "block w-full truncate rounded-[7px] px-2.5 py-1.5 text-left font-mono-code text-[11px] transition-colors cursor-pointer",
                            dir === project?.projectRoot
                              ? "bg-[var(--hc-active)] font-medium text-[var(--hc-text)]"
                              : "text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
                          )}
                          title={dir}
                        >
                          {dir}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-[var(--hc-text-3)]/60 md:block" />

          {/* Current Stage / Active Bot Context */}
          <span className="hidden items-center gap-1.5 text-[12.5px] text-[var(--hc-text-2)] md:inline-flex">
            <span>{L(stageMeta.zh, stageMeta.en)}</span>
            {activeBot && (
              <>
                <span className="text-[var(--hc-text-3)]/50">·</span>
                <span className="truncate max-w-[130px] text-[var(--hc-text-3)]">
                  {botDisplayName(activeBot.role.id, activeBot.role.name)}
                </span>
              </>
            )}
          </span>
        </nav>
      </div>

      {/* Right: Calm Live Pulse Indicator (ONLY when active!) + Utility Actions */}
      <div className="flex shrink-0 items-center gap-1.5">
        {activeCount > 0 && (
          <span className="hidden items-center gap-1.5 rounded-full border border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--hc-accent-text)] lg:inline-flex">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--hc-accent)] animate-pulse" />
            {L(`${activeCount} 个任务执行中`, `${activeCount} running`)}
          </span>
        )}

        <button
          type="button"
          onClick={onOpenCommandPalette}
          title={L("命令面板 (Ctrl+K)", "Command Palette (Ctrl+K)")}
          className="hidden h-7 items-center gap-2 rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] px-2.5 text-[11.5px] text-[var(--hc-text-2)] shadow-[0_1px_2px_rgba(17,17,19,0.03)] transition-colors hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] md:inline-flex cursor-pointer"
        >
          <Search className="h-3.5 w-3.5 text-[var(--hc-text-3)]" />
          <span className="hidden lg:inline">{L("快速跳转", "Search")}</span>
          <Kbd className="h-[16px] border-0 bg-[var(--hc-tray)] px-1 text-[9.5px]">^K</Kbd>
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === "light" ? L("切换暗色模式", "Switch to Dark Mode") : L("切换亮色模式", "Switch to Light Mode")}
          aria-label={L("切换主题", "Toggle Theme")}
          className="flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--hc-border)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] transition-colors hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] cursor-pointer"
        >
          {theme === "light" ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          onClick={toggleLang}
          title={L("切换为 English", "Switch to 中文")}
          aria-label={L("切换界面语言", "Switch UI Language")}
          className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-2 font-mono-code text-[10.5px] font-medium text-[var(--hc-text-2)] transition-colors hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] cursor-pointer"
        >
          <Globe className="h-3 w-3 text-[var(--hc-text-3)]" />
          <span>{lang === "zh" ? "EN" : "中文"}</span>
        </button>

        <button
          type="button"
          onClick={onToggleFocusStage}
          title={
            focusStage
              ? L("退出全宽聚焦 (Ctrl+\\)", "Exit Focus Stage (Ctrl+\\)")
              : L("全宽聚焦右侧状态画布 (Ctrl+\\)", "Focus Stage Canvas (Ctrl+\\)")
          }
          aria-label={L("切换聚焦画布", "Toggle Focus Stage")}
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-[7px] border transition-colors cursor-pointer",
            focusStage
              ? "border-transparent bg-[var(--hc-text)] text-[var(--hc-ink-inv)]"
              : "border-[var(--hc-border)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
          )}
        >
          {focusStage ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title={L("模型与 Subagent 设置", "Models & Subagent Settings")}
          aria-label={L("模型与 Subagent 设置", "Models & Subagent Settings")}
          className="flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--hc-border)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] transition-colors hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] cursor-pointer"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
