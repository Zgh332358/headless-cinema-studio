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
  data: string;
  previewUrl: string;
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

async function readImageFileToAttachment(file: File): Promise<PendingImageAttachment | null> {
  if (!file.type.startsWith("image/")) return null;
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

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

/** Quiet single-line monospace trace row */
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
        className="group flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--hc-hover)] cursor-pointer"
      >
        {open ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--hc-text-3)]" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--hc-text-3)] group-hover:text-[var(--hc-text-2)]" />
        )}
        <span
          className={cn(
            "shrink-0 font-mono-code text-[10px]",
            isToolStart
              ? "text-[var(--hc-accent)]"
              : isToolEnd
                ? "text-[var(--hc-ok)]"
                : "text-[var(--hc-text-3)]",
          )}
        >
          {isToolStart ? "▸" : isToolEnd ? "✓" : "·"}
        </span>
        <span className="shrink-0 font-mono-code text-[11px] text-[var(--hc-text-2)]">{ev.title}</span>
        {!open && previewLine && (
          <span className="min-w-0 flex-1 truncate font-mono-code text-[10px] text-[var(--hc-text-3)]">
            {previewLine}
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono-code text-[9.5px] text-[var(--hc-text-3)]">
          {fmtTime(ev.ts)}
        </span>
      </button>

      {open && (
        <pre className="ml-4 mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-[8px] border border-[var(--hc-border)] bg-[var(--hc-code-bg)] px-3 py-2 font-mono-code text-[10.5px] leading-relaxed text-[var(--hc-text-2)]">
          {ev.body}
        </pre>
      )}
    </div>
  );
}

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
        className="group inline-flex max-w-full items-center gap-2 rounded-[8px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-2.5 py-1 text-left transition-colors hover:border-[var(--hc-border-strong)] hover:bg-[var(--hc-hover)] cursor-pointer"
      >
        {expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--hc-text-3)]" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--hc-text-3)] group-hover:text-[var(--hc-accent)]" />
        )}
        <span className="font-mono-code text-[10.5px] text-[var(--hc-text-2)] group-hover:text-[var(--hc-text)]">
          {label}
        </span>
        <span className="font-mono-code text-[9.5px] text-[var(--hc-text-3)]">{fmtTime(lastTs)}</span>
      </button>

      {expanded && (
        <div className="ml-2.5 mt-1 space-y-0.5 border-l border-[var(--hc-tree-line)] pl-2.5">
          {items.map((ev) => (
            <InlineTraceRow key={ev.id} ev={ev} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Crisp Card-Style A2A Dispatch Block */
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
    <div className="rounded-[11px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-3 shadow-[var(--hc-card-shadow)]">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Network className="h-3.5 w-3.5 text-[var(--hc-accent)]" />
          <span className="font-semibold text-[var(--hc-text)]">{ev.title}</span>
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
              title={`本次派活期间安全围栏自动防护 ${guardrailBlocks} 次`}
            >
              FENCED×{guardrailBlocks}
            </Badge>
          )}
          {costUsd !== null && costUsd > 0 && (
            <Badge className="font-mono-code">${costUsd.toFixed(4)}</Badge>
          )}
        </div>
        <span className="font-mono-code text-[10px] text-[var(--hc-text-3)]">{fmtTime(ev.ts)}</span>
      </div>

      {firstLine && (
        <div className="mt-2 border-l-2 border-[var(--hc-accent-border)] pl-2.5 text-[12px] leading-snug text-[var(--hc-text-2)]">
          {firstLine}
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 font-mono-code text-[10.5px] text-[var(--hc-text-3)] transition-colors hover:text-[var(--hc-text)] cursor-pointer"
        >
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {expanded ? "收起输出" : "查看派活详情"}
        </button>
        {truncated && dispatchId && !fullLog && (
          <button
            type="button"
            onClick={handleLoadFull}
            disabled={loadingFull}
            className="inline-flex items-center gap-1 font-mono-code text-[10.5px] text-[var(--hc-accent-text)] hover:underline cursor-pointer"
          >
            <FileText className="h-3 w-3" />
            {loadingFull ? "读取中..." : "按需加载完整日志"}
          </button>
        )}
      </div>

      {expanded && (
        <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-[8px] border border-[var(--hc-border)] bg-[var(--hc-code-bg)] p-2.5 font-mono-code text-[10.5px] leading-relaxed text-[var(--hc-text-2)]">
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
      <div className="rounded-[12px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-4 py-3">
        <div className="mb-1.5 flex items-center justify-between font-mono-code text-[10px] text-[var(--hc-text-3)]">
          <span className="font-semibold text-[var(--hc-text)]">You</span>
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
                  className="group relative h-14 w-14 overflow-hidden rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] transition-colors hover:border-[var(--hc-accent)] cursor-pointer"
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
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--hc-border)] bg-[var(--hc-surface)] px-2 py-1 font-mono-code text-[10px] text-[var(--hc-text-2)]"
                >
                  <ImagePlus className="h-3 w-3 text-[var(--hc-accent)]" />
                  {img.name || `图片 ${idx + 1}`}
                </span>
              ),
            )}
          </div>
        )}
        <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--hc-text)]">
          {ev.body}
        </div>
      </div>
    );
  }

  if (ev.kind === "assistant" && html) {
    return (
      <div className="group px-1 py-1.5">
        <div className="mb-1 flex items-center justify-between gap-2 font-mono-code text-[10.5px]">
          <span className="font-medium text-[var(--hc-text-2)]">{ev.title}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(ev.body);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
              className="inline-flex items-center gap-1 text-[10px] text-[var(--hc-text-3)] opacity-0 transition-opacity hover:text-[var(--hc-text)] group-hover:opacity-100 cursor-pointer"
            >
              {copied ? <Check className="h-2.5 w-2.5 text-[var(--hc-ok)]" /> : <Copy className="h-2.5 w-2.5" />}
              {copied ? "copied" : "copy"}
            </button>
            <span className="text-[10px] text-[var(--hc-text-3)]">{fmtTime(ev.ts)}</span>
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
        "rounded-[11px] border px-3.5 py-2.5",
        isBlocked
          ? "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)]"
          : isGatePass
            ? "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)]"
            : "border-[var(--hc-warn-border)] bg-[var(--hc-warn-soft)]",
      )}
    >
      <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px]">
        <div className="flex items-center gap-1.5 font-semibold text-[var(--hc-text)]">
          {isBlocked ? (
            <ShieldAlert className="h-3.5 w-3.5 text-[var(--hc-fail)]" />
          ) : (
            <ShieldCheck
              className={cn(
                "h-3.5 w-3.5",
                isGatePass ? "text-[var(--hc-ok)]" : "text-[var(--hc-warn)]",
              )}
            />
          )}
          <span className="font-mono-code text-[11.5px]">{ev.title}</span>
        </div>
        <span className="font-mono-code text-[10px] text-[var(--hc-text-3)]">{fmtTime(ev.ts)}</span>
      </div>
      <pre className="m-0 whitespace-pre-wrap break-words font-mono-code text-[11px] leading-relaxed text-[var(--hc-text-2)]">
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

    addGroup(currentProv);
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
    <main className="flex h-full min-h-0 flex-col bg-[var(--hc-bg)]">
      {/* Aligned Section Header (matching StageCanvasPane's toolbar height cleanly) */}
      <div className="flex h-[47px] shrink-0 items-center justify-between gap-2 border-b border-[var(--hc-border)] bg-[var(--hc-bg)] px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "h-2 w-2 shrink-0 rounded-full",
              activeBot ? STATUS_DOT_CLASS[activeBot.status] : "bg-[var(--hc-dot-subtle)]",
            )}
          />
          <span className="truncate text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--hc-text)]">
            {activeBotDisplayName}
          </span>
          <span className="hidden rounded-[5px] bg-[var(--hc-tray)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--hc-text-3)] sm:inline">
            {activeBot?.role.id || "DIRECTOR"}
          </span>
          {activeBot && !activeBot.botConfig.hasKey && (
            <button
              type="button"
              onClick={onConfigureActiveBot}
              title={L("点击为当前 Subagent 配置 API 密钥或切换模型", "Configure API Key or model for this agent")}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--hc-warn-border)] bg-[var(--hc-warn-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--hc-warn-text)] hover:opacity-90 cursor-pointer"
            >
              <KeyRound className="h-2.5 w-2.5 shrink-0" />
              <span>{L("未配密钥", "No Key")}</span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <select
            value={activeBot?.activeBranchId || "main"}
            onChange={(e) => onSwitchBranch(e.target.value)}
            title={L("Pi 会话树分支", "Pi Session Tree Branch")}
            className="h-7 rounded-[7px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] px-2 font-mono-code text-[10.5px] text-[var(--hc-text-2)] focus:border-[var(--hc-accent)] focus:outline-none"
          >
            {(activeBot?.branches || []).map((br) => (
              <option key={br.id} value={br.id}>
                {br.label} ({br.eventCount})
              </option>
            ))}
          </select>

          <Button size="xs" variant="ghost" className="h-7" onClick={onFork} title={L("无损分叉当前会话树", "Fork current session branch")}>
            <GitFork className="h-3 w-3" />
            <span className="hidden font-mono-code sm:inline">/fork</span>
          </Button>

          <div ref={guardrailRef} className="relative">
            <Button
              size="xs"
              variant="ghost"
              className="h-7"
              onClick={() => setGuardrailMenuOpen((v) => !v)}
              title={L("运行零成本围栏与完工门禁自测", "Run zero-cost guardrail & gate self-tests")}
            >
              <Shield className="h-3 w-3" />
              <span className="hidden xl:inline">{L("围栏", "Guards")}</span>
            </Button>
            {guardrailMenuOpen && (
              <div className="absolute right-0 top-full z-40 mt-1.5 w-52 rounded-[11px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] p-1.5 shadow-[var(--hc-popover-shadow)]">
                <div className="px-2.5 py-1 text-[10.5px] font-medium text-[var(--hc-text-3)]">
                  {L("围栏与门禁自测", "Guardrail Hooks")}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setGuardrailMenuOpen(false);
                    void onTestGuardrail("path_violation");
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] text-[var(--hc-text)] hover:bg-[var(--hc-hover)] cursor-pointer"
                >
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--hc-fail)]" />
                  {L("测写路径围栏", "Test Path Fence")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGuardrailMenuOpen(false);
                    void onTestGuardrail("bare_blender");
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] text-[var(--hc-text)] hover:bg-[var(--hc-hover)] cursor-pointer"
                >
                  <Shield className="h-3.5 w-3.5 shrink-0 text-[var(--hc-warn)]" />
                  {L("测 q.py 命令围栏", "Test Command Fence")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGuardrailMenuOpen(false);
                    void onTestGuardrail("completion_gate");
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] text-[var(--hc-text)] hover:bg-[var(--hc-hover)] cursor-pointer"
                >
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--hc-ok)]" />
                  {L("验完工门禁", "Verify Completion Gate")}
                </button>
              </div>
            )}
          </div>

          <Button size="xs" variant="secondary" className="h-7" onClick={onConfigureActiveBot} title={L("打开当前 Subagent 完整配置", "Open full Subagent settings")}>
            <SlidersHorizontal className="h-3 w-3" />
            <span className="hidden sm:inline">{L("配置", "Config")}</span>
          </Button>
        </div>
      </div>

      {/* Airy Editorial Console Stream */}
      <section className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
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

      {/* Crisp Elevated Card Composer */}
      <footer className="shrink-0 bg-[var(--hc-bg)] px-4 pb-3.5 pt-1.5">
        {showQuickPrompts && (
          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {quickPrompts.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setInput(q)}
                className="max-w-full truncate rounded-[8px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-2.5 py-1.5 text-[11.5px] text-[var(--hc-text-2)] transition-colors hover:border-[var(--hc-border-strong)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] cursor-pointer"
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
            "relative rounded-[14px] border bg-[var(--hc-surface)] shadow-[var(--hc-card-shadow)] transition-all",
            draggingOver
              ? "border-[var(--hc-accent)] bg-[var(--hc-active-wave-bg)]"
              : "border-[var(--hc-border-strong)] focus-within:border-[var(--hc-accent)] focus-within:shadow-[0_0_0_3px_var(--hc-accent-soft)]",
          )}
        >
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

          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--hc-border)] px-3 pt-2.5 pb-2">
              {attachments.map((att) => (
                <div key={att.id} className="group relative h-[52px] w-[52px] shrink-0">
                  <button
                    type="button"
                    onClick={() => setPreviewImg({ src: att.previewUrl, title: att.name })}
                    className="h-full w-full overflow-hidden rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-tray)] cursor-pointer"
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
                    className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] shadow-sm transition-colors hover:bg-[var(--hc-fail)] hover:text-white cursor-pointer"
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
                  className="flex h-[52px] w-[52px] items-center justify-center rounded-[8px] border border-dashed border-[var(--hc-border-strong)] text-[var(--hc-text-3)] transition-colors hover:border-[var(--hc-text)] hover:text-[var(--hc-text)] cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                </button>
              )}
            </div>
          )}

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
              `向 ${activeBotDisplayName} 发送指令（支持 Ctrl+V 粘贴或拖入参考图）...`,
              `Message ${activeBotDisplayName} (paste or drop reference images)...`,
            )}
            className="block max-h-36 w-full resize-none bg-transparent px-3.5 pt-3 pb-1.5 text-[13px] leading-relaxed text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:outline-none"
          />

          <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5 pt-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={L(
                  "上传图片（支持 PNG/JPG/WebP，也支持 Ctrl+V 粘贴或拖入）",
                  "Attach images (PNG/JPG/WebP, or paste/drag-and-drop)",
                )}
                aria-label={L("上传图片", "Attach images")}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--hc-text-2)] transition-colors hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)] cursor-pointer"
              >
                <Plus className="h-4 w-4" />
              </button>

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
                      ? "border-[var(--hc-border-strong)] bg-[var(--hc-tray)] text-[var(--hc-text)]"
                      : "border-transparent bg-transparent text-[var(--hc-text-2)] hover:border-[var(--hc-border)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      activeBot?.botConfig.hasKey ? "bg-[var(--hc-ok)]" : "bg-[var(--hc-warn)]",
                    )}
                  />
                  <Sparkles className="h-3 w-3 shrink-0 text-[var(--hc-accent)]" />
                  <span className="truncate font-medium text-[var(--hc-text)]">{activeModelId}</span>
                  <span className="shrink-0 text-[10.5px] text-[var(--hc-text-3)]">
                    {thinkingShortLabel(activeThinking, lang)}
                  </span>
                  <ChevronDown
                    className={cn(
                      "h-3 w-3 shrink-0 text-[var(--hc-text-3)] transition-transform",
                      modelPopoverOpen && "rotate-180",
                    )}
                  />
                </button>

                {modelPopoverOpen && activeBot && (
                  <div className="absolute bottom-full left-0 z-50 mb-2 w-[316px] overflow-hidden rounded-[13px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] shadow-[var(--hc-popover-shadow)]">
                    <div className="max-h-[260px] overflow-y-auto p-2">
                      <div className="mb-1 flex items-center justify-between px-2 py-0.5 text-[11px] text-[var(--hc-text-3)]">
                        <span>
                          {L("模型", "Models")} · {activeBotDisplayName}
                        </span>
                        <span className="font-mono-code text-[10px]">{activeProviderId}</span>
                      </div>

                      <div className="space-y-2">
                        {quickModelGroups.map((group) => (
                          <div key={group.providerId} className="space-y-0.5">
                            {quickModelGroups.length > 1 && (
                              <div className="flex items-center justify-between px-2 pt-1 font-mono-code text-[10px] text-[var(--hc-text-3)]">
                                <span>{group.providerLabel}</span>
                                <span
                                  className={
                                    group.hasKey ? "text-[var(--hc-ok-text)]" : "text-[var(--hc-warn-text)]"
                                  }
                                >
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
                                    "flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left transition-colors cursor-pointer",
                                    selected
                                      ? "bg-[var(--hc-active)] font-medium text-[var(--hc-text)]"
                                      : "text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
                                  )}
                                >
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span className="truncate font-mono-code text-[12px]">{mId}</span>
                                    <span className="shrink-0 rounded-[4px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-1 py-[1px] text-[9px] text-[var(--hc-text-3)]">
                                      {L("视觉", "Vision")}
                                    </span>
                                  </div>
                                  {selected && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hc-accent)]" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="border-t border-[var(--hc-border)] p-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setModelPopoverOpen(false);
                          onConfigureActiveBot();
                        }}
                        className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[12px] text-[var(--hc-text)] transition-colors hover:bg-[var(--hc-hover)] cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <KeyRound className="h-3.5 w-3.5 text-[var(--hc-accent)]" />
                          <span>{L("切换供应商 / API Key", "Switch Provider / API Key")}</span>
                          <span className="rounded-[4px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-1.5 py-[1px] font-mono-code text-[9.5px] text-[var(--hc-text-3)]">
                            API
                          </span>
                        </div>
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--hc-text-3)]" />
                      </button>
                    </div>

                    <div className="border-t border-[var(--hc-border)] px-3 py-2.5">
                      <div className="mb-1.5 text-[11px] font-medium text-[var(--hc-text-3)]">
                        {L("思考强度", "Thinking Effort")}
                      </div>
                      <div className="grid grid-cols-5 gap-0.5 rounded-[8px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-0.5">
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
                                "rounded-[6px] py-1 text-center text-[11px] font-medium transition-all cursor-pointer",
                                selected
                                  ? "bg-[var(--hc-surface)] text-[var(--hc-text)] shadow-[var(--hc-pill-shadow)]"
                                  : "text-[var(--hc-text-3)] hover:text-[var(--hc-text)]",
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
                  "flex h-7 w-7 items-center justify-center rounded-full transition-all cursor-pointer",
                  !sending && (input.trim() || attachments.length > 0)
                    ? "bg-[var(--hc-text)] text-[var(--hc-ink-inv)] hover:opacity-90 shadow-sm"
                    : "bg-[var(--hc-tray)] text-[var(--hc-text-3)] cursor-not-allowed",
                )}
              >
                <ArrowUp className="h-3.5 w-3.5 stroke-[2.25]" />
              </button>
            </div>
          </div>
        </div>
      </footer>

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
              className="max-h-[72vh] rounded-[10px] border border-[var(--hc-border)] object-contain"
            />
          </div>
        )}
      </ModalDialog>
    </main>
  );
}
