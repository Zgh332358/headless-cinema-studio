import * as Dialog from "@radix-ui/react-dialog";
import {
  Activity,
  AudioLines,
  Bot,
  ClipboardCheck,
  Film,
  FolderOpen,
  FolderPlus,
  GitFork,
  Images,
  Maximize2,
  Play,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";
import type {
  BotRosterItem,
  PipelineTaskCatalogItem,
  PipelineTaskId,
} from "../types";
import { Kbd } from "./ui/primitives";

export interface CommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  icon: ReactNode;
  shortcut?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bots: BotRosterItem[];
  recentProjects: string[];
  pipelineCatalog: PipelineTaskCatalogItem[];
  projectExists: boolean;
  focusStage: boolean;
  onSelectBot: (botId: string) => void;
  onSelectStageTab: (tab: string) => void;
  onRunPipeline: (taskId: PipelineTaskId) => void;
  onLoadProject: (dir: string) => void;
  onOpenNewProject: () => void;
  onOpenAddBuilder: () => void;
  onOpenSettings: () => void;
  onConfigureActiveBot: () => void;
  onForkActiveBot: () => void;
  onToggleFocusStage: () => void;
  onTestGuardrail: (kind: "path_violation" | "bare_blender" | "completion_gate") => void;
}

/** OpenCode / Zed Sharp Matte Command Palette */
export function CommandPalette({
  open,
  onOpenChange,
  bots,
  recentProjects,
  pipelineCatalog,
  projectExists,
  focusStage,
  onSelectBot,
  onSelectStageTab,
  onRunPipeline,
  onLoadProject,
  onOpenNewProject,
  onOpenAddBuilder,
  onOpenSettings,
  onConfigureActiveBot,
  onForkActiveBot,
  onToggleFocusStage,
  onTestGuardrail,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      {
        id: "act:focus-stage",
        group: "工作区与视图",
        label: focusStage ? "退出全宽聚焦模式" : "切换全宽聚焦画布",
        hint: "全宽专注检视真照滑块、波形或成片",
        keywords: "focus cinema full stage 影院 聚焦 放映",
        icon: <Maximize2 className="h-3.5 w-3.5" />,
        shortcut: "Ctrl+\\",
        onSelect: onToggleFocusStage,
      },
      {
        id: "act:new-project",
        group: "工作区与视图",
        label: "从内置开源模板新建项目",
        hint: "拷贝脚手架并可选 uv 初始化虚拟环境",
        keywords: "new project init template 新建 项目 模板",
        icon: <FolderPlus className="h-3.5 w-3.5" />,
        onSelect: onOpenNewProject,
      },
      {
        id: "act:add-bot",
        group: "工作区与视图",
        label: "新增自定义建景 Bot",
        hint: "扩编区域建模角色并持久化到 SQLite",
        keywords: "add builder bot 新增 建景 角色",
        icon: <Plus className="h-3.5 w-3.5" />,
        onSelect: onOpenAddBuilder,
      },
      {
        id: "act:settings",
        group: "工作区与视图",
        label: "模型路由与 API 密钥设置",
        hint: "StepFun / DeepSeek / OpenAI / Anthropic / Ollama",
        keywords: "settings model api key 模型 密钥 设置",
        icon: <Settings className="h-3.5 w-3.5" />,
        onSelect: onOpenSettings,
      },
      {
        id: "act:bot-config",
        group: "当前智能体",
        label: "配置当前 Bot 独立模型、预算与围栏",
        keywords: "config bot budget fence 独立 配置 围栏",
        icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
        onSelect: onConfigureActiveBot,
      },
      {
        id: "act:fork",
        group: "当前智能体",
        label: "分叉当前 Pi 会话树 (/fork)",
        hint: "无损克隆上下文独立试错",
        keywords: "fork branch 分叉 会话",
        icon: <GitFork className="h-3.5 w-3.5" />,
        onSelect: onForkActiveBot,
      },
      {
        id: "act:guard-path",
        group: "当前智能体",
        label: "实测硬拦截：写路径白名单围栏",
        keywords: "guardrail path fence 路径 围栏 拦截",
        icon: <ShieldAlert className="h-3.5 w-3.5" />,
        onSelect: () => onTestGuardrail("path_violation"),
      },
      {
        id: "act:guard-cmd",
        group: "当前智能体",
        label: "实测硬拦截：q.py 队列命令围栏",
        keywords: "guardrail command blender q.py 命令 围栏",
        icon: <ShieldAlert className="h-3.5 w-3.5" />,
        onSelect: () => onTestGuardrail("bare_blender"),
      },
      {
        id: "tab:flow",
        group: "影棚画布",
        label: "切到：多 Agent 协同流程图（Wave 0→5 + A2A）",
        hint: "查看当前制作阶段、运行中的 Agent 与对抗审片闭环",
        keywords: "flow workflow graph a2a wave 流程 协同 阶段",
        icon: <GitFork className="h-3.5 w-3.5" />,
        onSelect: () => onSelectStageTab("flow"),
      },
      {
        id: "tab:stills",
        group: "影棚画布",
        label: "切到：真照与渲染滑块对比",
        keywords: "stills compare slider 静帧 对比",
        icon: <Images className="h-3.5 w-3.5" />,
        onSelect: () => onSelectStageTab("stills"),
      },
      {
        id: "tab:qa",
        group: "影棚画布",
        label: "切到：质检门禁与 CRITIC 记分牌",
        keywords: "qa check scoreboard critic 质检 评分 审片",
        icon: <ClipboardCheck className="h-3.5 w-3.5" />,
        onSelect: () => onSelectStageTab("qa"),
      },
      {
        id: "tab:audio",
        group: "影棚画布",
        label: "切到：音频实验室（WaveSurfer + 频谱）",
        keywords: "audio wav wavesurfer 音频 波形 频谱",
        icon: <AudioLines className="h-3.5 w-3.5" />,
        onSelect: () => onSelectStageTab("audio"),
      },
      {
        id: "tab:render",
        group: "影棚画布",
        label: "切到：渲染队列与实时管线终端",
        keywords: "render pipeline terminal 渲染 管线 日志",
        icon: <Activity className="h-3.5 w-3.5" />,
        onSelect: () => onSelectStageTab("render"),
      },
      {
        id: "tab:video",
        group: "影棚画布",
        label: "切到：成片放映厅（帧级步进审核）",
        keywords: "video mp4 final cut 成片 播放 视频",
        icon: <Film className="h-3.5 w-3.5" />,
        onSelect: () => onSelectStageTab("video"),
      },
    ];

    for (const b of bots) {
      list.push({
        id: `bot:${b.role.id}`,
        group: "切换剧组智能体",
        label: `${b.role.name} (${b.role.id})`,
        hint: b.role.title,
        keywords: `${b.role.id} ${b.role.name} ${b.role.areas.join(" ")}`,
        icon: <Bot className="h-3.5 w-3.5" />,
        onSelect: () => onSelectBot(b.role.id),
      });
    }

    if (projectExists) {
      for (const p of pipelineCatalog) {
        list.push({
          id: `pipe:${p.id}`,
          group: "受控管线任务",
          label: `运行管线：${p.label} (${p.id})`,
          hint: p.description,
          keywords: `pipeline ${p.id} ${p.label} 管线`,
          icon: <Play className="h-3.5 w-3.5" />,
          onSelect: () => {
            onSelectStageTab("render");
            onRunPipeline(p.id);
          },
        });
      }
    }

    for (const dir of recentProjects.slice(0, 6)) {
      list.push({
        id: `proj:${dir}`,
        group: "最近项目",
        label: dir,
        keywords: `project recent open ${dir}`,
        icon: <FolderOpen className="h-3.5 w-3.5" />,
        onSelect: () => onLoadProject(dir),
      });
    }

    return list;
  }, [
    bots,
    recentProjects,
    pipelineCatalog,
    projectExists,
    focusStage,
    onSelectBot,
    onSelectStageTab,
    onRunPipeline,
    onLoadProject,
    onOpenNewProject,
    onOpenAddBuilder,
    onOpenSettings,
    onConfigureActiveBot,
    onForkActiveBot,
    onToggleFocusStage,
    onTestGuardrail,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const tokens = q.split(/\s+/);
    return items.filter((item) => {
      const hay = `${item.group} ${item.label} ${item.hint || ""} ${item.keywords || ""}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    if (activeIdx >= filtered.length) setActiveIdx(0);
  }, [filtered.length, activeIdx]);

  const runSelected = (item: CommandItem | undefined) => {
    if (!item) return;
    onOpenChange(false);
    // Defer action by one frame so Radix Dialog cleanly finishes closing before opening another modal
    requestAnimationFrame(() => item.onSelect());
  };

  const groups = useMemo(() => {
    const map = new Map<string, { item: CommandItem; flatIdx: number }[]>();
    filtered.forEach((item, flatIdx) => {
      const arr = map.get(item.group) || [];
      arr.push({ item, flatIdx });
      map.set(item.group, arr);
    });
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/68" />
        <Dialog.Content
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              runSelected(filtered[activeIdx]);
            }
          }}
          className="fixed left-1/2 top-[14%] z-50 w-[92vw] max-w-[580px] -translate-x-1/2 overflow-hidden rounded-[8px] border border-[#2f2c2a] bg-[#141312] shadow-[0_24px_64px_rgba(0,0,0,0.8)] focus:outline-none"
        >
          <Dialog.Title className="sr-only">命令面板</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b border-[#232120] px-3.5 py-2.5">
            <Search className="h-4 w-4 shrink-0 text-[#6d6a65]" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入命令、角色名、管线任务或项目路径..."
              className="min-w-0 flex-1 bg-transparent text-[13.5px] text-[#eceae6] placeholder:text-[#5c5954] focus:outline-none"
            />
            <Kbd>ESC</Kbd>
          </div>

          <div className="max-h-[54vh] overflow-y-auto p-1.5">
            {groups.length === 0 ? (
              <div className="py-10 text-center font-mono-code text-xs text-[#66635e]">没有匹配项</div>
            ) : (
              groups.map(([groupName, entries]) => (
                <div key={groupName} className="mb-2 last:mb-0">
                  <div className="px-2.5 py-1 font-mono-code text-[10px] tracking-wide text-[#66635e]">
                    {groupName}
                  </div>
                  <div className="space-y-[1px]">
                    {entries.map(({ item, flatIdx }) => {
                      const active = flatIdx === activeIdx;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => setActiveIdx(flatIdx)}
                          onClick={() => runSelected(item)}
                          className={cn(
                            "relative flex w-full items-center gap-2.5 rounded-[4px] px-2.5 py-1.5 text-left transition-colors cursor-pointer",
                            active
                              ? "bg-[#211f1e] text-[#eceae6]"
                              : "text-[#b8b4ad] hover:bg-[#1a1817]",
                          )}
                        >
                          {active && (
                            <span className="absolute bottom-1 left-0 top-1 w-[2px] bg-[#d89b60]" />
                          )}
                          <span className={cn("shrink-0", active ? "text-[#d89b60]" : "text-[#6d6a65]")}>
                            {item.icon}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12.5px]">{item.label}</div>
                            {item.hint && (
                              <div className="truncate text-[11px] text-[#6d6a65]">{item.hint}</div>
                            )}
                          </div>
                          {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="flex items-center justify-between border-t border-[#22201f] bg-[#100f0f] px-3.5 py-1.5 font-mono-code text-[10px] text-[#66635e]">
            <span className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> 移动
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>↵</Kbd> 执行
              </span>
            </span>
            <span>hc-command</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
