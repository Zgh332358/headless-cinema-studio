import {
  Activity,
  AudioLines,
  ChevronDown,
  ClipboardCheck,
  Film,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  History,
  Images,
  Maximize2,
  Minimize2,
  PanelLeft,
  Search,
  Settings,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isTauriDesktop, pickLocalDirectory } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import type { PipelineJobSnapshot, ProjectSnapshot, WorkflowGraphSnapshot } from "../types";
import { Button, Kbd } from "./ui/primitives";

interface TopBarProps {
  project: ProjectSnapshot | null;
  workflow: WorkflowGraphSnapshot | null;
  recentProjects: string[];
  sidebarVisible: boolean;
  focusStage: boolean;
  activeStageTab: string;
  pipelineJobs: PipelineJobSnapshot[];
  onToggleSidebar: () => void;
  onToggleFocusStage: () => void;
  onSelectStageTab: (tab: string) => void;
  onLoadProject: (path: string) => Promise<void>;
  onOpenNewProject: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
}

const STAGE_TABS = [
  { id: "flow", zh: "流程", en: "Flow", icon: GitBranch },
  { id: "stills", zh: "对比", en: "Compare", icon: Images },
  { id: "qa", zh: "质检", en: "QA", icon: ClipboardCheck },
  { id: "audio", zh: "音频", en: "Audio", icon: AudioLines },
  { id: "render", zh: "管线", en: "Pipeline", icon: Activity },
  { id: "video", zh: "放映", en: "Monitor", icon: Film },
];

/**
 * Linear / OpenCode / Zed Minimal 38px Title Bar:
 * Consolidates workspace switching into a clean breadcrumb popover so the left sidebar stays calm & uncluttered.
 */
export function TopBar({
  project,
  workflow,
  recentProjects,
  sidebarVisible,
  focusStage,
  activeStageTab,
  pipelineJobs,
  onToggleSidebar,
  onToggleFocusStage,
  onSelectStageTab,
  onLoadProject,
  onOpenNewProject,
  onOpenCommandPalette,
  onOpenSettings,
}: TopBarProps) {
  const { lang, toggleLang, L } = useI18n();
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

  const hasRunningJob = pipelineJobs.some((j) => j.status === "running");
  const hasWorkingAgent = Boolean(workflow && workflow.summary.activeWorkingBots.length > 0);

  return (
    <header className="z-30 flex h-[38px] shrink-0 items-center justify-between gap-3 border-b border-[#232120] bg-[#121111] px-2.5 select-none">
      {/* Left: Sidebar toggle + Workspace Breadcrumb Switcher */}
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={L("显示/隐藏侧栏 (Ctrl+B)", "Toggle Sidebar (Ctrl+B)")}
          aria-label={L("切换侧栏", "Toggle Sidebar")}
          className={cn(
            "flex h-6 w-6 items-center justify-center rounded-[4px] transition-colors cursor-pointer",
            sidebarVisible && !focusStage
              ? "text-[#dcd9d3] hover:bg-[#1e1c1b]"
              : "text-[#6d6a65] hover:bg-[#1e1c1b] hover:text-[#dcd9d3]",
          )}
        >
          <PanelLeft className="h-3.5 w-3.5" />
        </button>

        <span className="h-3.5 w-px bg-[#242221]" />

        <div ref={popoverRef} className="relative flex min-w-0 items-center gap-1 pl-0.5">
          <span className="font-mono-code text-[11.5px] font-semibold tracking-tight text-[#d89b60]">
            hc
          </span>
          <span className="font-mono-code text-[11px] text-[#474440]">/</span>
          <button
            type="button"
            onClick={() => setWorkspaceOpen((v) => !v)}
            title={project?.projectRoot || L("切换或打开影棚工程目录", "Switch or Open Project Workspace")}
            className={cn(
              "inline-flex max-w-[220px] items-center gap-1 truncate rounded-[5px] px-1.5 py-0.5 text-[12px] font-medium transition-colors cursor-pointer",
              workspaceOpen
                ? "bg-[#211f1e] text-[#f5f3ef]"
                : "text-[#eceae6] hover:bg-[#1c1b1a]",
            )}
          >
            <span className="truncate">
              {project?.exists ? project.projectName : L("选择工程", "Select Project")}
            </span>
            <ChevronDown className="h-3 w-3 shrink-0 text-[#78746e]" />
          </button>

          {workspaceOpen && (
            <div className="absolute left-0 top-full z-50 mt-1.5 w-[360px] rounded-[8px] border border-[#2f2c2a] bg-[#151413] p-3 shadow-[0_18px_48px_rgba(0,0,0,0.8)]">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-mono-code text-[10px] tracking-wider text-[#78746e]">
                  WORKSPACE
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceOpen(false);
                    onOpenNewProject();
                  }}
                  className="inline-flex items-center gap-1 text-[11px] text-[#d89b60] hover:underline cursor-pointer"
                >
                  <FolderPlus className="h-3 w-3" />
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
                  className="h-7 min-w-0 flex-1 rounded-[4px] border border-[#2b2927] bg-[#0d0c0c] px-2 font-mono-code text-[11px] text-[#eceae6] placeholder:text-[#55524e] focus:border-[#d89b60]/60 focus:outline-none"
                />
                {isTauriDesktop() && (
                  <Button
                    size="icon"
                    variant="secondary"
                    onClick={() => void handleBrowse()}
                    title={L("浏览文件夹", "Browse Folder")}
                    className="h-7 w-7 shrink-0"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="primary"
                  onClick={() => void handleLoad()}
                  disabled={loadingRoot || !pathInput.trim()}
                  className="h-7 shrink-0 px-2.5"
                >
                  {loadingRoot ? "..." : L("打开", "Open")}
                </Button>
              </div>

              {recentProjects.length > 0 && (
                <div className="mt-3 border-t border-[#22201f] pt-2">
                  <div className="mb-1 flex items-center gap-1 font-mono-code text-[10px] text-[#6d6a65]">
                    <History className="h-2.5 w-2.5" />
                    {L("最近打开", "Recent Projects")}
                  </div>
                  <div className="max-h-36 space-y-0.5 overflow-y-auto">
                    {recentProjects.slice(0, 6).map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        onClick={() => void handleLoad(dir)}
                        className={cn(
                          "block w-full truncate rounded-[4px] px-2 py-1 text-left font-mono-code text-[10.5px] transition-colors cursor-pointer",
                          dir === project?.projectRoot
                            ? "bg-[#22201f] text-[#eceae6]"
                            : "text-[#9c9891] hover:bg-[#1d1c1b] hover:text-[#eceae6]",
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
      </div>

      {/* Right: Flat underline stage tabs + Ctrl+K + Focus + Settings */}
      <div className="flex h-full shrink-0 items-center gap-2">
        <nav
          role="tablist"
          aria-label="影棚画布视图"
          className="flex h-full items-stretch gap-0.5"
        >
          {STAGE_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeStageTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectStageTab(tab.id)}
                className={cn(
                  "relative inline-flex items-center gap-1.5 px-2.5 text-[12px] transition-colors cursor-pointer",
                  active
                    ? "font-medium text-[#eceae6]"
                    : "text-[#7a7670] hover:text-[#c7c3bc]",
                )}
              >
                <Icon className="h-3 w-3" />
                <span className="hidden sm:inline">{L(tab.zh, tab.en)}</span>
                {tab.id === "flow" && hasWorkingAgent && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[#d89b60] animate-pulse" />
                )}
                {tab.id === "render" && hasRunningJob && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[#d89b60] animate-pulse" />
                )}
                {active && (
                  <span className="absolute inset-x-1.5 bottom-0 h-[1.5px] bg-[#d89b60]" />
                )}
              </button>
            );
          })}
        </nav>

        <span className="h-3.5 w-px bg-[#242221]" />

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title={L("命令面板 (Ctrl+K)", "Command Palette (Ctrl+K)")}
            className="hidden h-6 items-center gap-1.5 rounded-[4px] border border-[#242221] bg-[#161514] px-2 text-[11px] text-[#7a7670] transition-colors hover:border-[#363331] hover:text-[#d6d3cd] md:inline-flex cursor-pointer"
          >
            <Search className="h-3 w-3" />
            <Kbd className="h-[15px] border-0 bg-transparent px-0 text-[9.5px]">^K</Kbd>
          </button>

          <button
            type="button"
            onClick={toggleLang}
            title={L("切换为 English", "Switch to 中文")}
            aria-label={L("切换界面语言", "Switch UI Language")}
            className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-[#242221] bg-[#161514] px-1.5 font-mono-code text-[10px] text-[#9c9891] transition-colors hover:border-[#363331] hover:text-[#eceae6] cursor-pointer"
          >
            <Globe className="h-3 w-3 text-[#78746e]" />
            <span>{lang === "zh" ? "EN" : "中文"}</span>
          </button>

          <button
            type="button"
            onClick={onToggleFocusStage}
            title={
              focusStage
                ? L("退出全宽放映 (Ctrl+\\)", "Exit Focus Stage (Ctrl+\\)")
                : L("聚焦影院画布 (Ctrl+\\)", "Focus Stage Canvas (Ctrl+\\)")
            }
            aria-label={L("切换聚焦画布", "Toggle Focus Stage")}
            className={cn(
              "flex h-6 w-6 items-center justify-center rounded-[4px] transition-colors cursor-pointer",
              focusStage
                ? "bg-[#eceae6] text-[#111010]"
                : "text-[#8b8780] hover:bg-[#1e1c1b] hover:text-[#eceae6]",
            )}
          >
            {focusStage ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title={L("模型与 Subagent 设置", "Models & Subagent Settings")}
            aria-label={L("模型与 Subagent 设置", "Models & Subagent Settings")}
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[#8b8780] transition-colors hover:bg-[#1e1c1b] hover:text-[#eceae6] cursor-pointer"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
