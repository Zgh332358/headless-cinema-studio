import {
  Activity,
  AudioLines,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Film,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Images,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  Volume2,
  VolumeX,
} from "lucide-react";
import { marked } from "marked";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ReactCompareSlider,
  ReactCompareSliderHandle,
  ReactCompareSliderImage,
} from "react-compare-slider";
import WaveSurfer from "wavesurfer.js";
import { isTauriDesktop, pickLocalDirectory } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import { CHECK_STATUS_ZH, cn, fileUrl, fmtSeconds, fmtTime } from "../lib/utils";
import type {
  CrewPresetId,
  PipelineJobSnapshot,
  PipelineTaskCatalogItem,
  PipelineTaskId,
  ProjectSnapshot,
  WorkflowGraphSnapshot,
} from "../types";
import { Badge, Button, Kbd, ModalDialog } from "./ui/primitives";
import { WorkflowGraphPane } from "./WorkflowGraphPane";

interface StageCanvasPaneProps {
  project: ProjectSnapshot | null;
  workflow: WorkflowGraphSnapshot | null;
  activeBotId: string;
  recentProjects: string[];
  activeTab: string;
  focusStage: boolean;
  pipelineJobs: PipelineJobSnapshot[];
  pipelineCatalog: PipelineTaskCatalogItem[];
  onSelectBot: (botId: string) => void;
  onConfigureBot: (botId: string) => void;
  onAbortBot: (botId: string) => Promise<void>;
  onUpdateConcurrency: (patch: { maxConcurrentDispatches?: number }) => Promise<boolean>;
  onSwitchPreset: (preset: CrewPresetId) => Promise<void>;
  onSyncRosterAreas?: () => Promise<void>;
  onSelectStageTab: (tab: string) => void;
  onRefreshState: () => Promise<void>;
  onLoadProject: (path: string) => Promise<void>;
  onOpenNewProject: () => void;
  onRunAreaCheck: (area: string) => Promise<{ ok: boolean; output: string }>;
  onRunPipeline: (taskId: PipelineTaskId, extra?: Record<string, unknown>) => Promise<PipelineJobSnapshot | null>;
  onKillPipelineJob: (jobId: string) => Promise<void>;
}

const STAGE_TABS = [
  { id: "flow", zh: "工作流", en: "Workflow", icon: GitBranch },
  { id: "stills", zh: "对比", en: "Compare", icon: Images },
  { id: "qa", zh: "质检", en: "QA", icon: ClipboardCheck },
  { id: "audio", zh: "音频", en: "Audio", icon: AudioLines },
  { id: "render", zh: "管线", en: "Pipeline", icon: Activity },
  { id: "video", zh: "放映", en: "Monitor", icon: Film },
];

const DEFAULT_PIPELINE_CATALOG: PipelineTaskCatalogItem[] = [
  { id: "doctor", label: "环境体检", description: "运行 tools/doctor.py 检查 GPU/Blender/FFmpeg/Python" },
  { id: "greybox", label: "合帧静帧", description: "通过 q.py gpu 运行 core/assemble.py 渲染关键帧预览" },
  { id: "greybox_previs", label: "动态灰盒 MP4", description: "Phase 2 低清白模采样序列并压制 stills/greybox_previs.mp4 供人工审批" },
  { id: "clash", label: "穿模检查", description: "零 GPU 跨区 BVH 穿模与相机视距校验 (core/clash.py)" },
  { id: "audio_check", label: "音频盲审", description: "校验 audio/mix.wav 响度并生成 STFT 频谱图" },
  { id: "freeze", label: "冻结快照", description: "锁定全部资产为不可变快照 (render/freeze.py)" },
  { id: "batch_test", label: "批渲冒烟", description: "渲染少量测试帧验证批渲链路 (render/batch.py test)" },
  { id: "batch_run", label: "全片 EXR", description: "需先批准 render/APPROVED，启动全片半浮点 EXR 渲染" },
  { id: "develop", label: "光学洗片", description: "对 render/frames_exr 运行人眼光学洗片 (post/still.py)" },
  { id: "encode", label: "FFmpeg 压片", description: "封装洗片帧与音轨为 BT.709 H.264 MP4 成片" },
];

function fmtTimecode(sec: number, fps: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00:00";
  const totalFrames = Math.round(sec * fps);
  const f = totalFrames % fps;
  const totalSec = Math.floor(totalFrames / fps);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
}

/** Theme-Adaptive WaveSurfer v7 Monitor */
function AudioWaveformPlayer({ wavUrl }: { wavUrl: string | null }) {
  const { theme } = useTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [ready, setReady] = useState(false);
  const [currTime, setCurrTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    if (!containerRef.current || !wavUrl) return;
    setReady(false);
    setPlaying(false);
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: theme === "light" ? "#d1d5db" : "#44444c",
      progressColor: "#f97316",
      cursorColor: theme === "light" ? "#111113" : "#f3f3f5",
      cursorWidth: 1.5,
      barWidth: 2,
      barGap: 2,
      barRadius: 2,
      height: 82,
      normalize: true,
      url: wavUrl,
    });
    ws.on("ready", () => {
      setReady(true);
      setDuration(ws.getDuration());
    });
    ws.on("timeupdate", (t) => setCurrTime(t));
    ws.on("play", () => setPlaying(true));
    ws.on("pause", () => setPlaying(false));
    ws.on("finish", () => setPlaying(false));
    wsRef.current = ws;
    return () => {
      ws.destroy();
      wsRef.current = null;
    };
  }, [wavUrl, theme]);

  if (!wavUrl) {
    return (
      <div className="rounded-[12px] border border-dashed border-[var(--hc-border-strong)] bg-[var(--hc-tray)] py-10 text-center font-mono-code text-xs text-[var(--hc-text-3)]">
        尚未生成 audio/mix.wav
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-4 shadow-[var(--hc-card-shadow)]">
      <div
        ref={containerRef}
        className="w-full overflow-hidden rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-3 py-2.5"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button variant="primary" size="sm" disabled={!ready} onClick={() => wsRef.current?.playPause()}>
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {playing ? "暂停" : "播放波形"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!ready}
            onClick={() => {
              wsRef.current?.setTime(0);
              wsRef.current?.play();
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重播
          </Button>
          <Button
            size="icon"
            variant="secondary"
            disabled={!ready}
            onClick={() => {
              const next = !muted;
              setMuted(next);
              wsRef.current?.setMuted(next);
            }}
            aria-label="静音切换"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5 text-[var(--hc-fail-text)]" /> : <Volume2 className="h-3.5 w-3.5" />}
          </Button>
        </div>
        <span className="rounded-[7px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-2.5 py-1 font-mono-code text-[11px] tabular-nums text-[var(--hc-text-2)]">
          {fmtSeconds(currTime)} / {fmtSeconds(duration)}
        </span>
      </div>
    </div>
  );
}

/** Frame-Accurate Video Review Monitor */
function FrameReviewVideoPlayer({
  src,
  fps,
  relPath,
  sizeMb,
}: {
  src: string;
  fps: number;
  relPath: string;
  sizeMb: number;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [currSec, setCurrSec] = useState(0);
  const [durSec, setDurSec] = useState(0);
  const [rate, setRate] = useState(1);

  const stepFrame = (delta: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    const next = Math.max(0, Math.min(v.duration || 0, v.currentTime + delta / Math.max(1, fps)));
    v.currentTime = next;
    setCurrSec(next);
  };

  const changeRate = (nextRate: number) => {
    setRate(nextRate);
    if (videoRef.current) videoRef.current.playbackRate = nextRate;
  };

  return (
    <div className="space-y-2.5">
      <div className="overflow-hidden rounded-[12px] border border-[var(--hc-border)] bg-black shadow-[var(--hc-card-shadow)]">
        <video
          ref={videoRef}
          key={relPath}
          src={src}
          controls
          playsInline
          onTimeUpdate={(e) => setCurrSec(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDurSec(e.currentTarget.duration)}
          className="max-h-[68vh] w-full bg-black"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-3 py-2 shadow-[var(--hc-card-shadow)]">
        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="secondary" onClick={() => stepFrame(-1)} title="后退 1 帧">
            <ChevronLeft className="h-3 w-3" />
            -1f
          </Button>
          <Button size="xs" variant="secondary" onClick={() => stepFrame(1)} title="前进 1 帧">
            +1f
            <ChevronRight className="h-3 w-3" />
          </Button>
        </div>

        <div className="font-mono-code text-[12px] font-medium tracking-wider tabular-nums text-[var(--hc-text)]">
          {fmtTimecode(currSec, fps)}
          <span className="text-[var(--hc-text-3)]"> / {fmtTimecode(durSec, fps)}</span>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-[7px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-0.5">
            {[0.5, 1, 1.5].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => changeRate(r)}
                className={cn(
                  "rounded-[5px] px-2 py-0.5 font-mono-code text-[10.5px] transition-all cursor-pointer",
                  rate === r
                    ? "bg-[var(--hc-surface)] font-medium text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                    : "text-[var(--hc-text-3)] hover:text-[var(--hc-text)]",
                )}
              >
                {r}×
              </button>
            ))}
          </div>
          <span className="hidden font-mono-code text-[10.5px] text-[var(--hc-text-3)] xl:inline">
            {sizeMb} MB
          </span>
        </div>
      </div>
    </div>
  );
}

/** Crisp Editorial Empty Launchpad */
function EmptyProjectLaunchpad({
  recentProjects,
  onOpenNewProject,
  onLoadProject,
}: {
  recentProjects: string[];
  onOpenNewProject: () => void;
  onLoadProject: (path: string) => Promise<void>;
}) {
  const { L } = useI18n();
  const [pathInput, setPathInput] = useState("");

  const handleBrowse = async () => {
    const picked = await pickLocalDirectory("选择已有无头影棚项目目录");
    if (picked) await onLoadProject(picked);
  };

  return (
    <div className="flex h-full min-h-[420px] flex-col items-center justify-center p-6">
      <div className="w-full max-w-[490px] space-y-5 rounded-[16px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-6 shadow-[var(--hc-card-shadow)]">
        <div className="space-y-1.5">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[19px] font-semibold tracking-[-0.025em] text-[var(--hc-text)]">
              headless-cinema
            </h2>
            <span className="rounded-[6px] bg-[var(--hc-accent-soft)] px-1.5 py-0.5 font-mono-code text-[10.5px] font-medium text-[var(--hc-accent-text)]">
              v0.3.2
            </span>
          </div>
          <p className="text-[12.5px] leading-relaxed text-[var(--hc-text-2)]">
            {L(
              "无头影棚多 Agent 编排工作台。挂载本地工程目录，或从内置开源模板初始化一部新短片。",
              "Multi-agent photorealistic 3D film studio harness. Open a local workspace or initialize a new short film from the built-in open-source template.",
            )}
          </p>
        </div>

        <div className="space-y-2.5">
          <div className="flex gap-2">
            <input
              id="hc-empty-path"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && pathInput.trim() && onLoadProject(pathInput.trim())}
              placeholder={L("输入工程目录路径，例如 D:\\films\\rooftop", "Enter project path, e.g. D:\\films\\rooftop")}
              spellCheck={false}
              className="h-9 min-w-0 flex-1 rounded-[9px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-3 font-mono-code text-xs text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:border-[var(--hc-accent)] focus:outline-none"
            />
            <Button
              variant="primary"
              size="md"
              className="h-9"
              disabled={!pathInput.trim()}
              onClick={() => onLoadProject(pathInput.trim())}
            >
              {L("打开", "Open")}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onOpenNewProject}>
              <FolderPlus className="h-3.5 w-3.5 text-[var(--hc-accent)]" />
              {L("从内置模板新建工程", "New Project from Template")}
            </Button>
            {isTauriDesktop() && (
              <Button variant="secondary" size="sm" onClick={handleBrowse}>
                <FolderOpen className="h-3.5 w-3.5" />
                {L("浏览本地目录", "Browse Folder")}
              </Button>
            )}
          </div>
        </div>

        {recentProjects.length > 0 && (
          <div className="border-t border-[var(--hc-border)] pt-4">
            <div className="mb-2 text-[11px] font-medium text-[var(--hc-text-3)]">
              {L("最近工程", "Recent Workspaces")}
            </div>
            <div className="divide-y divide-[var(--hc-border)] overflow-hidden rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-tray)]">
              {recentProjects.slice(0, 4).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  onClick={() => onLoadProject(dir)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left font-mono-code text-[11.5px] text-[var(--hc-text-2)] transition-colors hover:bg-[var(--hc-surface)] hover:text-[var(--hc-text)] cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--hc-text-3)]" />
                    <span className="truncate">{dir}</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-[var(--hc-text-3)]">↵</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-[var(--hc-border)] pt-4 text-[11px] text-[var(--hc-text-3)]">
          <span className="inline-flex items-center gap-1.5">
            <Kbd>Ctrl+K</Kbd> {L("命令面板", "Command Palette")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Kbd>Ctrl+\</Kbd> {L("聚焦画布", "Focus Stage")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Kbd>Ctrl+B</Kbd> {L("切换侧栏", "Toggle Sidebar")}
          </span>
        </div>
      </div>
    </div>
  );
}

export function StageCanvasPane({
  project,
  workflow,
  activeBotId,
  recentProjects,
  activeTab,
  focusStage,
  pipelineJobs,
  pipelineCatalog,
  onSelectBot,
  onConfigureBot,
  onAbortBot,
  onUpdateConcurrency,
  onSwitchPreset,
  onSyncRosterAreas,
  onSelectStageTab,
  onRefreshState,
  onLoadProject,
  onOpenNewProject,
  onRunAreaCheck,
  onRunPipeline,
  onKillPipelineJob,
}: StageCanvasPaneProps) {
  const { L, pipelineLabel } = useI18n();
  const [selectedCompareId, setSelectedCompareId] = useState("");
  const [comparePos, setComparePos] = useState(50);
  const [compareSnapTick, setCompareSnapTick] = useState(0);
  const [selectedVideoRel, setSelectedVideoRel] = useState("");
  const [checkingArea, setCheckingArea] = useState<string | null>(null);
  const [lightboxStill, setLightboxStill] = useState<{ label: string; relPath: string } | null>(null);
  const [activeDoc, setActiveDoc] = useState<"scoreboard" | "notes">("scoreboard");
  const [selectedJobId, setSelectedJobId] = useState<string>("");
  const [startingTaskId, setStartingTaskId] = useState<PipelineTaskId | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  const catalog = pipelineCatalog.length > 0 ? pipelineCatalog : DEFAULT_PIPELINE_CATALOG;
  const activeJob = pipelineJobs.find((j) => j.id === selectedJobId) || pipelineJobs[0] || null;

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeJob?.id, activeJob?.logLines.length]);

  const comparePairs = project?.comparePairs || [];
  const activeCompare = comparePairs.find((c) => c.id === selectedCompareId) || comparePairs[0] || null;

  const videos = project?.render.videos || [];
  const defaultVideo = videos.find((v) => !v.name.toLowerCase().includes("preview")) || videos[0] || null;
  const activeVideo = videos.find((v) => v.relPath === selectedVideoRel) || defaultVideo;

  const mdHtml = useMemo(() => {
    const raw =
      activeDoc === "scoreboard"
        ? project?.scoreboardMd || "暂无 `review/SCOREBOARD.md` 审片记分牌。"
        : project?.criticNotesMd || "暂无 `review/NOTES.md` 审片笔记。";
    return marked.parse(raw, { async: false }) as string;
  }, [activeDoc, project?.scoreboardMd, project?.criticNotesMd]);

  const totalFrames = Math.max(1, project?.render.totalFrames || 1);
  const exrPct = Math.min(100, Math.round(((project?.render.exrCount || 0) / totalFrames) * 100));
  const devPct = Math.min(100, Math.round(((project?.render.developedCount || 0) / totalFrames) * 100));

  const hasWorkingAgent = Boolean(workflow && workflow.summary.activeWorkingBots.length > 0);
  const hasRunningJob = pipelineJobs.some((j) => j.status === "running");

  const handleTriggerPipeline = async (taskId: PipelineTaskId) => {
    setStartingTaskId(taskId);
    try {
      const job = await onRunPipeline(taskId);
      if (job) setSelectedJobId(job.id);
    } finally {
      setStartingTaskId(null);
    }
  };

  return (
    <section className="flex h-full min-h-0 flex-col bg-[var(--hc-bg)]">
      {/* Video-Calibrated Section Toolbar: "My Studio | [Icon] Workflow  [Icon] Compare ..." */}
      <div className="flex shrink-0 items-center gap-3 border-b border-[var(--hc-border)] bg-[var(--hc-bg)] px-5 py-2.5 overflow-x-auto">
        <span className="shrink-0 text-[13px] font-semibold tracking-[-0.015em] text-[var(--hc-text)]">
          {L("状态画布", "Studio Stage")}
        </span>
        <span className="h-4 w-px shrink-0 bg-[var(--hc-border-strong)]" />
        <nav
          role="tablist"
          aria-label={L("影棚画布视图", "Studio Stage Views")}
          className="flex items-center gap-1"
        >
          {STAGE_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            const showDot =
              (tab.id === "flow" && hasWorkingAgent) ||
              (tab.id === "render" && hasRunningJob);
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectStageTab(tab.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-[12px] whitespace-nowrap transition-all cursor-pointer",
                  active
                    ? "border-[var(--hc-border-strong)] bg-[var(--hc-surface)] font-medium text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                    : "border-transparent bg-transparent text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
                )}
              >
                <Icon
                  className={cn(
                    "h-3.5 w-3.5",
                    active ? "text-[var(--hc-text)]" : "text-[var(--hc-text-3)]",
                  )}
                />
                <span>{L(tab.zh, tab.en)}</span>
                {showDot && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--hc-accent)] animate-pulse" />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Main Scrollable Stage Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {activeTab === "flow" ? (
          <WorkflowGraphPane
            workflow={workflow}
            project={project}
            pipelineJobs={pipelineJobs}
            activeBotId={activeBotId}
            onSelectBot={onSelectBot}
            onConfigureBot={onConfigureBot}
            onAbortBot={onAbortBot}
            onUpdateConcurrency={onUpdateConcurrency}
            onSwitchPreset={onSwitchPreset}
            onSyncRosterAreas={onSyncRosterAreas}
            onSelectStageTab={onSelectStageTab}
            onRefreshState={onRefreshState}
          />
        ) : !project?.exists ? (
          <EmptyProjectLaunchpad
            recentProjects={recentProjects}
            onOpenNewProject={onOpenNewProject}
            onLoadProject={onLoadProject}
          />
        ) : (
          <>
            {/* VIEW 1: STILLS & COMPARE SLIDER */}
            {activeTab === "stills" && (
              <div className="space-y-5">
                <div className="space-y-3 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-4 shadow-[var(--hc-card-shadow)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                        {L("真照 / 渲染对比", "Reference vs Render")}
                      </h3>
                      {activeCompare && (
                        <div className="inline-flex rounded-[7px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-0.5">
                          {[
                            { label: L("参考照", "Ref"), val: 100 },
                            { label: "50/50", val: 50 },
                            { label: L("渲染图", "Render"), val: 0 },
                          ].map((opt) => (
                            <button
                              key={opt.label}
                              type="button"
                              onClick={() => {
                                setComparePos(opt.val);
                                setCompareSnapTick((n) => n + 1);
                              }}
                              className={cn(
                                "rounded-[5px] px-2 py-0.5 text-[11px] transition-all cursor-pointer",
                                Math.round(comparePos) === opt.val
                                  ? "bg-[var(--hc-surface)] font-medium text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                                  : "text-[var(--hc-text-3)] hover:text-[var(--hc-text)]",
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <select
                      value={activeCompare?.id || ""}
                      onChange={(e) => setSelectedCompareId(e.target.value)}
                      className="h-7 max-w-[290px] rounded-[7px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2 font-mono-code text-[11px] text-[var(--hc-text)] focus:border-[var(--hc-accent)] focus:outline-none"
                    >
                      {comparePairs.length ? (
                        comparePairs.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.title}
                          </option>
                        ))
                      ) : (
                        <option value="">暂无可用对比图组</option>
                      )}
                    </select>
                  </div>

                  {activeCompare ? (
                    <div className="relative aspect-video w-full overflow-hidden rounded-[10px] border border-[var(--hc-border)] bg-black">
                      <ReactCompareSlider
                        key={`${activeCompare.id}-${compareSnapTick}`}
                        className="h-full w-full"
                        defaultPosition={comparePos}
                        onPositionChange={(p) => setComparePos(p)}
                        handle={
                          <ReactCompareSliderHandle
                            buttonStyle={{
                              background: "rgba(17, 17, 19, 0.88)",
                              border: "1px solid rgba(255, 255, 255, 0.65)",
                              color: "#ffffff",
                              width: 30,
                              height: 30,
                            }}
                            linesStyle={{ width: 1.5, background: "rgba(255, 255, 255, 0.85)" }}
                          />
                        }
                        itemOne={
                          <ReactCompareSliderImage
                            src={fileUrl(activeCompare.leftRel)}
                            alt={activeCompare.leftLabel}
                            style={{ objectFit: "cover" }}
                          />
                        }
                        itemTwo={
                          <ReactCompareSliderImage
                            src={fileUrl(activeCompare.rightRel)}
                            alt={activeCompare.rightLabel}
                            style={{ objectFit: "cover" }}
                          />
                        }
                      />
                      <span className="pointer-events-none absolute left-2.5 top-2.5 z-10 rounded-[6px] bg-black/72 px-2 py-0.5 font-mono-code text-[10px] text-white backdrop-blur-sm">
                        REF · {activeCompare.leftLabel}
                      </span>
                      <span className="pointer-events-none absolute right-2.5 top-2.5 z-10 rounded-[6px] bg-black/72 px-2 py-0.5 font-mono-code text-[10px] text-[#fdba74] backdrop-blur-sm">
                        RENDER · {activeCompare.rightLabel}
                      </span>
                    </div>
                  ) : (
                    <div className="flex aspect-video items-center justify-center rounded-[10px] border border-dashed border-[var(--hc-border-strong)] bg-[var(--hc-tray)] font-mono-code text-xs text-[var(--hc-text-3)]">
                      项目内尚未发现可配对的参考照与渲染图
                    </div>
                  )}
                </div>

                <div className="space-y-3 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                      {L("静帧与接触表", "Stills & Contact Sheets")}
                    </h3>
                    <span className="font-mono-code text-[11px] tabular-nums text-[var(--hc-text-3)]">
                      {project.stills.length} files
                    </span>
                  </div>
                  <div className={cn("grid gap-2.5", focusStage ? "grid-cols-3 xl:grid-cols-4" : "grid-cols-2 xl:grid-cols-3")}>
                    {project.stills.slice(0, 24).map((s) => (
                      <button
                        key={s.relPath}
                        type="button"
                        onClick={() => setLightboxStill({ label: `${s.group}/${s.label}`, relPath: s.relPath })}
                        className="group overflow-hidden rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] text-left shadow-[var(--hc-card-shadow)] transition-all hover:border-[var(--hc-border-strong)] cursor-pointer"
                      >
                        <div className="relative aspect-video w-full overflow-hidden bg-black">
                          <img
                            src={fileUrl(s.relPath)}
                            alt={s.label}
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                          />
                          <span className="absolute right-1.5 top-1.5 rounded-[5px] bg-black/70 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100">
                            <Maximize2 className="h-3 w-3" />
                          </span>
                        </div>
                        <div className="truncate border-t border-[var(--hc-border)] px-2.5 py-1.5 font-mono-code text-[10.5px] text-[var(--hc-text-2)] group-hover:text-[var(--hc-text)]">
                          {s.group}/{s.label}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* VIEW 2: QA CHECKS & CRITIC SCOREBOARD */}
            {activeTab === "qa" && (
              <div className="space-y-5">
                <div className="space-y-3 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-baseline gap-2">
                      <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                        {L("场景区零 GPU 体检门禁", "Zero-GPU Area QA Gates")}
                      </h3>
                      <span className="font-mono-code text-[11px] text-[var(--hc-text-3)]">core/check.py</span>
                    </div>
                    <Button size="xs" variant="secondary" onClick={onRefreshState}>
                      <RefreshCw className="h-3 w-3" />
                      {L("刷新", "Refresh")}
                    </Button>
                  </div>

                  <div className="divide-y divide-[var(--hc-border)] overflow-hidden rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] shadow-[var(--hc-card-shadow)]">
                    {project.checks.map((c) => {
                      const variant =
                        c.status === "PASS"
                          ? "ok"
                          : c.status === "WARN"
                            ? "warn"
                            : c.status === "FAIL"
                              ? "fail"
                              : "default";
                      const running = checkingArea === c.area;
                      return (
                        <div
                          key={c.area}
                          className="flex items-center justify-between gap-2 px-3.5 py-2.5 transition-colors hover:bg-[var(--hc-hover)]"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Badge variant={variant} className="w-12 justify-center font-mono-code">
                              {CHECK_STATUS_ZH[c.status]}
                            </Badge>
                            <span className="font-mono-code text-[12px] font-semibold text-[var(--hc-text)]">
                              {c.area}
                            </span>
                            <span className="truncate font-mono-code text-[11px] text-[var(--hc-text-3)]">
                              {c.failCount} fail · {c.warnCount} warn · {c.blendSizeMb} MB
                            </span>
                          </div>
                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={running}
                            onClick={async () => {
                              setCheckingArea(c.area);
                              try {
                                await onRunAreaCheck(c.area);
                              } finally {
                                setCheckingArea(null);
                              }
                            }}
                          >
                            <CheckCircle2 className="h-3 w-3 text-[var(--hc-ok)]" />
                            {running ? "运行中..." : "重跑"}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-3 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-4 shadow-[var(--hc-card-shadow)]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                      {L("对抗审片报告（CRITIC）", "Adversarial Critic Review")}
                    </h3>
                    <div className="inline-flex rounded-[7px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-0.5 font-mono-code">
                      <button
                        type="button"
                        onClick={() => setActiveDoc("scoreboard")}
                        className={cn(
                          "rounded-[5px] px-2.5 py-0.5 text-[10.5px] transition-all cursor-pointer",
                          activeDoc === "scoreboard"
                            ? "bg-[var(--hc-surface)] font-medium text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                            : "text-[var(--hc-text-3)] hover:text-[var(--hc-text)]",
                        )}
                      >
                        SCOREBOARD.md
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveDoc("notes")}
                        className={cn(
                          "rounded-[5px] px-2.5 py-0.5 text-[10.5px] transition-all cursor-pointer",
                          activeDoc === "notes"
                            ? "bg-[var(--hc-surface)] font-medium text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                            : "text-[var(--hc-text-3)] hover:text-[var(--hc-text)]",
                        )}
                      >
                        NOTES.md
                      </button>
                    </div>
                  </div>
                  <div
                    className="md-prose max-h-[440px] overflow-y-auto rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface-alt)] p-4"
                    dangerouslySetInnerHTML={{ __html: mdHtml }}
                  />
                </div>
              </div>
            )}

            {/* VIEW 3: AUDIO LAB */}
            {activeTab === "audio" && (
              <div className="space-y-5">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-baseline gap-2">
                      <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                        {L("3D 空间实录母带波形", "3D Spatial Audio Master")}
                      </h3>
                      <span className="font-mono-code text-[11px] text-[var(--hc-text-3)]">audio/mix.wav</span>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono-code">
                      <Badge variant="ok">{project.audio.lufs || "-- LUFS"}</Badge>
                      <Badge>{project.audio.truePeak || "-- dBTP"}</Badge>
                    </div>
                  </div>
                  <AudioWaveformPlayer wavUrl={project.audio.wavRel ? fileUrl(project.audio.wavRel) : null} />
                </div>

                <div className="space-y-2.5 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-4 shadow-[var(--hc-card-shadow)]">
                  <div className="flex items-baseline gap-2">
                    <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                      {L("STFT 对数频谱盲审", "STFT Spectrogram QA")}
                    </h3>
                    <span className="font-mono-code text-[11px] text-[var(--hc-text-3)]">audio/mix_spec.png</span>
                  </div>
                  {project.audio.specRel ? (
                    <img
                      src={fileUrl(project.audio.specRel)}
                      alt="STFT 频谱图"
                      className="w-full rounded-[10px] border border-[var(--hc-border)] bg-black"
                    />
                  ) : (
                    <div className="rounded-[10px] border border-dashed border-[var(--hc-border-strong)] bg-[var(--hc-tray)] py-10 text-center font-mono-code text-xs text-[var(--hc-text-3)]">
                      暂无频谱图
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* VIEW 4: RENDER QUEUE & LIVE PIPELINE TERMINAL */}
            {activeTab === "render" && (
              <div className="space-y-5">
                <div className="space-y-3 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                      {L("Phase 受控管线调度", "Controlled Pipeline Runner")}
                    </h3>
                    <span className="font-mono-code text-[10.5px] text-[var(--hc-text-3)]">
                      CinemaPipelineRunner · q.py
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {catalog.map((item) => {
                      const busy = startingTaskId === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={busy}
                          title={item.description}
                          onClick={() => handleTriggerPipeline(item.id)}
                          className={cn(
                            "group flex items-center justify-between gap-2 rounded-[9px] border px-3 py-2 text-left shadow-[var(--hc-card-shadow)] transition-all cursor-pointer disabled:opacity-40",
                            item.id === "batch_run"
                              ? "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)] hover:opacity-90"
                              : "border-[var(--hc-border)] bg-[var(--hc-surface)] text-[var(--hc-text)] hover:border-[var(--hc-border-strong)]",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <Play className="h-3 w-3 shrink-0 text-[var(--hc-accent)]" />
                            <span className="truncate text-[12px] font-medium">
                              {busy ? L("启动中...", "Starting...") : pipelineLabel(item.id, item.label)}
                            </span>
                          </span>
                          <span className="hidden font-mono-code text-[9.5px] text-[var(--hc-text-3)] xl:inline">
                            {item.id}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-3 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-4 shadow-[var(--hc-card-shadow)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--hc-text)]">
                      <Terminal className="h-3.5 w-3.5 text-[var(--hc-accent)]" />
                      {L("管线实时输出流", "Live Pipeline Output")}
                    </span>
                    {activeJob && (
                      <div className="flex items-center gap-1.5">
                        <Badge
                          variant={
                            activeJob.status === "running"
                              ? "accent"
                              : activeJob.status === "done"
                                ? "ok"
                                : activeJob.status === "killed"
                                  ? "warn"
                                  : "fail"
                          }
                          className="font-mono-code"
                        >
                          {activeJob.status === "running"
                            ? "RUNNING"
                            : activeJob.status === "done"
                              ? "EXIT 0"
                              : activeJob.status === "killed"
                                ? "KILLED"
                                : `EXIT ${activeJob.exitCode ?? -1}`}
                        </Badge>
                        {activeJob.status === "running" && (
                          <Button size="xs" variant="danger" onClick={() => onKillPipelineJob(activeJob.id)}>
                            <Square className="h-2.5 w-2.5 fill-current" />
                            中止
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  {pipelineJobs.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {pipelineJobs.slice(0, 8).map((j) => {
                        const selected = activeJob?.id === j.id;
                        const dotCls =
                          j.status === "running"
                            ? "bg-[var(--hc-accent)] animate-pulse"
                            : j.status === "done"
                              ? "bg-[var(--hc-ok)]"
                              : j.status === "killed"
                                ? "bg-[var(--hc-warn)]"
                                : "bg-[var(--hc-fail)]";
                        return (
                          <button
                            key={j.id}
                            type="button"
                            onClick={() => setSelectedJobId(j.id)}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 font-mono-code text-[10.5px] transition-all cursor-pointer",
                              selected
                                ? "border-[var(--hc-border-strong)] bg-[var(--hc-tray)] font-medium text-[var(--hc-text)]"
                                : "border-[var(--hc-border)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] hover:text-[var(--hc-text)]",
                            )}
                          >
                            <span className={cn("h-1.5 w-1.5 rounded-full", dotCls)} />
                            <span>{j.label}</span>
                            <span className="opacity-65">{fmtTime(j.startedAt)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="h-52 overflow-y-auto rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-code-bg)] p-3 font-mono-code text-[11px] leading-relaxed text-[var(--hc-text)]">
                    {activeJob ? (
                      <>
                        {activeJob.logLines.map((line, i) => (
                          <div key={i} className="whitespace-pre-wrap break-all">
                            {line}
                          </div>
                        ))}
                        <div ref={logEndRef} />
                      </>
                    ) : (
                      <div className="flex h-full items-center justify-center text-[var(--hc-text-3)]">
                        选择上方任意管线任务，实时流式输出将在此显示
                      </div>
                    )}
                  </div>
                </div>

                {/* Snapshot & Batch Render Telemetry */}
                <div className="space-y-3 rounded-[14px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-4">
                  <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                    {L("快照与批渲进度", "Snapshot & Batch Render Progress")}
                  </h3>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-3 py-2.5 shadow-[var(--hc-card-shadow)]">
                      <div className="text-[10.5px] text-[var(--hc-text-3)]">Spec</div>
                      <div className="mt-0.5 font-mono-code text-[12px] font-medium text-[var(--hc-text)]">
                        {project.film.width}×{project.film.height} @ {project.film.fps}fps ({project.film.durationSec}s)
                      </div>
                    </div>
                    <div className="rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-3 py-2.5 shadow-[var(--hc-card-shadow)]">
                      <div className="text-[10.5px] text-[var(--hc-text-3)]">Frozen Snapshot</div>
                      <div className="mt-0.5 font-mono-code text-[12px] font-medium text-[var(--hc-text)]">
                        {project.render.frozenScene || "none"}
                      </div>
                    </div>
                    <div className="rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-3 py-2.5 shadow-[var(--hc-card-shadow)]">
                      <div className="text-[10.5px] text-[var(--hc-text-3)]">board/GREYBOX_APPROVED</div>
                      <div className="mt-0.5 font-mono-code text-[12px] font-medium">
                        {project.phase.greyboxApproved ? (
                          <span className="text-[var(--hc-ok-text)]">APPROVED ✓</span>
                        ) : (
                          <span className="text-[var(--hc-text-2)]">PENDING</span>
                        )}
                      </div>
                    </div>
                    <div className="rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-3 py-2.5 shadow-[var(--hc-card-shadow)]">
                      <div className="text-[10.5px] text-[var(--hc-text-3)]">render/APPROVED</div>
                      <div className="mt-0.5 font-mono-code text-[12px] font-medium">
                        {project.render.approved ? (
                          <span className="text-[var(--hc-ok-text)]">APPROVED ✓</span>
                        ) : (
                          <span className="text-[var(--hc-text-2)]">PENDING</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3 rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-3.5 shadow-[var(--hc-card-shadow)]">
                    <div>
                      <div className="mb-1.5 flex justify-between font-mono-code text-[11px]">
                        <span className="text-[var(--hc-text-2)]">render/frames_exr</span>
                        <span className="font-medium tabular-nums text-[var(--hc-text)]">
                          {project.render.exrCount} / {project.render.totalFrames} ({exrPct}%)
                        </span>
                      </div>
                      <div className="h-[5px] overflow-hidden rounded-full bg-[var(--hc-dot-idle)]">
                        <div
                          className="h-full rounded-full bg-[var(--hc-accent)] transition-all duration-300"
                          style={{ width: `${exrPct}%` }}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="mb-1.5 flex justify-between font-mono-code text-[11px]">
                        <span className="text-[var(--hc-text-2)]">post/eye.py developed</span>
                        <span className="font-medium tabular-nums text-[var(--hc-text)]">
                          {project.render.developedCount} / {project.render.totalFrames} ({devPct}%)
                        </span>
                      </div>
                      <div className="h-[5px] overflow-hidden rounded-full bg-[var(--hc-dot-idle)]">
                        <div
                          className="h-full rounded-full bg-[var(--hc-ok)] transition-all duration-300"
                          style={{ width: `${devPct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* VIEW 5: FINAL CUT MONITOR */}
            {activeTab === "video" && (
              <div className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2">
                    <h3 className="text-[13px] font-semibold text-[var(--hc-text)]">
                      {L("成片放映厅", "Final Cut Monitor")}
                    </h3>
                    <span className="font-mono-code text-[11px] text-[var(--hc-text-3)]">BT.709 H.264</span>
                  </div>
                  <select
                    value={activeVideo?.relPath || ""}
                    onChange={(e) => setSelectedVideoRel(e.target.value)}
                    className="h-7 rounded-[7px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2 font-mono-code text-[11px] text-[var(--hc-text)] focus:border-[var(--hc-accent)] focus:outline-none"
                  >
                    {videos.length ? (
                      videos.map((v) => (
                        <option key={v.relPath} value={v.relPath}>
                          {v.name} ({v.sizeMb} MB)
                        </option>
                      ))
                    ) : (
                      <option value="">尚未压制 MP4 成片</option>
                    )}
                  </select>
                </div>

                {activeVideo ? (
                  <FrameReviewVideoPlayer
                    src={fileUrl(activeVideo.relPath)}
                    fps={project.film.fps}
                    relPath={activeVideo.relPath}
                    sizeMb={activeVideo.sizeMb}
                  />
                ) : (
                  <div className="flex aspect-video items-center justify-center rounded-[12px] border border-dashed border-[var(--hc-border-strong)] bg-[var(--hc-tray)] font-mono-code text-xs text-[var(--hc-text-3)]">
                    暂无可播放的 MP4 成片
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Lightbox */}
      <ModalDialog
        open={Boolean(lightboxStill)}
        onOpenChange={(open) => !open && setLightboxStill(null)}
        title={lightboxStill?.label || "静帧预览"}
        maxWidth="max-w-5xl"
      >
        {lightboxStill && (
          <img
            src={fileUrl(lightboxStill.relPath)}
            alt={lightboxStill.label}
            className="max-h-[78vh] w-full rounded-[10px] border border-[var(--hc-border)] bg-black object-contain"
          />
        )}
      </ModalDialog>
    </section>
  );
}
