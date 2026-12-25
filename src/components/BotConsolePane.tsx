import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  GitFork,
  ImagePlus,
  KeyRound,
  Network,
  Plus,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { marked } from "marked";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiJson } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { cn, fileUrl, fmtTime, STATUS_DOT_CLASS } from "../lib/utils";
import type {
  BotRosterItem,
  ConsoleEvent,
  DispatchRecord,
  ModelCatalogResponse,
  PromptImageInput,
  ThinkingLevel,
} from "../types";
import { FALLBACK_BUILTIN_PROVIDERS } from "./SubagentEndpointEditor";
import { Badge, Button, ModalDialog } from "./ui/primitives";

interface PendingImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  data: string; // raw base64 (no data URL header)
  previewUrl: string; // data URL for crisp immediate thumbnail
}

interface BotConsolePaneProps {
  activeBot: BotRosterItem | null;
  catalog: ModelCatalogResponse | null;
  events: ConsoleEvent[];
  onConfigureActiveBot: () => void;
  onQuickUpdateBotModel: (
    botId: string,
    patch: {
      provider?: string;
      modelId?: string;
      baseUrl?: string;
      mode?: "builtin" | "custom";
      api?: "openai-completions" | "anthropic-messages";
      thinkingLevel?: ThinkingLevel;
    },
  ) => Promise<boolean>;
  onSendPrompt: (text: string, images?: PromptImageInput[]) => Promise<void>;
  onAbort: () => Promise<void>;
  onFork: () => Promise<void>;
  onSwitchBranch: (branchId: string) => Promise<void>;
  onTestGuardrail: (testType: "path_violation" | "bare_blender" | "completion_gate") => Promise<void>;
}

const THINKING_SEGMENTS: { value: ThinkingLevel; zh: string; en: string }[] = [
  { value: "off", zh: "关", en: "Off" },
  { value: "low", zh: "低", en: "Low" },
  { value: "medium", zh: "中", en: "Med" },
  { value: "high", zh: "高", en: "High" },
  { value: "xhigh", zh: "极高", en: "Max" },
];

function thinkingShortLabel(level: ThinkingLevel | undefined, lang: "zh" | "en"): string {
  switch (level) {
    case "off":
      return lang === "zh" ? "关" : "Off";
    case "minimal":
    case "low":
      return lang === "zh" ? "低" : "Low";
    case "medium":
      return lang === "zh" ? "中" : "Med";
    case "high":
      return lang === "zh" ? "高" : "High";
    case "xhigh":
      return lang === "zh" ? "极高" : "Max";
    default:
      return lang === "zh" ? "中" : "Med";
  }
}

function getQuickPromptsForBot(botId: string, lang: "zh" | "en"): string[] {
  if (lang === "en") {
    switch (botId) {
      case "DIRECTOR":
        return [
          "Call list_crew to inspect all area QA checks and current blockers",
          "Dispatch builders to verify shell and door frame alignment",
          "Run doctor pipeline to verify Blender / FFmpeg / Python environment",
        ];
      case "LIGHT":
        return [
          "Audit HDRI azimuth, EXR dynamic range, and core/eye.json settings",
          "Run verify_gate to check LIGHT zero-GPU QA gate",
        ];
      case "SOUND":
        return [
          "Check audio/mix.wav loudness metrics and STFT spectrogram QA",
          "Inspect field recordings and foley assets in assets/audio/",
        ];
      case "CRITIC":
        return [
          "Compare review/reference/ photos vs latest renders and update SCOREBOARD.md",
          "Check latest renders for light leaks, floating geometry, or CG plastic look",
        ];
      default:
        return [
          "Inspect area build.py and latest core/check.py QA report",
          "Run verify_gate to confirm 0 FAIL completion gate for this area",
        ];
    }
  }
  switch (botId) {
    case "DIRECTOR":
      return [
        "先调用 list_crew 巡检当前各区体检状态与阻塞项",
        "向建景小组派活复核主体结构与门框对齐",
        "运行 doctor 管线核验 Blender / FFmpeg / Python 环境",
      ];
    case "LIGHT":
      return [
        "核查 HDRI 方位对齐、EXR 光比与 core/eye.json 参数",
        "运行 verify_gate 核查 LIGHT 零 GPU 体检门禁",
      ];
    case "SOUND":
      return [
        "核查 audio/mix.wav 响度指标与 STFT 频谱盲审状态",
        "检查 assets/audio/ 下的真实田野与脚步声素材",
      ];
    case "CRITIC":
      return [
        "对照 review/reference/ 真照与最新渲染帧更新 SCOREBOARD.md",
        "排查当前渲染帧中是否存在漏光、漂浮或 CG 塑料感",
      ];
    default:
      return [
        "检查所属区域的 build.py 与最近一次 check.py 体检报告",
        "运行 verify_gate 验证当前区域是否满足 0 FAIL 完工门禁",
      ];
  }
}

/** Compress large images client-side via Canvas to keep multimodal uploads fast & token-friendly. */
async function readImageFileToAttachment(file: File): Promise<PendingImageAttachment | null> {
  if (!file.type.startsWith("image/")) return null;
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

  // Small images (< 900 KB) keep exact original quality
  if (file.size <= 900 * 1024 && file.type !== "image/bmp") {
    const m = rawDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) return null;
    return {
      id: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name || "pasted-image.png",
      mimeType: m[1],
      data: m[2],
      previewUrl: rawDataUrl,
    };
  }

  // Downscale large images to max 1600px JPEG
  try {
    const imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = rawDataUrl;
    });
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(imgEl.width || 1, imgEl.height || 1));
    const w = Math.max(1, Math.round(imgEl.width * scale));
    const h = Math.max(1, Math.round(imgEl.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(imgEl, 0, 0, w, h);
      const outUrl = canvas.toDataURL("image/jpeg", 0.86);
      const m = outUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (m) {
        return {
          id: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name || "pasted-image.jpg",
          mimeType: m[1],
          data: m[2],
          previewUrl: outUrl,
        };
      }
    }
  } catch {
    // fallback to raw
  }

  const m = rawDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!m) return null;
  return {
    id: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: file.name || "pasted-image.png",
    mimeType: m[1],
    data: m[2],
    previewUrl: rawDataUrl,
  };
}

/** Single-line quiet monospace trace row */
function InlineTraceRow({ ev }: { ev: ConsoleEvent }) {
  const [open, setOpen] = useState(false);
  const isToolStart = ev.kind === "tool_start";
  const isToolEnd = ev.kind === "tool_end";

  const previewLine = useMemo(() => {
    const clean = (ev.body || "").replace(/\s+/g, " ").trim();
    return clean.length > 78 ? `${clean.slice(0, 78)}…` : clean;
  }, [ev.body]);

  return (
    <div className="py-[1px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="group flex w-full items-center gap-2 rounded-[4px] px-1.5 py-0.5 text-left transition-colors hover:bg-[#151413] cursor-pointer"
      >
        {open ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[#5d5a55]" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[#5d5a55] group-hover:text-[#9c9891]" />
        )}
        <span
          className={cn(
            "font-mono-code text-[10px] shrink-0",
            isToolStart ? "text-[#d89b60]" : isToolEnd ? "text-[#63b97f]" : "text-[#6d6a65]",
          )}
        >
          {isToolStart ? "▸" : isToolEnd ? "✓" : "·"}
        </span>
        <span className="shrink-0 font-mono-code text-[11px] text-[#a9a59e]">{ev.title}</span>
        {!open && previewLine && (
          <span className="min-w-0 flex-1 truncate font-mono-code text-[10px] text-[#66635e]">
            {previewLine}
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono-code text-[9.5px] text-[#524f4b]">
          {fmtTime(ev.ts)}
        </span>
      </button>

      {open && (
        <pre className="ml-4 mt-1 max-h-56 overflow-y-auto border-l border-[#292625] bg-[#111010] px-3 py-2 font-mono-code text-[10.5px] leading-relaxed whitespace-pre-wrap break-words text-[#9c9891]">
          {ev.body}
        </pre>
      )}
    </div>
  );
}

/**
 * Cursor / Claude Code / OpenCode style grouped trace summary:
 * Collapses consecutive tool/system rows into one calm disclosure pill to keep the conversation readable.
 */
function TraceGroupBlock({ items }: { items: ConsoleEvent[] }) {
  const { L } = useI18n();
  const [expanded, setExpanded] = useState(false);

  if (items.length === 1) {
    return <InlineTraceRow ev={items[0]} />;
  }

  const toolCount = items.filter((e) => e.kind === "tool_end" || e.kind === "tool_start").length;
  const lastTs = items[items.length - 1]?.ts;
  const label =
    toolCount > 0
      ? L(`执行过程 · ${items.length} 条工具与状态追踪`, `Execution · ${items.length} tool & trace events`)
      : L(`系统状态 · ${items.length} 条记录`, `System · ${items.length} events`);

  return (
    <div className="my-0.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="group inline-flex max-w-full items-center gap-2 rounded-[5px] border border-[#22201f] bg-[#121111] px-2.5 py-1 text-left transition-colors hover:border-[#33302d] hover:bg-[#161514] cursor-pointer"
      >
        {expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[#78746e]" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[#78746e] group-hover:text-[#d89b60]" />
        )}
        <span className="font-mono-code text-[10.5px] text-[#9c9891] group-hover:text-[#dcd9d3]">
          {label}
        </span>
        <span className="font-mono-code text-[9.5px] text-[#5a5753]">{fmtTime(lastTs)}</span>
      </button>

      {expanded && (
        <div className="ml-2 mt-1 space-y-0.5 border-l border-[#242221] pl-2">
          {items.map((ev) => (
            <InlineTraceRow key={ev.id} ev={ev} />
          ))}
        </div>
      )}
    </div>
  );
}

/** OpenCode-style Left-Rule Dispatch Block */
function DispatchEventBlock({ ev }: { ev: ConsoleEvent }) {
  const [expanded, setExpanded] = useState(false);
  const [fullLog, setFullLog] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);

  const meta = (ev.meta || {}) as Record<string, any>;
  const dispatchId = typeof meta.dispatchId === "string" ? meta.dispatchId : "";
  const targetName = String(meta.botName || meta.botId || "子 Bot");
  const targetId = String(meta.botId || "");
  const isRunning = meta.status === "running" && meta.async === true;
  const gateOk = meta.gateOk === true;
  const attempts = typeof meta.attempts === "number" ? meta.attempts : null;
  const maxReworkRounds = typeof meta.maxReworkRounds === "number" ? meta.maxReworkRounds : null;
  const truncated = meta.truncated === true;
  const firstLine = typeof meta.firstLine === "string" ? meta.firstLine : "";
  const guardrailBlocks = typeof meta.guardrailBlocks === "number" ? meta.guardrailBlocks : 0;
  const costUsd = typeof meta.costUsd === "number" ? meta.costUsd : null;

  const handleLoadFull = async () => {
    if (!dispatchId || loadingFull) return;
    setLoadingFull(true);
    try {
      const res = await apiJson<{ ok: boolean; dispatch?: DispatchRecord }>(
        `/api/dispatches/${encodeURIComponent(dispatchId)}`,
      );
      if (res.ok && res.dispatch) {
        setFullLog(res.dispatch.fullOutput);
        setExpanded(true);
      }
    } finally {
      setLoadingFull(false);
    }
  };

  return (
    <div className="rounded-[5px] border border-[#242221] border-l-2 border-l-[#d89b60] bg-[#121111] px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Network className="h-3.5 w-3.5 text-[#d89b60]" />
          <span className="font-medium text-[#eceae6]">{ev.title}</span>
          <Badge variant="accent" className="font-mono-code">
            {targetName}
            {targetId ? `:${targetId}` : ""}
          </Badge>
          {attempts !== null && (
            <Badge className="font-mono-code">
              r{attempts}/{maxReworkRounds ?? attempts}
            </Badge>
          )}
          {!isRunning && (
            <Badge variant={gateOk ? "ok" : "fail"} className="font-mono-code">
              {gateOk ? "GATE PASS" : `GATE ${meta.gateCode || "REJECTED"}`}
            </Badge>
          )}
          {isRunning && (
            <Badge variant="accent" className="font-mono-code">
              RUNNING
            </Badge>
          )}
          {guardrailBlocks > 0 && (
            <Badge
              variant="warn"
              className="font-mono-code"
              title={`本次派活期间安全围栏自动防护 ${guardrailBlocks} 次（防护正常生效，不代表任务故障）`}
            >
              FENCED×{guardrailBlocks}
            </Badge>
          )}
          {costUsd !== null && costUsd > 0 && (
            <Badge className="font-mono-code">${costUsd.toFixed(4)}</Badge>
          )}
        </div>
        <span className="font-mono-code text-[10px] text-[#5e5b56]">{fmtTime(ev.ts)}</span>
      </div>

      {firstLine && (
        <div className="mt-1.5 border-l border-[#2e2b29] pl-2.5 text-[12px] leading-snug text-[#d6d3cd]">
          {firstLine}
        </div>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 font-mono-code text-[10.5px] text-[#8a867f] transition-colors hover:text-[#eceae6] cursor-pointer"
        >
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {expanded ? "收起输出" : "查看派活详情"}
        </button>
        {truncated && dispatchId && !fullLog && (
          <button
            type="button"
            onClick={handleLoadFull}
            disabled={loadingFull}
            className="inline-flex items-center gap-1 font-mono-code text-[10.5px] text-[#d89b60] hover:underline cursor-pointer"
          >
            <FileText className="h-3 w-3" />
            {loadingFull ? "读取中..." : "按需加载完整日志"}
          </button>
        )}
      </div>

      {expanded && (
        <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-[4px] border border-[#232120] bg-[#0b0a0a] p-2.5 font-mono-code text-[10.5px] leading-relaxed text-[#a9a59e]">
          {fullLog ?? ev.body}
        </pre>
      )}
    </div>
  );
}

/** Primary Editorial Message Renderer */
function StreamEntry({
  ev,
  onPreviewImage,
}: {
  ev: ConsoleEvent;
  onPreviewImage: (src: string, title: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const html = useMemo(() => {
    if (ev.kind === "assistant") {
      return marked.parse(ev.body, { async: false }) as string;
    }
    return null;
  }, [ev.kind, ev.body]);

  if (ev.kind === "dispatch") return <DispatchEventBlock ev={ev} />;

  if (ev.kind === "user") {
    const attachedImages = Array.isArray((ev.meta as any)?.images)
      ? ((ev.meta as any).images as { name?: string; relPath?: string; mimeType?: string }[])
      : [];
    return (
      <div className="rounded-r-[5px] border-l-2 border-[#d89b60] bg-[#151413] px-3.5 py-2.5">
        <div className="mb-1 flex items-center justify-between font-mono-code text-[10px] text-[#78746e]">
          <span className="text-[#d89b60]">USER</span>
          <span>{fmtTime(ev.ts)}</span>
        </div>
        {attachedImages.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {attachedImages.map((img, idx) =>
              img.relPath ? (
                <button
                  key={`${img.relPath}_${idx}`}
                  type="button"
                  onClick={() => onPreviewImage(fileUrl(img.relPath!), img.name || "附带图片")}
                  title={img.name || "点击查看大图"}
                  className="group relative h-14 w-14 overflow-hidden rounded-[5px] border border-[#2d2a28] bg-[#0d0c0c] transition-colors hover:border-[#d89b60] cursor-pointer"
                >
                  <img
                    src={fileUrl(img.relPath)}
                    alt={img.name || "attachment"}
                    className="h-full w-full object-cover"
                  />
                </button>
              ) : (
                <span
                  key={`img_tag_${idx}`}
                  className="inline-flex items-center gap-1 rounded-[4px] border border-[#2d2a28] bg-[#1a1817] px-2 py-1 font-mono-code text-[10px] text-[#c7c3bc]"
                >
                  <ImagePlus className="h-3 w-3 text-[#d89b60]" />
                  {img.name || `图片 ${idx + 1}`}
                </span>
              ),
            )}
          </div>
        )}
        <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[#f0eee9]">
          {ev.body}
        </div>
      </div>
    );
  }

  if (ev.kind === "assistant" && html) {
    return (
      <div className="group px-1 py-1.5">
        <div className="mb-1 flex items-center justify-between gap-2 font-mono-code text-[10.5px]">
          <span className="font-medium text-[#9c9891]">{ev.title}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(ev.body);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
              className="inline-flex items-center gap-1 text-[10px] text-[#78746e] opacity-0 transition-opacity hover:text-[#eceae6] group-hover:opacity-100 cursor-pointer"
            >
              {copied ? <Check className="h-2.5 w-2.5 text-[#63b97f]" /> : <Copy className="h-2.5 w-2.5" />}
              {copied ? "copied" : "copy"}
            </button>
            <span className="text-[10px] text-[#524f4b]">{fmtTime(ev.ts)}</span>
          </div>
        </div>
        <div className="md-prose" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    );
  }

  const isBlocked = ev.kind === "guardrail_blocked" || ev.kind === "error";
  const isGatePass =
    ev.kind === "gate_result" && !ev.title.includes("REJECTED") && !ev.body.includes("打回");

  return (
    <div
      className={cn(
        "rounded-r-[4px] border border-l-2 px-3.5 py-2.5",
        isBlocked
          ? "border-[#d66560]/20 border-l-[#d66560] bg-[#d66560]/[0.055]"
          : isGatePass
            ? "border-[#63b97f]/20 border-l-[#63b97f] bg-[#63b97f]/[0.05]"
            : "border-[#d49e54]/20 border-l-[#d49e54] bg-[#d49e54]/[0.055]",
      )}
    >
      <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px]">
        <div className="flex items-center gap-1.5 font-medium text-[#eceae6]">
          {isBlocked ? (
            <ShieldAlert className="h-3.5 w-3.5 text-[#e07d78]" />
          ) : (
            <ShieldCheck
              className={cn("h-3.5 w-3.5", isGatePass ? "text-[#77c991]" : "text-[#dfb16f]")}
            />
          )}
          <span className="font-mono-code text-[11.5px]">{ev.title}</span>
        </div>
        <span className="font-mono-code text-[10px] text-[#66635e]">{fmtTime(ev.ts)}</span>
      </div>
      <pre className="m-0 whitespace-pre-wrap break-words font-mono-code text-[11px] leading-relaxed text-[#c7c3bc]">
        {ev.body}
      </pre>
    </div>
  );
}

export function BotConsolePane({
  activeBot,
  catalog,
  events,
  onConfigureActiveBot,
  onQuickUpdateBotModel,
  onSendPrompt,
  onAbort,
  onFork,
  onSwitchBranch,
  onTestGuardrail,
}: BotConsolePaneProps) {
  const { lang, L, botDisplayName } = useI18n();
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<PendingImageAttachment[]>([]);
  const [draggingOver, setDraggingOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [modelPopoverOpen, setModelPopoverOpen] = useState(false);
  const [guardrailMenuOpen, setGuardrailMenuOpen] = useState(false);
  const [updatingModel, setUpdatingModel] = useState(false);
  const [previewImg, setPreviewImg] = useState<{ src: string; title: string } | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const guardrailRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [events.length, activeBot?.role.id]);

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!modelPopoverOpen && !guardrailMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modelPopoverOpen && popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setModelPopoverOpen(false);
      }
      if (guardrailMenuOpen && guardrailRef.current && !guardrailRef.current.contains(e.target as Node)) {
        setGuardrailMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModelPopoverOpen(false);
        setGuardrailMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [modelPopoverOpen, guardrailMenuOpen]);

  // Collapse consecutive low-level trace events for clean signal-to-noise ratio
  const groupedStream = useMemo(() => {
    const blocks: (
      | { type: "single"; ev: ConsoleEvent }
      | { type: "traces"; id: string; items: ConsoleEvent[] }
    )[] = [];
    for (const ev of events) {
      const isTrace = ev.kind === "tool_start" || ev.kind === "tool_end" || ev.kind === "system";
      if (isTrace) {
        const last = blocks[blocks.length - 1];
        if (last && last.type === "traces") {
          last.items.push(ev);
        } else {
          blocks.push({ type: "traces", id: ev.id, items: [ev] });
        }
      } else {
        blocks.push({ type: "single", ev });
      }
    }
    return blocks;
  }, [events]);

  // Build curated quick-switch model list for the composer popover (current provider + other ready providers)
  const quickModelGroups = useMemo(() => {
    const currentProv = activeBot?.botConfig.provider || "stepfun";
    const profiles = catalog?.profiles || [];
    const builtins =
      catalog?.builtinProviders && catalog.builtinProviders.length > 0
        ? catalog.builtinProviders
        : FALLBACK_BUILTIN_PROVIDERS;

    const groups: {
      providerId: string;
      providerLabel: string;
      baseUrl: string;
      mode: "builtin" | "custom";
      api?: "openai-completions" | "anthropic-messages";
      hasKey: boolean;
      models: string[];
    }[] = [];

    const addGroup = (pid: string) => {
      if (groups.some((g) => g.providerId === pid)) return;
      const prof = profiles.find((p) => p.id === pid);
      const built = builtins.find((p) => p.id === pid);
      const modelSet = new Set<string>();
      if (pid === currentProv && activeBot?.botConfig.modelId) {
        modelSet.add(activeBot.botConfig.modelId);
      }
      for (const m of prof?.models || []) modelSet.add(m);
      for (const m of (built?.models || []).slice(0, 6)) modelSet.add(m);
      const models = Array.from(modelSet).slice(0, 10);
      if (models.length === 0) return;
      groups.push({
        providerId: pid,
        providerLabel: prof?.label || built?.label || pid,
        baseUrl: prof?.baseUrl || built?.baseUrl || "",
        mode: prof?.mode || (built ? "builtin" : "custom"),
        api: prof?.api || built?.api,
        hasKey: Boolean(prof?.hasKey || built?.hasKey || (pid === currentProv && activeBot?.botConfig.hasKey)),
        models,
      });
    };

    // 1. Current Subagent's provider first
    addGroup(currentProv);
    // 2. Other providers that already have a valid key / Ollama
    for (const p of profiles) {
      if (p.hasKey) addGroup(p.id);
    }
    for (const b of builtins) {
      if (b.hasKey) addGroup(b.id);
    }
    return groups;
  }, [activeBot, catalog]);

  const addFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (arr.length === 0) return;
    const loaded = await Promise.all(arr.slice(0, 8).map(readImageFileToAttachment));
    const valid = loaded.filter((x): x is PendingImageAttachment => Boolean(x));
    if (valid.length > 0) {
      setAttachments((prev) => [...prev, ...valid].slice(0, 8));
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgFiles = items
      .filter((it) => it.type.startsWith("image/"))
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (imgFiles.length > 0) {
      e.preventDefault();
      void addFiles(imgFiles);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingOver(false);
    if (e.dataTransfer?.files?.length) {
      void addFiles(e.dataTransfer.files);
    }
  };

  const handleSend = async () => {
    const txt = input.trim();
    if ((!txt && attachments.length === 0) || sending) return;
    const payloadImages: PromptImageInput[] = attachments.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      data: a.data,
    }));
    setInput("");
    setAttachments([]);
    setSending(true);
    try {
      await onSendPrompt(txt, payloadImages.length > 0 ? payloadImages : undefined);
    } finally {
      setSending(false);
    }
  };

  const handleSelectQuickModel = async (
    providerId: string,
    modelId: string,
    baseUrl: string,
    mode: "builtin" | "custom",
    api?: "openai-completions" | "anthropic-messages",
  ) => {
    if (!activeBot || updatingModel) return;
    setUpdatingModel(true);
    try {
      await onQuickUpdateBotModel(activeBot.role.id, {
        provider: providerId,
        modelId,
        baseUrl,
        mode,
        api,
      });
    } finally {
      setUpdatingModel(false);
    }
  };

  const handleSelectThinking = async (level: ThinkingLevel) => {
    if (!activeBot || updatingModel) return;
    setUpdatingModel(true);
    try {
      await onQuickUpdateBotModel(activeBot.role.id, { thinkingLevel: level });
    } finally {
      setUpdatingModel(false);
    }
  };

  const quickPrompts = getQuickPromptsForBot(activeBot?.role.id || "DIRECTOR", lang);
  const showQuickPrompts = events.filter((e) => e.kind === "user").length === 0;
  const activeThinking = activeBot?.botConfig.thinkingLevel || "medium";
  const activeModelId = activeBot?.botConfig.modelId || "step-5";
  const activeProviderId = activeBot?.botConfig.provider || "stepfun";
  const activeBotDisplayName = activeBot
    ? botDisplayName(activeBot.role.id, activeBot.role.name)
    : L("总控导演", "Director");

  return (
    <main className="flex h-full min-h-0 flex-col bg-[#0d0c0c]">
      {/* Single Clean 38px Session Header (no extra stacked guardrail chrome bar!) */}
      <div className="flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-[#22201f] bg-[#100f0f] px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              activeBot ? STATUS_DOT_CLASS[activeBot.status] : "bg-[#524f4b]",
            )}
          />
          <span className="truncate text-[13px] font-medium text-[#eceae6]">
            {activeBotDisplayName}
          </span>
          <span className="hidden font-mono-code text-[10.5px] text-[#66635e] sm:inline">
            {activeBot?.role.id || "DIRECTOR"}
          </span>
          {activeBot && !activeBot.botConfig.hasKey && (
            <button
              type="button"
              onClick={onConfigureActiveBot}
              title={L("点击为当前 Subagent 配置 API 密钥或切换模型", "Configure API Key or model for this agent")}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[#d49e54]/35 bg-[#d49e54]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#dfb16f] hover:bg-[#d49e54]/20 cursor-pointer"
            >
              <KeyRound className="h-2.5 w-2.5" />
              {L("未配密钥", "No API Key")}
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <select
            value={activeBot?.activeBranchId || "main"}
            onChange={(e) => onSwitchBranch(e.target.value)}
            title={L("Pi 会话树分支", "Pi Session Tree Branch")}
            className="h-6 rounded-[4px] border border-[#262423] bg-[#151413] px-2 font-mono-code text-[10.5px] text-[#b8b4ad] focus:border-[#423e3b] focus:outline-none"
          >
            {(activeBot?.branches || []).map((br) => (
              <option key={br.id} value={br.id} className="bg-[#151413]">
                {br.label} ({br.eventCount})
              </option>
            ))}
          </select>

          <Button size="xs" variant="ghost" onClick={onFork} title={L("无损分叉当前会话树", "Fork current session branch")}>
            <GitFork className="h-3 w-3" />
            <span className="hidden font-mono-code sm:inline">/fork</span>
          </Button>

          {/* Compact Guardrail Diagnostics Popover (replaces permanent 28px debug strip) */}
          <div ref={guardrailRef} className="relative">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setGuardrailMenuOpen((v) => !v)}
              title={L("运行零成本围栏与完工门禁自测", "Run zero-cost guardrail & gate self-tests")}
            >
              <Shield className="h-3 w-3" />
              <span className="hidden xl:inline">{L("围栏", "Guards")}</span>
            </Button>
            {guardrailMenuOpen && (
              <div className="absolute right-0 top-full z-40 mt-1 w-48 rounded-[6px] border border-[#2d2a28] bg-[#161514] p-1 shadow-[0_12px_32px_rgba(0,0,0,0.7)]">
                <div className="px-2 py-1 font-mono-code text-[9.5px] text-[#6d6a65]">
                  GUARDRAIL HOOKS
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setGuardrailMenuOpen(false);
                    void onTestGuardrail("path_violation");
                  }}
                  className="flex w-full items-center gap-2 rounded-[4px] px-2 py-1.5 text-left text-[11.5px] text-[#d6d3cd] hover:bg-[#22201f] hover:text-[#e07d78] cursor-pointer"
                >
                  <ShieldAlert className="h-3 w-3 shrink-0 text-[#e07d78]" />
                  {L("测写路径围栏", "Test Path Fence")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGuardrailMenuOpen(false);
                    void onTestGuardrail("bare_blender");
                  }}
                  className="flex w-full items-center gap-2 rounded-[4px] px-2 py-1.5 text-left text-[11.5px] text-[#d6d3cd] hover:bg-[#22201f] hover:text-[#dfb16f] cursor-pointer"
                >
                  <Shield className="h-3 w-3 shrink-0 text-[#dfb16f]" />
                  {L("测 q.py 命令围栏", "Test Command Fence")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGuardrailMenuOpen(false);
                    void onTestGuardrail("completion_gate");
                  }}
                  className="flex w-full items-center gap-2 rounded-[4px] px-2 py-1.5 text-left text-[11.5px] text-[#d6d3cd] hover:bg-[#22201f] hover:text-[#77c991] cursor-pointer"
                >
                  <ShieldCheck className="h-3 w-3 shrink-0 text-[#77c991]" />
                  {L("验完工门禁", "Verify Completion Gate")}
                </button>
              </div>
            )}
          </div>

          <Button size="xs" variant="secondary" onClick={onConfigureActiveBot} title={L("打开当前 Subagent 完整配置", "Open full Subagent settings")}>
            <SlidersHorizontal className="h-3 w-3" />
            <span className="hidden sm:inline">{L("配置", "Config")}</span>
          </Button>
        </div>
      </div>

      {/* Airy Editorial Console Stream */}
      <section className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3.5">
        {groupedStream.map((block) =>
          block.type === "traces" ? (
            <TraceGroupBlock key={block.id} items={block.items} />
          ) : (
            <StreamEntry
              key={block.ev.id}
              ev={block.ev}
              onPreviewImage={(src, title) => setPreviewImg({ src, title })}
            />
          ),
        )}
        <div ref={bottomRef} />
      </section>

      {/* Multimodal Prompt Composer with Image Thumbnail Strip + Inline Model/Thinking Popover */}
      <footer className="shrink-0 bg-[#0d0c0c] px-3.5 pb-3 pt-1.5">
        {showQuickPrompts && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {quickPrompts.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setInput(q)}
                className="max-w-full truncate rounded-[5px] border border-[#232120] bg-[#131211] px-2.5 py-1 text-[11px] text-[#8a867f] transition-colors hover:border-[#3a3634] hover:bg-[#191817] hover:text-[#eceae6] cursor-pointer"
              >
                {q}
              </button>
            ))}
          </div>
        )}

        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!draggingOver) setDraggingOver(true);
          }}
          onDragLeave={() => setDraggingOver(false)}
          onDrop={handleDrop}
          className={cn(
            "relative rounded-[10px] border bg-[#141312] transition-colors",
            draggingOver
              ? "border-[#d89b60] bg-[#1b1815]"
              : "border-[#2a2725] focus-within:border-[#494440]",
          )}
        >
          {/* Hidden file picker for image uploads */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void addFiles(e.target.files);
              }
              e.target.value = "";
            }}
          />

          {/* Image Attachment Strip (Image 3 style: rounded thumbnails with circular × badges) */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-[#211f1e] px-3 pt-2.5 pb-2">
              {attachments.map((att) => (
                <div key={att.id} className="group relative h-[52px] w-[52px] shrink-0">
                  <button
                    type="button"
                    onClick={() => setPreviewImg({ src: att.previewUrl, title: att.name })}
                    className="h-full w-full overflow-hidden rounded-[7px] border border-[#33302d] bg-[#0b0a0a] cursor-pointer"
                    title={att.name}
                  >
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="h-full w-full object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    aria-label={`移除 ${att.name}`}
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                    className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-[#363331] bg-[#1e1c1b] text-[#d6d3cd] shadow-sm transition-colors hover:bg-[#d66560] hover:text-white cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
              {attachments.length < 8 && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="继续添加图片"
                  className="flex h-[52px] w-[52px] items-center justify-center rounded-[7px] border border-dashed border-[#2f2c2a] text-[#78746e] transition-colors hover:border-[#494440] hover:text-[#eceae6] cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                </button>
              )}
            </div>
          )}

          {/* Prompt Textarea */}
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={L(
              `向 ${activeBotDisplayName} 发送指令（支持 Ctrl+V 粘贴或拖入图片）...`,
              `Message ${activeBotDisplayName} (paste or drop reference images)...`,
            )}
            className="block max-h-36 w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1.5 text-[13px] leading-relaxed text-[#eceae6] placeholder:text-[#5e5b56] focus:outline-none"
          />

          {/* Bottom Composer Action Bar (Image 2 + Image 3 unified toolbar) */}
          <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
            {/* Left: + Attach Image + Interactive Model & Thinking Popover Pill */}
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={L(
                  "上传图片（支持 PNG/JPG/WebP，也支持 Ctrl+V 粘贴或拖入）",
                  "Attach images (PNG/JPG/WebP, or paste/drag-and-drop)",
                )}
                aria-label={L("上传图片", "Attach images")}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#9c9891] transition-colors hover:bg-[#22201f] hover:text-[#eceae6] cursor-pointer"
              >
                <Plus className="h-4 w-4" />
              </button>

              {/* Inline Subagent Model & Thinking Strength Selector Popover (Image 2) */}
              <div ref={popoverRef} className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => setModelPopoverOpen((v) => !v)}
                  title={L(
                    "点击切换当前 Subagent 模型、思考强度或供应商密钥",
                    "Switch model, thinking effort, or provider API key for this agent",
                  )}
                  className={cn(
                    "inline-flex h-7 max-w-[260px] items-center gap-1.5 rounded-[7px] border px-2.5 text-[11.5px] transition-colors cursor-pointer",
                    modelPopoverOpen
                      ? "border-[#d89b60]/55 bg-[#22201f] text-[#f2f0ec]"
                      : "border-transparent bg-transparent text-[#c7c3bc] hover:border-[#2a2725] hover:bg-[#1c1b1a] hover:text-[#eceae6]",
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      activeBot?.botConfig.hasKey ? "bg-[#63b97f]" : "bg-[#dfb16f]",
                    )}
                  />
                  <Sparkles className="h-3 w-3 shrink-0 text-[#d89b60]" />
                  <span className="truncate font-medium">{activeModelId}</span>
                  <span className="shrink-0 text-[10.5px] text-[#8a867f]">
                    {thinkingShortLabel(activeThinking, lang)}
                  </span>
                  <ChevronDown
                    className={cn(
                      "h-3 w-3 shrink-0 text-[#78746e] transition-transform",
                      modelPopoverOpen && "rotate-180",
                    )}
                  />
                </button>

                {/* Upward Floating Popover (Image 2 architecture in Warm Obsidian) */}
                {modelPopoverOpen && activeBot && (
                  <div className="absolute bottom-full left-0 z-50 mb-2 w-[310px] overflow-hidden rounded-[10px] border border-[#2f2c2a] bg-[#161514] shadow-[0_20px_50px_rgba(0,0,0,0.82)]">
                    {/* Model List Section */}
                    <div className="max-h-[260px] overflow-y-auto p-2">
                      <div className="mb-1 flex items-center justify-between px-2 py-0.5 text-[10.5px] text-[#78746e]">
                        <span>
                          {L("模型", "Models")} · {activeBotDisplayName}
                        </span>
                        <span className="font-mono-code text-[9.5px] text-[#66635e]">
                          {activeProviderId}
                        </span>
                      </div>

                      <div className="space-y-2">
                        {quickModelGroups.map((group) => (
                          <div key={group.providerId} className="space-y-0.5">
                            {quickModelGroups.length > 1 && (
                              <div className="flex items-center justify-between px-2 pt-1 font-mono-code text-[9.5px] text-[#6d6a65]">
                                <span>{group.providerLabel}</span>
                                <span className={group.hasKey ? "text-[#77c991]" : "text-[#dfb16f]"}>
                                  {group.hasKey ? L("就绪", "Ready") : L("未配密钥", "No Key")}
                                </span>
                              </div>
                            )}
                            {group.models.map((mId) => {
                              const selected =
                                activeProviderId === group.providerId && activeModelId === mId;
                              return (
                                <button
                                  key={`${group.providerId}/${mId}`}
                                  type="button"
                                  disabled={updatingModel}
                                  onClick={() =>
                                    void handleSelectQuickModel(
                                      group.providerId,
                                      mId,
                                      group.baseUrl,
                                      group.mode,
                                      group.api,
                                    )
                                  }
                                  className={cn(
                                    "flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left transition-colors cursor-pointer",
                                    selected
                                      ? "bg-[#252321] text-[#f5f3ef]"
                                      : "text-[#c7c3bc] hover:bg-[#1e1c1b] hover:text-[#eceae6]",
                                  )}
                                >
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span className="truncate font-mono-code text-[12px]">
                                      {mId}
                                    </span>
                                    <span className="shrink-0 rounded-[3px] border border-[#2d2a28] bg-[#121111] px-1 py-[1px] text-[9px] text-[#8a867f]">
                                      {L("支持图片", "Vision")}
                                    </span>
                                  </div>
                                  {selected && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[#d89b60]" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Switch Provider / API Key Entry Row (matching Image 2) */}
                    <div className="border-t border-[#242221] p-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setModelPopoverOpen(false);
                          onConfigureActiveBot();
                        }}
                        className="flex w-full items-center justify-between rounded-[6px] px-2.5 py-2 text-left text-[12px] text-[#dcd9d3] transition-colors hover:bg-[#22201f] cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <KeyRound className="h-3.5 w-3.5 text-[#d89b60]" />
                          <span>{L("切换供应商 / API Key", "Switch Provider / API Key")}</span>
                          <span className="rounded-[3px] border border-[#322f2d] bg-[#121111] px-1 py-[1px] font-mono-code text-[9.5px] text-[#9c9891]">
                            API
                          </span>
                        </div>
                        <ChevronRight className="h-3.5 w-3.5 text-[#78746e]" />
                      </button>
                    </div>

                    {/* Thinking Strength Segmented Control (matching Image 2) */}
                    <div className="border-t border-[#242221] px-3 py-2.5">
                      <div className="mb-1.5 text-[10.5px] text-[#8a867f]">
                        {L("思考强度", "Thinking Effort")}
                      </div>
                      <div className="grid grid-cols-5 gap-0.5 rounded-[6px] border border-[#262423] bg-[#0e0d0d] p-0.5">
                        {THINKING_SEGMENTS.map((seg) => {
                          const selected =
                            activeThinking === seg.value ||
                            (activeThinking === "minimal" && seg.value === "low");
                          return (
                            <button
                              key={seg.value}
                              type="button"
                              disabled={updatingModel}
                              onClick={() => void handleSelectThinking(seg.value)}
                              className={cn(
                                "rounded-[4px] py-1 text-center text-[11px] font-medium transition-colors cursor-pointer",
                                selected
                                  ? "bg-[#262422] text-[#f2f0ec] shadow-sm"
                                  : "text-[#7c7872] hover:text-[#d6d3cd]",
                              )}
                            >
                              {L(seg.zh, seg.en)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Right: Abort + Crisp Send Button (Image 2 + Image 3 style) */}
            <div className="flex shrink-0 items-center gap-1.5">
              {activeBot?.status === "working" && (
                <Button variant="danger" size="xs" onClick={onAbort} title={L("中止当前运行", "Abort current run")}>
                  <Square className="h-2.5 w-2.5 fill-current" />
                  {L("中止", "Abort")}
                </Button>
              )}
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={sending || (!input.trim() && attachments.length === 0)}
                title={L("发送指令 (Enter)", "Send (Enter)")}
                aria-label={L("发送", "Send")}
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer",
                  !sending && (input.trim() || attachments.length > 0)
                    ? "bg-[#eceae6] text-[#111010] hover:bg-white"
                    : "bg-[#22201f] text-[#5a5753] cursor-not-allowed",
                )}
              >
                <ArrowUp className="h-3.5 w-3.5 stroke-[2.25]" />
              </button>
            </div>
          </div>
        </div>
      </footer>

      {/* Image Preview Lightbox */}
      <ModalDialog
        open={Boolean(previewImg)}
        onOpenChange={(open) => !open && setPreviewImg(null)}
        title={previewImg?.title || "图片预览"}
        maxWidth="max-w-4xl"
      >
        {previewImg && (
          <div className="flex justify-center">
            <img
              src={previewImg.src}
              alt={previewImg.title}
              className="max-h-[72vh] rounded-[6px] border border-[#2a2725] object-contain"
            />
          </div>
        )}
      </ModalDialog>
    </main>
  );
}
