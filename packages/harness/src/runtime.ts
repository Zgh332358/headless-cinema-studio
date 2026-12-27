import { exec, execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type ThinkingLevel,
} from "@mariozechner/pi-agent-core";
import {
  Type,
  completeSimple,
  createAssistantMessageEventStream,
  getEnvApiKey,
  getModels,
  getProviders,
  streamSimple,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type ImageContent,
  type Model,
} from "@mariozechner/pi-ai";
import { searchSimReadyCatalog } from "./simready-catalog.js";
import {
  buildA2AAgentCards,
  buildOrchestratorAgentCard,
  buildWorkflowGraph,
  checkWaveDependencies,
  mapDispatchToA2AState,
  type BotWorkflowSource,
} from "./a2a.js";
import {
  checkCommandFence,
  checkCompletionGate,
  checkGreyboxApprovalGate,
  checkPathFence,
  parseCheckReport,
} from "./guardrails.js";
import { readUserPrefs, writeUserPrefs } from "./host.js";
import { CinemaPipelineRunner, resolveProjectPython } from "./pipeline.js";
import type { ProjectSnapshot } from "./project-state.js";
import {
  buildRolesForProjectAreas,
  createCustomBuilderRole,
  getAllBuiltinRoles,
  hasCustomSceneAreas,
  loadPackRoster,
  loadRoleSkillPrompt,
  readProjectSceneAreas,
} from "./roles.js";
import { SqliteHarnessStore, stripApiKey, stripImagePayloads } from "./sqlite-store.js";
import type {
  A2AAgentCard,
  AddBuilderBotInput,
  BotBranch,
  BotConfigPatch,
  BotRole,
  BotRuntimeStatus,
  ConcurrencyRuntimeSnapshot,
  ConcurrencyStepResult,
  ConcurrencyTestResult,
  ConsoleEvent,
  CrewPresetId,
  CustomApiProtocol,
  DispatchRecord,
  DispatchRunResult,
  GuardrailResult,
  KeySource,
  ModelEndpointMode,
  PersistedHarnessState,
  PipelineRunRequest,
  PipelineTaskId,
  PromptImageInput,
  ProviderConfig,
  ProviderEndpointProfile,
  SafeProviderProfile,
  WorkflowGraphSnapshot,
} from "./types.js";
import { ProjectFileWatcher } from "./watcher.js";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export const MAX_DISPATCHES_PER_REQUEST = 20;
export const DISPATCH_SUMMARY_MAX_CHARS = 4000;
export const IMAGE_COMPRESS_THRESHOLD_BYTES = 300 * 1024;
export const DEFAULT_MAX_CONCURRENT_DISPATCHES = 3;
export const MAX_ALLOWED_CONCURRENT_DISPATCHES = 12;
export const DEFAULT_MAX_TOOL_CALLS_PER_TURN = 80;
export const DIRECTOR_MAX_TOOL_CALLS_PER_TURN = 140;
export const MAX_CONSECUTIVE_SAME_READ = 3;
export const ACTIVE_TURN_MAX_LIVE_IMAGES = 3;

/**
 * Apply a literal text edit with Windows CRLF/LF tolerance, safe `$` handling
 * (avoiding String.prototype.replace `$&`/`$1` expansion), and closest-line diagnostics.
 */
export function applyTextEdit(
  raw: string,
  oldText: string,
  newText: string,
): { ok: true; next: string; normalizedEol: boolean } | { ok: false; error: string } {
  if (!oldText) {
    return { ok: false, error: "oldText must not be empty" };
  }

  // 1. Exact literal match
  const exactIdx = raw.indexOf(oldText);
  if (exactIdx !== -1) {
    return {
      ok: true,
      next: raw.slice(0, exactIdx) + newText + raw.slice(exactIdx + oldText.length),
      normalizedEol: false,
    };
  }

  // 2. Windows CRLF/LF normalized match (preserves file's original EOL style)
  const fileUsesCrlf = raw.includes("\r\n");
  const normRaw = raw.replace(/\r\n/g, "\n");
  const normOld = oldText.replace(/\r\n/g, "\n");
  const normIdx = normRaw.indexOf(normOld);
  if (normIdx !== -1) {
    const normNew = newText.replace(/\r\n/g, "\n");
    const updatedNorm = normRaw.slice(0, normIdx) + normNew + normRaw.slice(normIdx + normOld.length);
    return {
      ok: true,
      next: fileUsesCrlf ? updatedNorm.replace(/\n/g, "\r\n") : updatedNorm,
      normalizedEol: true,
    };
  }

  // 3. Actionable diagnostic instead of opaque "oldText not found in file"
  const fileLines = normRaw.split("\n");
  const needleLine = normOld
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length >= 4);
  let hint = "";
  if (needleLine) {
    const prefix = needleLine.slice(0, Math.min(16, needleLine.length)).toLowerCase();
    const tokens = needleLine
      .toLowerCase()
      .split(/[^a-z0-9_\u4e00-\u9fa5]+/)
      .filter((t) => t.length >= 3);
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < fileLines.length; i++) {
      const cand = fileLines[i].trim().toLowerCase();
      if (!cand) continue;
      let score = cand.includes(prefix) ? 3 : 0;
      for (const tok of tokens) {
        if (cand.includes(tok)) score += 1;
      }
      if (score > bestScore && score >= 2) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      hint = ` Closest match at line ${bestIdx + 1}: ${JSON.stringify(fileLines[bestIdx].slice(0, 120))}.`;
    }
  }
  return {
    ok: false,
    error:
      `oldText not found in file (${fileLines.length} lines, ${fileUsesCrlf ? "CRLF" : "LF"}).` +
      `${hint} Call read() on the target file to inspect exact text before retrying edit().`,
  };
}

/**
 * Detect whether a Windows shell command targets PowerShell—either explicitly
 * (`powershell -NoProfile -Command "..."`) or implicitly via PowerShell cmdlets—
 * and return the inner script body for UTF-8 + native `$LASTEXITCODE` wrapping.
 */
export function extractPowerShellInnerCommand(
  cmd: string,
  platform: NodeJS.Platform = process.platform,
): { shell: "powershell.exe" | "pwsh.exe"; inner: string } | null {
  if (platform !== "win32") return null;
  const trimmed = cmd.trim();
  if (!trimmed) return null;

  // Explicit `powershell(.exe) [flags] -Command "..."` or `'...'`
  const explicitMatch = trimmed.match(
    /^(powershell(?:\.exe)?|pwsh(?:\.exe)?)\s+((?:(?:-NoProfile|-NonInteractive|-NoLogo|-ExecutionPolicy\s+\S+)\s+)*)(?:-Command|-c)\s+([\s\S]+)$/i,
  );
  if (explicitMatch) {
    const exe = explicitMatch[1].toLowerCase().startsWith("pwsh") ? "pwsh.exe" : "powershell.exe";
    const rest = explicitMatch[3].trim();
    if (rest.startsWith('"') && rest.endsWith('"') && rest.length >= 2) {
      // Ensure no unescaped closing quote appears before the end (e.g. `powershell -Command "a" && cmd`)
      const innerRaw = rest.slice(1, -1);
      let hasPrematureQuote = false;
      for (let i = 0; i < innerRaw.length; i++) {
        if (innerRaw[i] === '"' && innerRaw[i - 1] !== "\\" && innerRaw[i - 1] !== "`") {
          hasPrematureQuote = true;
          break;
        }
      }
      if (!hasPrematureQuote) {
        return { shell: exe, inner: innerRaw.replace(/\\"/g, '"') };
      }
    } else if (rest.startsWith("'") && rest.endsWith("'") && rest.length >= 2) {
      const innerRaw = rest.slice(1, -1);
      if (!innerRaw.replace(/''/g, "").includes("'")) {
        return { shell: exe, inner: innerRaw.replace(/''/g, "'") };
      }
    }
    return null;
  }

  // Implicit cmdlet detection (only when not chaining with POSIX/cmd `&&`)
  if (
    !trimmed.includes("&&") &&
    /\b(Get-ChildItem|Get-Location|Get-Content|Set-Content|Test-Path|Select-Object|Write-Output|Join-Path|ForEach-Object|Where-Object|Format-Table|New-Item|Remove-Item)\b/i.test(
      trimmed,
    )
  ) {
    return { shell: "powershell.exe", inner: trimmed };
  }
  return null;
}

/**
 * Wrap a Windows PowerShell script so:
 *  1. Console & pipe output use UTF-8 (eliminating GBK mojibake in Chinese Windows logs).
 *  2. Native CLI stderr warnings piped through `2>&1 | Select-Object ...` (e.g. Blender
 *     `DeprecationWarning`, FFmpeg `[swscaler]`) do NOT trigger false exit-code 1
 *     `NativeCommandError` failures when the native process actually exited with 0.
 *  3. Genuine native non-zero exit codes and failing PowerShell cmdlets still exit non-zero.
 */
export function wrapWindowsPowerShellCommand(inner: string): string {
  return [
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$OutputEncoding = [Console]::OutputEncoding",
    "$global:LASTEXITCODE = $null",
    inner,
    "if ($null -ne $global:LASTEXITCODE) { exit ([int]$global:LASTEXITCODE) } elseif ($?) { exit 0 } else { exit 1 }",
  ].join("\n");
}

export interface ConcurrencyProbeContext {
  provider: string;
  modelId: string;
  baseUrl?: string;
  apiKey: string;
  level: number;
  slotIndex: number;
}

export interface ConcurrencyProbeOutcome {
  ok: boolean;
  rateLimited?: boolean;
  latencyMs?: number;
  error?: string;
}

export class AsyncSemaphore {
  private _limit: number;
  private _inFlight = 0;
  private waiters: {
    resolve: (release: (() => void) | null) => void;
    cleanup?: () => void;
  }[] = [];

  constructor(limit: number) {
    this._limit = Math.max(1, Math.floor(limit));
  }

  public get limit(): number {
    return this._limit;
  }

  public get inFlight(): number {
    return this._inFlight;
  }

  public get queued(): number {
    return this.waiters.length;
  }

  public setLimit(nextLimit: number): void {
    this._limit = Math.max(1, Math.floor(nextLimit));
    this.drain();
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._inFlight = Math.max(0, this._inFlight - 1);
      this.drain();
    };
  }

  private drain(): void {
    while (this._inFlight < this._limit && this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      waiter.cleanup?.();
      this._inFlight += 1;
      waiter.resolve(this.makeRelease());
    }
  }

  public acquire(signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null);
    if (this._inFlight < this._limit) {
      this._inFlight += 1;
      return Promise.resolve(this.makeRelease());
    }
    return new Promise((resolve) => {
      const entry: { resolve: (release: (() => void) | null) => void; cleanup?: () => void } = {
        resolve,
      };
      if (signal) {
        const onAbort = () => {
          const idx = this.waiters.indexOf(entry);
          if (idx >= 0) this.waiters.splice(idx, 1);
          resolve(null);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
      this.waiters.push(entry);
    });
  }
}

function maskKeyFingerprint(apiKey: string, source: string): string {
  const clean = apiKey.trim();
  if (!clean || clean === "ollama") return source === "none_required" ? "local/no-key" : source;
  if (clean.length <= 8) return `${source} (len=${clean.length})`;
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

function isRateLimitMessage(msg: string): boolean {
  return /\b429\b|rate[\s_-]*limit|concurrency|too\s+many\s+requests|throttl|quota\s+exceeded|限流|并发/i.test(
    msg,
  );
}

const NON_RETRYABLE_ERROR_RE =
  /\b(400|401|403|404|422|451)\b|invalid\s+api\s+key|incorrect\s+api\s+key|authentication\s+fail|content\s+you\s+provided|content[_\s-]*filter|content[_\s-]*blocked|aborted/i;
const TRANSIENT_ERROR_RE =
  /\b(429|502|503|504|529)\b|rate[\s_-]*limit|tpm\s+reached|concurrency\s+reached|too\s+many\s+requests|throttl|overloaded|service\s+unavailable|bad\s+gateway|gateway\s+timeout|terminated|econnreset|etimedout|epipe|eai_again|socket\s+hang\s+up|fetch\s+failed|network\s+error|限流/i;

export function isTransientRetryableError(message: string): boolean {
  const s = String(message || "").trim();
  if (!s) return false;
  if (NON_RETRYABLE_ERROR_RE.test(s)) return false;
  return TRANSIENT_ERROR_RE.test(s);
}

export function parseRetryAfterMs(message: string): number | null {
  const m = String(message || "").match(/retry[\s_-]*after[:\s=]+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)?/i);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = (m[2] || "s").toLowerCase();
  const ms = unit === "ms" ? val : val * 1000;
  return Math.max(200, Math.min(30_000, Math.round(ms)));
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function makeSyntheticErrorMessage(
  model: { api?: any; provider?: any; id?: string },
  reason: "error" | "aborted",
  errorMessage: string,
): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: (model.api || "openai-completions") as any,
    provider: (model.provider || "unknown") as any,
    model: String(model.id || "unknown"),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: reason,
    errorMessage,
    timestamp: Date.now(),
  };
}

/**
 * Wraps a Pi `AssistantMessageEventStream` factory with bounded exponential backoff retry
 * on transient HTTP 429 (concurrency/TPM), 502/503/529, and socket drop (`terminated`) errors
 * that fail BEFORE any content/toolCall tokens have been streamed.
 * Strictly preserves Pi's `StreamFn` contract (never throws; emits protocol `done` or `error`).
 */
export function createRetryingStream(
  invokeAttempt: (attempt: number) => Promise<AssistantMessageEventStream> | AssistantMessageEventStream,
  options?: {
    model?: { api?: any; provider?: any; id?: string };
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    signal?: AbortSignal;
    onRetry?: (info: { attempt: number; maxRetries: number; delayMs: number; error: string }) => void;
  },
): AssistantMessageEventStream {
  const outer = createAssistantMessageEventStream();
  const maxRetries = Math.max(0, Math.min(5, Math.floor(options?.maxRetries ?? 3)));
  const baseDelayMs = Math.max(5, Math.floor(options?.baseDelayMs ?? 1500));
  const maxDelayMs = Math.max(baseDelayMs, Math.floor(options?.maxDelayMs ?? 15_000));
  const signal = options?.signal;
  const fallbackModel = options?.model || {};

  (async () => {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        const msg = makeSyntheticErrorMessage(fallbackModel, "aborted", "Request aborted");
        outer.push({ type: "error", reason: "aborted", error: msg });
        outer.end(msg);
        return;
      }

      let inner: AssistantMessageEventStream;
      try {
        inner = await invokeAttempt(attempt);
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        if (attempt < maxRetries && !signal?.aborted && isTransientRetryableError(errText)) {
          const parsedDelay = parseRetryAfterMs(errText);
          const jitter = 0.85 + Math.random() * 0.3;
          const delayMs = Math.min(
            maxDelayMs,
            parsedDelay ?? Math.round(baseDelayMs * Math.pow(2, attempt) * jitter),
          );
          options?.onRetry?.({ attempt: attempt + 1, maxRetries, delayMs, error: errText });
          const keptGoing = await sleepAbortable(delayMs, signal);
          if (!keptGoing) {
            const msg = makeSyntheticErrorMessage(fallbackModel, "aborted", "Request aborted during retry backoff");
            outer.push({ type: "error", reason: "aborted", error: msg });
            outer.end(msg);
            return;
          }
          continue;
        }
        const msg = makeSyntheticErrorMessage(fallbackModel, "error", errText);
        outer.push({ type: "error", reason: "error", error: msg });
        outer.end(msg);
        return;
      }

      let emittedContent = false;
      const preBuffer: AssistantMessageEvent[] = [];
      let retryErrorMsg: string | null = null;

      try {
        for await (const ev of inner) {
          if (ev.type === "start" && !emittedContent) {
            preBuffer.push(ev);
            continue;
          }

          if (ev.type === "error") {
            const errText = String(ev.error?.errorMessage || "");
            if (
              !emittedContent &&
              ev.reason === "error" &&
              attempt < maxRetries &&
              !signal?.aborted &&
              isTransientRetryableError(errText)
            ) {
              retryErrorMsg = errText;
              break;
            }
            for (const buffered of preBuffer) outer.push(buffered);
            preBuffer.length = 0;
            outer.push(ev);
            outer.end(ev.error);
            return;
          }

          if (!emittedContent) {
            emittedContent = true;
            for (const buffered of preBuffer) outer.push(buffered);
            preBuffer.length = 0;
          }
          outer.push(ev);
          if (ev.type === "done") {
            outer.end(ev.message);
            return;
          }
        }
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        if (!emittedContent && attempt < maxRetries && !signal?.aborted && isTransientRetryableError(errText)) {
          retryErrorMsg = errText;
        } else {
          for (const buffered of preBuffer) outer.push(buffered);
          const msg = makeSyntheticErrorMessage(fallbackModel, "error", errText);
          outer.push({ type: "error", reason: "error", error: msg });
          outer.end(msg);
          return;
        }
      }

      if (retryErrorMsg !== null) {
        const parsedDelay = parseRetryAfterMs(retryErrorMsg);
        const jitter = 0.85 + Math.random() * 0.3;
        const delayMs = Math.min(
          maxDelayMs,
          parsedDelay ?? Math.round(baseDelayMs * Math.pow(2, attempt) * jitter),
        );
        options?.onRetry?.({ attempt: attempt + 1, maxRetries, delayMs, error: retryErrorMsg });
        const keptGoing = await sleepAbortable(delayMs, signal);
        if (!keptGoing) {
          const msg = makeSyntheticErrorMessage(fallbackModel, "aborted", "Request aborted during retry backoff");
          outer.push({ type: "error", reason: "aborted", error: msg });
          outer.end(msg);
          return;
        }
        continue;
      }

      // Inner stream closed cleanly without done/error (defensive fallback)
      const finalMsg = await inner.result().catch(() =>
        makeSyntheticErrorMessage(fallbackModel, "error", "Upstream stream ended unexpectedly"),
      );
      outer.end(finalMsg);
      return;
    }
  })();

  return outer;
}

export interface BotRuntimeState {
  role: BotRole;
  status: BotRuntimeStatus;
  activeBranchId: string;
  branches: Map<string, BotBranch>;
  agent: Agent | null;
  pendingAgentRebuild: boolean;
  emptyTurnRecoveries: number;
  turnToolCallCount: number;
  consecutiveReadCounts: Map<string, number>;
  workingStartedAt: number | null;
  liveToolName: string | null;
  liveActivity: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  guardrailBlocks: number;
  currentRunGuardrailBlocks: number;
  lastError: string | null;
  hasCustomModel: boolean;
  providerConfig: ProviderConfig;
  thinkingLevel: ThinkingLevel;
  extraSystemPrompt: string;
}

export interface DispatchRequest {
  botId: string;
  task: string;
  async?: boolean;
  autoRework?: boolean;
  maxReworkRounds?: number;
  parentBotId?: string;
}

export interface SubBotExecutionResult {
  ok: boolean;
  output: string;
  error?: string;
}

export interface HarnessRuntimeOptions {
  persist?: boolean;
  watchFiles?: boolean;
  syncGlobalPrefs?: boolean;
  packId?: string;
  preset?: CrewPresetId;
  maxConcurrentDispatches?: number;
  /** Optional override for per-turn tool-call circuit breaker (default 80 sub-bot / 140 director). */
  maxToolCallsPerTurn?: number;
  /** When true, always enforce `board/GREYBOX_APPROVED` before Wave 2-3 builder dispatches. */
  requireGreyboxApproval?: boolean;
  /** Optional hook used by tests to run sub-bot turns deterministically without a live LLM API key. */
  subBotExecutor?: (botId: string, prompt: string) => Promise<SubBotExecutionResult>;
  /** Optional hook used by tests to simulate automatic 451 fallback vision model execution. */
  fallbackVisionExecutor?: (
    botId: string,
    prompt: string,
    fallbackModel: ProviderConfig,
  ) => Promise<SubBotExecutionResult>;
  /** Optional hook used by tests to simulate per-key API concurrency limits without live network calls. */
  concurrencyProbeExecutor?: (ctx: ConcurrencyProbeContext) => Promise<ConcurrencyProbeOutcome>;
}

type SseListener = (payload: { type: string; data: unknown }) => void;

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

interface BuiltinProviderSeed {
  id: string;
  label: string;
  baseUrl: string;
  envVars: string[];
  defaultModels: string[];
  api?: CustomApiProtocol;
}

const CURATED_BUILTIN_PROVIDERS: BuiltinProviderSeed[] = [
  {
    id: "stepfun",
    label: "阶跃星辰 StepFun",
    baseUrl: "https://api.stepfun.com/v1",
    envVars: ["STEPFUN_API_KEY", "STEP_API_KEY"],
    defaultModels: ["step-5", "step-2-mini", "step-2-16k", "step-1v-8k"],
    api: "openai-completions",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    envVars: ["DEEPSEEK_API_KEY"],
    defaultModels: ["deepseek-reasoner", "deepseek-chat"],
    api: "openai-completions",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    envVars: ["OPENAI_API_KEY"],
    defaultModels: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o", "o4-mini"],
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    baseUrl: "https://api.anthropic.com",
    envVars: ["ANTHROPIC_API_KEY"],
    defaultModels: ["claude-sonnet-4-20250514", "claude-3-5-haiku-latest"],
    api: "anthropic-messages",
  },
  {
    id: "google",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    defaultModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  {
    id: "moonshotai-cn",
    label: "Moonshot / Kimi (国内)",
    baseUrl: "https://api.moonshot.cn/v1",
    envVars: ["MOONSHOT_API_KEY"],
    defaultModels: ["kimi-k2-0711-preview", "moonshot-v1-auto"],
    api: "openai-completions",
  },
  {
    id: "kimi-coding",
    label: "Kimi Coding",
    baseUrl: "https://api.kimi.com/coding/v1",
    envVars: ["KIMI_API_KEY"],
    defaultModels: ["kimi-for-coding"],
    api: "anthropic-messages",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    envVars: ["OPENROUTER_API_KEY"],
    defaultModels: ["anthropic/claude-sonnet-4", "openai/gpt-4.1", "deepseek/deepseek-r1"],
    api: "openai-completions",
  },
  {
    id: "minimax-cn",
    label: "MiniMax (国内)",
    baseUrl: "https://api.minimaxi.com/v1",
    envVars: ["MINIMAX_CN_API_KEY", "MINIMAX_API_KEY"],
    defaultModels: ["MiniMax-M1", "MiniMax-Text-01"],
  },
  {
    id: "xai",
    label: "xAI Grok",
    baseUrl: "https://api.x.ai/v1",
    envVars: ["XAI_API_KEY"],
    defaultModels: ["grok-3", "grok-3-mini"],
    api: "openai-completions",
  },
  {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    envVars: ["GROQ_API_KEY"],
    defaultModels: ["llama-3.3-70b-versatile"],
    api: "openai-completions",
  },
  {
    id: "mistral",
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    envVars: ["MISTRAL_API_KEY"],
    defaultModels: ["mistral-large-latest"],
  },
  {
    id: "ollama",
    label: "Ollama 本地模型",
    baseUrl: "http://127.0.0.1:11434/v1",
    envVars: [],
    defaultModels: ["qwen2.5-coder:32b", "qwen3:32b", "deepseek-r1:32b"],
    api: "openai-completions",
  },
];

const CURATED_PROVIDER_MAP = new Map(CURATED_BUILTIN_PROVIDERS.map((p) => [p.id, p]));

export function getProviderEnvVars(provider: string): string[] {
  const seed = CURATED_PROVIDER_MAP.get(provider);
  if (seed) return seed.envVars;
  const fallbackMap: Record<string, string[]> = {
    "amazon-bedrock": ["AWS_BEARER_TOKEN_BEDROCK", "AWS_ACCESS_KEY_ID"],
    "azure-openai-responses": ["AZURE_OPENAI_API_KEY"],
    cerebras: ["CEREBRAS_API_KEY"],
    fireworks: ["FIREWORKS_API_KEY"],
    huggingface: ["HF_TOKEN"],
    minimax: ["MINIMAX_API_KEY"],
    moonshotai: ["MOONSHOT_API_KEY"],
    zai: ["ZAI_API_KEY"],
  };
  return fallbackMap[provider] || [`${provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`];
}

function getDefaultBaseUrl(provider: string): string {
  const seed = CURATED_PROVIDER_MAP.get(provider);
  if (seed?.baseUrl) return seed.baseUrl;
  const knownProviders = getProviders() as string[];
  if (knownProviders.includes(provider)) {
    const models = getModels(provider as any);
    if (models[0]?.baseUrl) return String(models[0].baseUrl);
  }
  return "";
}

function getBuiltinModelIds(provider: string): string[] {
  const set = new Set<string>();
  const seed = CURATED_PROVIDER_MAP.get(provider);
  if (seed) {
    for (const m of seed.defaultModels) set.add(m);
  }
  const knownProviders = getProviders() as string[];
  if (knownProviders.includes(provider)) {
    for (const m of getModels(provider as any)) {
      if (m?.id) set.add(m.id);
    }
  }
  return Array.from(set);
}

function buildPiModel(cfg: ProviderConfig): Model<any> {
  const customBaseUrl = cfg.baseUrl?.trim();
  const isCustomMode = cfg.mode === "custom";
  const knownProviders = getProviders() as string[];

  if (!isCustomMode && knownProviders.includes(cfg.provider)) {
    const models = getModels(cfg.provider as any);
    const exact = models.find((m) => m.id === cfg.modelId);
    if (exact) {
      return {
        ...exact,
        ...(customBaseUrl ? { baseUrl: customBaseUrl } : {}),
        ...(cfg.api ? { api: cfg.api } : {}),
      };
    }
    if (models.length > 0 && !cfg.api) {
      return {
        ...models[0],
        id: cfg.modelId,
        name: cfg.modelId,
        ...(customBaseUrl ? { baseUrl: customBaseUrl } : {}),
      };
    }
  }

  const seed = CURATED_PROVIDER_MAP.get(cfg.provider);
  const api = cfg.api || seed?.api || "openai-completions";
  const baseUrl = customBaseUrl || getDefaultBaseUrl(cfg.provider) || "https://api.stepfun.com/v1";
  const isReasoningModel = /step-5|step-r|reasoner|deepseek-r1|thinking|qwq|\bo[134](?:-|$)/i.test(cfg.modelId);
  const isStepFun = cfg.provider === "stepfun" || baseUrl.includes("api.stepfun.com");

  return {
    id: cfg.modelId,
    name: `${cfg.provider}/${cfg.modelId}`,
    api,
    provider: cfg.provider as any,
    baseUrl,
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0.5, output: 1.5, cacheRead: 0.1, cacheWrite: 0.5 },
    contextWindow: isStepFun && /step-5/i.test(cfg.modelId) ? 500000 : 128000,
    maxTokens: isReasoningModel ? 16384 : 8192,
    ...(isStepFun
      ? {
          compat: {
            supportsStore: false,
            supportsDeveloperRole: false,
            supportsReasoningEffort: false,
            maxTokensField: "max_tokens" as const,
            supportsStrictMode: false,
          },
        }
      : {}),
  };
}

export function resolveEnvKey(provider: string, explicitKey?: string): string | undefined {
  if (explicitKey && explicitKey.trim()) return explicitKey.trim();
  if (provider === "ollama") return "ollama";
  for (const envName of getProviderEnvVars(provider)) {
    const val = process.env[envName]?.trim();
    if (val) return val;
  }
  try {
    const piKey = getEnvApiKey(provider as any);
    if (piKey && piKey.trim()) return piKey.trim();
  } catch {
    // ignore unknown custom provider
  }
  return undefined;
}

/**
 * Extract the first meaningful conclusion line and enforce the 4000-char summary cap
 * with an explicit `read_dispatch_output(dispatchId)` continuation pointer.
 */
export function formatDispatchSummary(
  fullOutput: string,
  dispatchId: string,
  maxChars = DISPATCH_SUMMARY_MAX_CHARS,
): { firstLine: string; summary: string; truncated: boolean; totalChars: number } {
  const normalized = (fullOutput || "").replace(/\r\n/g, "\n").trim();
  const totalChars = normalized.length;
  const rawFirst =
    normalized
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) || "(无文本输出)";
  const firstLine = rawFirst.replace(/^[#>*\-\s]+/, "").slice(0, 220) || rawFirst.slice(0, 220);

  if (totalChars <= maxChars) {
    return { firstLine, summary: normalized || firstLine, truncated: false, totalChars };
  }
  const head = normalized.slice(0, maxChars);
  const summary =
    `${head}\n\n[...已截断：完整输出共 ${totalChars} 字符，超出 ${maxChars} 字符上限。` +
    `请调用 read_dispatch_output(dispatchId="${dispatchId}", offset=${maxChars}, limit=4000) 按需分段读取]`;
  return { firstLine, summary, truncated: true, totalChars };
}

/**
 * Load an image for multimodal LLM inspection.
 * When > 300 KB, attempts in-memory Pillow resize (long edge <= 1280px, JPEG quality 82)
 * via the project Python environment, falling back smoothly to the original file if Pillow is unavailable.
 */
async function loadImageForModel(
  absPath: string,
  projectRoot: string,
): Promise<{ data: string; mimeType: string; compressed: boolean; origKb: number; outKb: number }> {
  const stat = fs.statSync(absPath);
  const origKb = Math.max(1, Math.round(stat.size / 1024));
  const ext = path.extname(absPath).toLowerCase();
  const origMime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";

  if (stat.size > IMAGE_COMPRESS_THRESHOLD_BYTES) {
    const py = resolveProjectPython(projectRoot);
    if (py) {
      const pyScript = [
        "import sys, io, base64",
        "from PIL import Image",
        "im = Image.open(sys.argv[1])",
        "im = im.convert('RGB')",
        "im.thumbnail((1280, 1280), Image.Resampling.LANCZOS if hasattr(Image, 'Resampling') else Image.LANCZOS)",
        "buf = io.BytesIO()",
        "im.save(buf, format='JPEG', quality=82, optimize=True)",
        "sys.stdout.write(base64.b64encode(buf.getvalue()).decode('ascii'))",
      ].join("; ");
      try {
        const { stdout } = await execFileAsync(py, ["-c", pyScript, absPath], {
          timeout: 15_000,
          maxBuffer: 12 * 1024 * 1024,
          windowsHide: true,
        });
        const b64 = stdout.trim();
        if (b64.length > 64) {
          const outKb = Math.max(1, Math.round((b64.length * 0.75) / 1024));
          return { data: b64, mimeType: "image/jpeg", compressed: true, origKb, outKb };
        }
      } catch {
        // Pillow unavailable or failed -> fall back cleanly to raw image
      }
    }
  }

  const rawB64 = fs.readFileSync(absPath).toString("base64");
  return { data: rawB64, mimeType: origMime, compressed: false, origKb, outKb: origKb };
}

const MAX_LLM_HISTORY_MESSAGES = 100;
const MAX_LLM_HISTORY_CHARS = 240_000;
const RECENT_FULL_TAIL_MESSAGES = 18;
const RECENT_THINKING_KEEP_MESSAGES = 6;
const OLD_TOOL_RESULT_MAX_CHARS = 2000;
const ACTIVE_TURN_OLD_TOOL_RESULT_MAX_CHARS = 4000;
const LEAKED_XML_TOOL_RE = /<tool_call\b|<\/tool_call|<function\s*=|<invoke\b/i;
const CONTENT_FILTER_ERROR_RE =
  /\b451\b|content\s+you\s+provided|content[_\s-]*filter|content[_\s-]*blocked|outputted\s+is\s+blocked|safety[_\s-]*filter|敏感内容|违规内容/i;

export function isContentFilterError(message: string): boolean {
  return CONTENT_FILTER_ERROR_RE.test(String(message || ""));
}

/**
 * Inspect messages produced during a Pi Agent turn (starting at `startMsgIndex`) so callers
 * NEVER swallow `stopReason === "error"` / `"aborted"` failures that pi-agent-core resolves
 * without throwing. Also extracts image paths read during the failed turn for 451 diagnostics.
 */
export function inspectPiTurnOutcome(
  messages: AgentMessage[],
  startMsgIndex: number,
): {
  failed: boolean;
  stopReason: string;
  errorMessage: string;
  readImagePaths: string[];
} {
  const turnMsgs = messages.slice(Math.max(0, startMsgIndex)) as any[];
  const readImagePaths: string[] = [];
  let lastAssistant: any = null;

  for (const m of turnMsgs) {
    if (m?.role === "assistant") {
      lastAssistant = m;
    } else if (m?.role === "toolResult") {
      const p = typeof m?.details?.path === "string" ? m.details.path : "";
      const hasImg =
        m?.details?.kind === "image" ||
        (Array.isArray(m?.content) && m.content.some((b: any) => b?.type === "image"));
      if (hasImg && p && !readImagePaths.includes(p)) {
        readImagePaths.push(p);
      }
    }
  }

  const stopReason = String(lastAssistant?.stopReason || "");
  const rawErr =
    typeof lastAssistant?.errorMessage === "string" ? lastAssistant.errorMessage.trim() : "";

  if (stopReason === "error") {
    return {
      failed: true,
      stopReason,
      errorMessage: rawErr || "模型接口返回异常（stopReason=error）",
      readImagePaths,
    };
  }
  if (stopReason === "aborted") {
    return {
      failed: true,
      stopReason,
      errorMessage: rawErr || "子 Bot 执行已中止（stopReason=aborted）",
      readImagePaths,
    };
  }
  return { failed: false, stopReason, errorMessage: "", readImagePaths };
}

function stripLeakedXmlToolTags(raw: string): string {
  return raw
    .replace(/<tool_call[^>]*>[\s\S]*?(?:<\/tool_call[^>]*>|$)/gi, "")
    .replace(/<function\s*=[^>]*>[\s\S]*?(?:<\/function>|$)/gi, "")
    .trim();
}

/**
 * Non-destructive LLM context window hygiene applied right before each provider call via Pi's
 * `transformContext` hook. Full transcripts stay intact in SQLite & `/fork` branches, while:
 *  1. Dead aborted / thinking-only empty assistant turns (without toolCalls) are stripped;
 *  2. Stale thinking chains & oversized historical toolResult logs are folded;
 *  3. Ultra-long threads (e.g. 900+ messages / 600K tokens) slide cleanly on a `user` turn
 *     boundary so toolCall/toolResult pairs never orphan and reasoning models stay sharp.
 */
export function compactMessagesForLlm(messages: AgentMessage[]): AgentMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];

  // 1. Strip dead aborted / error / thinking-only empty assistant turns (without toolCalls)
  const noDeadAssistant: AgentMessage[] = [];
  for (const raw of messages) {
    const m = raw as any;
    if (m?.role === "assistant") {
      const blocks = Array.isArray(m.content) ? m.content : [];
      const hasToolCall = blocks.some((b: any) => b?.type === "toolCall");
      const hasText = blocks.some((b: any) => b?.type === "text" && String(b.text || "").trim().length > 0);
      if (!hasToolCall && (m.stopReason === "aborted" || m.stopReason === "error" || !hasText)) {
        continue;
      }
    }
    noDeadAssistant.push(raw);
  }

  // 2. Collapse consecutive orphaned `user` messages left behind by stripped error/aborted turns
  const cleaned: AgentMessage[] = [];
  for (let i = 0; i < noDeadAssistant.length; i++) {
    const cur = noDeadAssistant[i] as any;
    const next = noDeadAssistant[i + 1] as any;
    if (cur?.role === "user" && next?.role === "user") {
      continue;
    }
    cleaned.push(noDeadAssistant[i]);
  }

  // Locate the start of the active user turn so prior-turn images can be unloaded safely,
  // and identify the latest image messages inside the active turn so long multi-image turns
  // never resend 20+ base64 images on every subsequent tool step (preventing TPM 429 explosions).
  let activeTurnUserIdx = -1;
  for (let i = cleaned.length - 1; i >= 0; i--) {
    if ((cleaned[i] as any)?.role === "user") {
      activeTurnUserIdx = i;
      break;
    }
  }

  const activeImageIndices: number[] = [];
  const lastTextReadIdxByPath = new Map<string, number>();
  for (let i = 0; i < cleaned.length; i++) {
    const m = cleaned[i] as any;
    const hasImg =
      (m?.role === "toolResult" || m?.role === "user") &&
      Array.isArray(m.content) &&
      m.content.some((b: any) => b?.type === "image");
    if (hasImg && (activeTurnUserIdx < 0 || i >= activeTurnUserIdx)) {
      activeImageIndices.push(i);
    }
    if (
      m?.role === "toolResult" &&
      m?.toolName === "read" &&
      !m?.isError &&
      !hasImg &&
      typeof m?.details?.path === "string" &&
      m.details.path.trim()
    ) {
      const rangeSuffix = typeof m?.details?.readRangeKey === "string" ? m.details.readRangeKey : "";
      const normKey = `${m.details.path.trim().replace(/\\/g, "/").toLowerCase()}${rangeSuffix}`;
      lastTextReadIdxByPath.set(normKey, i);
    }
  }
  const keepActiveImageSet = new Set(activeImageIndices.slice(-ACTIVE_TURN_MAX_LIVE_IMAGES));

  const totalLen = cleaned.length;
  const slimmed: AgentMessage[] = cleaned.map((raw, idx) => {
    const distFromEnd = totalLen - 1 - idx;
    const m = raw as any;
    const isPriorTurn = activeTurnUserIdx > 0 && idx < activeTurnUserIdx;

    // 3. Unload inline image base64 payloads from:
    //    (a) ALL completed prior turns (`idx < activeTurnUserIdx`) -> prevents cross-turn 451 poisoning;
    //    (b) Older images inside a long active turn beyond the latest ACTIVE_TURN_MAX_LIVE_IMAGES -> prevents TPM blowup!
    if (
      (m?.role === "toolResult" || m?.role === "user") &&
      Array.isArray(m.content) &&
      m.content.some((b: any) => b?.type === "image") &&
      (isPriorTurn || !keepActiveImageSet.has(idx))
    ) {
      const pathHint = typeof m?.details?.path === "string" ? m.details.path : "";
      const prefix = isPriorTurn ? "历史图片载荷已自动卸载" : "本轮较早图片载荷已自动卸载";
      const nextContent = m.content.map((b: any) => {
        if (b?.type === "image") {
          return {
            type: "text",
            text: `[${prefix}：${pathHint || b.mimeType || "image"}；如需再次查看请重新调用 read()]`,
          };
        }
        return b;
      });
      return { ...m, content: nextContent };
    }

    // 4. Deduplicate superseded text `read(path)` results when a newer successful `read()` of the
    //    exact same path + range already exists later in the conversation.
    if (
      m?.role === "toolResult" &&
      m?.toolName === "read" &&
      !m?.isError &&
      typeof m?.details?.path === "string" &&
      m.details.path.trim() &&
      Array.isArray(m.content) &&
      !m.content.some((b: any) => b?.type === "image")
    ) {
      const rangeSuffix = typeof m?.details?.readRangeKey === "string" ? m.details.readRangeKey : "";
      const normKey = `${m.details.path.trim().replace(/\\/g, "/").toLowerCase()}${rangeSuffix}`;
      const latestIdx = lastTextReadIdxByPath.get(normKey);
      if (latestIdx !== undefined && idx < latestIdx) {
        return {
          ...m,
          content: [
            {
              type: "text",
              text: `[重复读取去重：${m.details.path} 的较新内容已在后续 read() 中提供，此处省略旧副本以节省上下文]`,
            },
          ],
        };
      }
    }

    if (m?.role === "assistant" && Array.isArray(m.content) && distFromEnd >= RECENT_THINKING_KEEP_MESSAGES) {
      const withoutThinking = m.content.filter((b: any) => b?.type !== "thinking");
      if (withoutThinking.length !== m.content.length && withoutThinking.length > 0) {
        return { ...m, content: withoutThinking };
      }
    }

    if (m?.role === "toolResult" && Array.isArray(m.content) && distFromEnd >= RECENT_FULL_TAIL_MESSAGES) {
      const maxChars = isPriorTurn ? OLD_TOOL_RESULT_MAX_CHARS : ACTIVE_TURN_OLD_TOOL_RESULT_MAX_CHARS;
      const headLen = isPriorTurn ? 600 : 1200;
      const tailLen = isPriorTurn ? 360 : 600;
      let changed = false;
      const nextContent = m.content.map((b: any) => {
        if (b?.type === "text" && typeof b.text === "string" && b.text.length > maxChars) {
          changed = true;
          const head = b.text.slice(0, headLen);
          const tail = b.text.slice(-tailLen);
          return {
            ...b,
            text: `${head}\n\n[...历史工具输出共 ${b.text.length} 字符，已自动折叠以保持上下文精炼...]\n\n${tail}`,
          };
        }
        return b;
      });
      if (changed) {
        return { ...m, content: nextContent };
      }
    }

    return raw;
  });

  const estimateChars = (msg: AgentMessage): number => {
    const m = msg as any;
    if (typeof m?.content === "string") return m.content.length;
    if (!Array.isArray(m?.content)) return 64;
    let n = 0;
    for (const b of m.content) {
      if (typeof b?.text === "string") n += b.text.length;
      else if (typeof b?.thinking === "string") n += b.thinking.length;
      else if (b?.type === "toolCall") n += JSON.stringify(b.arguments || {}).length + 40;
      else if (b?.type === "image") n += 2000;
    }
    return n;
  };

  const totalChars = slimmed.reduce((acc, m) => acc + estimateChars(m), 0);
  if (slimmed.length <= MAX_LLM_HISTORY_MESSAGES && totalChars <= MAX_LLM_HISTORY_CHARS) {
    return slimmed;
  }

  // Locate the LAST `user` message — NEVER slice inside or past the active user turn!
  // Cutting inside an active multi-tool turn strips the current task & freshly-read files,
  // causing an amnesiac infinite re-read loop.
  let lastUserIdx = -1;
  for (let i = slimmed.length - 1; i >= 0; i--) {
    if ((slimmed[i] as any)?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx <= 0) {
    return slimmed;
  }

  let accChars = 0;
  for (let i = lastUserIdx; i < slimmed.length; i++) {
    accChars += estimateChars(slimmed[i]);
  }
  let cutIndex = lastUserIdx;
  const minSafeIndex = Math.max(0, slimmed.length - MAX_LLM_HISTORY_MESSAGES);
  for (let i = lastUserIdx - 1; i >= minSafeIndex; i--) {
    const c = estimateChars(slimmed[i]);
    if (accChars + c > MAX_LLM_HISTORY_CHARS) {
      break;
    }
    accChars += c;
    if ((slimmed[i] as any)?.role === "user") {
      cutIndex = i;
    }
  }

  if (cutIndex <= 0) return slimmed;

  const recentSlice = slimmed.slice(cutIndex);
  const firstMsg = recentSlice[0] as any;
  const noteText =
    `[上下文滑动窗口] 已自动折叠更早的 ${cutIndex} 条历史记录以防上下文过载；完整对话与项目文件均保留在本地磁盘，按需读取即可。\n\n`;

  if (firstMsg?.role === "user") {
    const clonedFirst =
      typeof firstMsg.content === "string"
        ? { ...firstMsg, content: `${noteText}${firstMsg.content}` }
        : Array.isArray(firstMsg.content)
          ? { ...firstMsg, content: [{ type: "text", text: noteText }, ...firstMsg.content] }
          : firstMsg;
    return [clonedFirst, ...recentSlice.slice(1)];
  }
  return recentSlice;
}

function extractLastAssistantText(messages: AgentMessage[], fromIndex: number): string {
  const chunks: string[] = [];
  const thinkingFallbacks: string[] = [];
  for (let i = Math.max(0, fromIndex); i < messages.length; i++) {
    const msg = messages[i] as any;
    if (msg?.role === "assistant" && Array.isArray(msg.content)) {
      const text = msg.content
        .filter((c: any) => c.type === "text" && typeof c.text === "string")
        .map((c: any) => c.text)
        .join("\n")
        .trim();
      if (text) {
        chunks.push(text);
      } else {
        const thinking = stripLeakedXmlToolTags(
          msg.content
            .filter((c: any) => c.type === "thinking" && typeof c.thinking === "string")
            .map((c: any) => c.thinking)
            .join("\n")
            .trim(),
        );
        if (thinking) thinkingFallbacks.push(thinking);
      }
    }
  }
  if (chunks.length > 0) return chunks.join("\n\n").trim();
  if (thinkingFallbacks.length > 0) {
    return `[模型思考链摘要]\n${thinkingFallbacks[thinkingFallbacks.length - 1]}`;
  }
  return "";
}

export interface TurnLoopState {
  turnToolCallCount: number;
  consecutiveReadCounts: Map<string, number>;
}

/**
 * Per-turn runaway loop guard enforced inside `beforeToolCall`:
 *  1. Hard cap on total tool calls per turn (prevents 300-2999 step runaway loops);
 *  2. Consecutive same-file `read()` loop blocker (resets whenever `write`, `edit`, or `bash` runs).
 */
export function evaluateTurnLoopGuard(
  state: TurnLoopState,
  toolName: string,
  args: Record<string, any>,
  maxToolCalls: number,
  maxConsecutiveSameRead = MAX_CONSECUTIVE_SAME_READ,
): GuardrailResult {
  state.turnToolCallCount += 1;
  if (state.turnToolCallCount > maxToolCalls) {
    return {
      ok: false,
      code: "TURN_STEP_LIMIT_EXCEEDED",
      reason:
        `[单轮步数熔断已触发] 本轮已超过最大工具调用上限（${maxToolCalls} 次），` +
        `禁止继续循环调用工具。请立即汇总已完成项、阻塞项与下一步建议并结束本轮回复。`,
      details: { count: state.turnToolCallCount, limit: maxToolCalls, tool: toolName },
    };
  }

  if (toolName === "write" || toolName === "edit" || toolName === "bash" || toolName === "run_blender") {
    state.consecutiveReadCounts.clear();
  } else if (toolName === "read") {
    const rawPath = String(args?.path || "").trim();
    if (rawPath) {
      const rangePart =
        args?.startLine !== undefined || args?.endLine !== undefined
          ? `#L${args?.startLine ?? ""}-${args?.endLine ?? ""}`
          : "";
      const normKey = `${rawPath.replace(/\\/g, "/").toLowerCase()}${rangePart}`;
      const nextCount = (state.consecutiveReadCounts.get(normKey) || 0) + 1;
      state.consecutiveReadCounts.set(normKey, nextCount);
      if (nextCount > maxConsecutiveSameRead) {
        return {
          ok: false,
          code: "DUPLICATE_READ_LOOP",
          reason:
            `[防死循环拦截] 本轮内未修改文件或执行命令的情况下，已连续读取 "${rawPath}${rangePart}" ${nextCount} 次` +
            `（上限 ${maxConsecutiveSameRead} 次）。请直接基于上下文中已有内容继续修改或执行命令，避免重复消耗 Token。`,
          details: { path: rawPath, range: rangePart, count: nextCount, limit: maxConsecutiveSameRead },
        };
      }
    }
  }

  return { ok: true, code: "TURN_LOOP_OK", reason: "OK" };
}

function resolveInsideProject(projectRoot: string, targetPath: string): { inside: boolean; abs: string; rel: string } {
  const rootAbs = path.resolve(projectRoot);
  const abs = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(rootAbs, targetPath);
  const relRaw = path.relative(rootAbs, abs);
  const inside = relRaw === "" || (!relRaw.startsWith("..") && !path.isAbsolute(relRaw));
  return { inside, abs, rel: relRaw.replace(/\\/g, "/") || "." };
}

/**
 * Line-paged UTF-8 file reader supporting `startLine`/`endLine` (1-based inclusive) and `maxChars`.
 * Prevents swallowing 40KB+ JSON/Python files wholesale and eliminates PowerShell/bash file reads.
 */
export function readProjectFilePaged(
  projectRoot: string,
  params: { path: string; startLine?: number; endLine?: number; maxChars?: number },
): {
  text: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  totalChars: number;
  truncated: boolean;
  readRangeKey: string;
} {
  const { inside, abs } = resolveInsideProject(projectRoot, params.path);
  if (!inside) throw new Error(`Path escapes PROJECT_ROOT: ${params.path}`);
  if (!fs.existsSync(abs)) throw new Error(`File not found: ${params.path}`);
  if (fs.statSync(abs).isDirectory()) throw new Error(`Path is a directory (use list_dir): ${params.path}`);

  const raw = fs.readFileSync(abs, "utf-8");
  const limit = Math.min(40000, Math.max(500, Math.floor(params.maxChars || 16000)));
  const hasLineRange = params.startLine !== undefined || params.endLine !== undefined;

  if (!hasLineRange && raw.length <= limit) {
    const totalLines = raw.length === 0 ? 0 : raw.split(/\r?\n/).length;
    return {
      text: raw,
      totalLines,
      startLine: 1,
      endLine: Math.max(1, totalLines),
      totalChars: raw.length,
      truncated: false,
      readRangeKey: "",
    };
  }

  const lines = raw.split(/\r?\n/);
  const totalLines = lines.length;
  const start = Math.max(1, Math.min(totalLines || 1, Math.floor(params.startLine ?? 1)));
  const requestedEnd =
    params.endLine !== undefined
      ? Math.max(start, Math.min(totalLines || 1, Math.floor(params.endLine)))
      : totalLines;

  const outLines: string[] = [];
  let charCount = 0;
  let actualEnd = start - 1;
  let truncatedByChars = false;
  for (let ln = start; ln <= requestedEnd; ln++) {
    const formatted = `${ln}: ${lines[ln - 1] ?? ""}`;
    if (outLines.length > 0 && charCount + formatted.length + 1 > limit) {
      truncatedByChars = true;
      break;
    }
    outLines.push(formatted);
    charCount += formatted.length + 1;
    actualEnd = ln;
  }

  const truncated = truncatedByChars || actualEnd < totalLines;
  const footer = truncated
    ? `\n\n[...已返回第 ${start}-${actualEnd} 行（共 ${totalLines} 行，${raw.length} 字符）。继续阅读请调用 read(path="${params.path}", startLine=${actualEnd + 1}, endLine=${Math.min(totalLines, actualEnd + 200)})]`
    : "";
  const header = `[File: ${params.path} | Lines ${start}-${actualEnd} / ${totalLines} | ${raw.length} chars]\n`;
  return {
    text: `${header}${outLines.join("\n")}${footer}`,
    totalLines,
    startLine: start,
    endLine: Math.max(start, actualEnd),
    totalChars: raw.length,
    truncated,
    readRangeKey: `#L${start}-${Math.max(start, actualEnd)}`,
  };
}

const SKIP_WALK_DIRS = new Set([".git", "node_modules", "venv", ".venv", "__pycache__", ".studio"]);

/**
 * Cross-platform directory listing jailed to `PROJECT_ROOT` (eliminates POSIX `ls`/`find` errors on Windows).
 */
export function listProjectDir(
  projectRoot: string,
  params?: { path?: string; maxDepth?: number; ext?: string; maxEntries?: number },
): { entries: { rel: string; kind: "dir" | "file"; bytes?: number }[]; truncated: boolean; baseRel: string } {
  const target = params?.path?.trim() || ".";
  const { inside, abs, rel: baseRel } = resolveInsideProject(projectRoot, target);
  if (!inside) throw new Error(`Path escapes PROJECT_ROOT: ${target}`);
  if (!fs.existsSync(abs)) throw new Error(`Directory not found: ${target}`);
  if (!fs.statSync(abs).isDirectory()) throw new Error(`Path is not a directory: ${target}`);

  const maxDepth = Math.max(1, Math.min(5, Math.floor(params?.maxDepth ?? 2)));
  const maxEntries = Math.max(10, Math.min(500, Math.floor(params?.maxEntries ?? 120)));
  const extFilter = params?.ext
    ? new Set(
        params.ext
          .split(",")
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean)
          .map((e) => (e.startsWith(".") ? e : `.${e}`)),
      )
    : null;

  const entries: { rel: string; kind: "dir" | "file"; bytes?: number }[] = [];
  let truncated = false;
  const rootAbs = path.resolve(projectRoot);

  const walk = (curr: string, depth: number) => {
    if (truncated || depth > maxDepth) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(curr, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const item of items) {
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }
      if (item.isDirectory() && SKIP_WALK_DIRS.has(item.name)) continue;
      const full = path.join(curr, item.name);
      const rel = path.relative(rootAbs, full).replace(/\\/g, "/");
      if (item.isDirectory()) {
        if (!extFilter) {
          entries.push({ rel: `${rel}/`, kind: "dir" });
        }
        if (depth < maxDepth) walk(full, depth + 1);
      } else {
        if (extFilter && !extFilter.has(path.extname(item.name).toLowerCase())) continue;
        let bytes = 0;
        try {
          bytes = fs.statSync(full).size;
        } catch {
          // ignore
        }
        entries.push({ rel, kind: "file", bytes });
      }
    }
  };

  walk(abs, 1);
  return { entries, truncated, baseRel };
}

const BINARY_EXTS = new Set([
  ".blend", ".blend1", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".exr", ".hdr",
  ".mp4", ".mov", ".mkv", ".wav", ".ogg", ".mp3", ".flac", ".zip", ".7z", ".gz",
  ".db", ".db-wal", ".db-shm", ".exe", ".dll", ".pyd", ".so", ".ttf", ".woff2", ".ico", ".pdf",
]);

/**
 * Cross-platform text/regex search jailed to `PROJECT_ROOT` (eliminates Windows `grep`/`findstr` failures).
 */
export function grepProjectFiles(
  projectRoot: string,
  params: {
    pattern: string;
    path?: string;
    isRegex?: boolean;
    caseSensitive?: boolean;
    includeExt?: string;
    maxMatches?: number;
  },
): { matches: { rel: string; line: number; text: string }[]; scannedFiles: number; truncated: boolean } {
  const pat = String(params.pattern || "");
  if (!pat) throw new Error("pattern must not be empty");
  const target = params.path?.trim() || ".";
  const { inside, abs } = resolveInsideProject(projectRoot, target);
  if (!inside) throw new Error(`Path escapes PROJECT_ROOT: ${target}`);
  if (!fs.existsSync(abs)) throw new Error(`Target path not found: ${target}`);

  const flags = params.caseSensitive ? "" : "i";
  const regex = params.isRegex ? new RegExp(pat, flags) : null;
  const needle = params.caseSensitive ? pat : pat.toLowerCase();
  const maxMatches = Math.max(1, Math.min(200, Math.floor(params.maxMatches ?? 60)));
  const extFilter = params.includeExt
    ? new Set(
        params.includeExt
          .split(",")
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean)
          .map((e) => (e.startsWith(".") ? e : `.${e}`)),
      )
    : null;

  const matches: { rel: string; line: number; text: string }[] = [];
  let scannedFiles = 0;
  let truncated = false;
  const rootAbs = path.resolve(projectRoot);

  const scanFile = (filePath: string) => {
    if (truncated) return;
    const ext = path.extname(filePath).toLowerCase();
    if (BINARY_EXTS.has(ext)) return;
    if (extFilter && !extFilter.has(ext)) return;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return;
    }
    if (stat.size > 2 * 1024 * 1024) return;
    let content: string;
    try {
      content = fs.readFileSync(filePath, "utf-8");
    } catch {
      return;
    }
    scannedFiles += 1;
    const rel = path.relative(rootAbs, filePath).replace(/\\/g, "/");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const hit = regex
        ? regex.test(line)
        : (params.caseSensitive ? line : line.toLowerCase()).includes(needle);
      if (hit) {
        matches.push({ rel, line: i + 1, text: line.trim().slice(0, 200) });
        if (matches.length >= maxMatches) {
          truncated = true;
          return;
        }
      }
    }
  };

  const walk = (curr: string, depth: number) => {
    if (truncated || depth > 8) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(curr, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const item of items) {
      if (truncated) return;
      if (item.isDirectory()) {
        if (SKIP_WALK_DIRS.has(item.name)) continue;
        walk(path.join(curr, item.name), depth + 1);
      } else {
        scanFile(path.join(curr, item.name));
      }
    }
  };

  if (fs.statSync(abs).isDirectory()) {
    walk(abs, 0);
  } else {
    scanFile(abs);
  }

  return { matches, scannedFiles, truncated };
}

/**
 * Build a guardrail-validated `tools/q.py` headless Blender invocation (`-b -Y --factory-startup`)
 * without shell quoting hazards or Windows PowerShell NativeCommandError pitfalls.
 */
export function buildStructuredBlenderInvocation(
  projectRoot: string,
  role: BotRole,
  params: { mode: "cpu" | "gpu"; script: string; args?: string[]; prio?: boolean },
):
  | { ok: true; exe: string; argv: string[]; display: string }
  | { ok: false; code: string; reason: string } {
  const mode = params.mode === "gpu" ? "gpu" : "cpu";
  const scriptInput = String(params.script || "").trim();
  if (!scriptInput) {
    return { ok: false, code: "INVALID_SCRIPT", reason: "script 参数不能为空（例如 core/check.py 或 work/AREA/build.py）。" };
  }
  const { inside, abs: scriptAbs, rel: scriptRel } = resolveInsideProject(projectRoot, scriptInput);
  if (!inside) {
    return { ok: false, code: "PATH_FENCE_OUTSIDE_ROOT", reason: `脚本路径超出项目根目录：${scriptInput}` };
  }
  if (role.id !== "DIRECTOR" && role.id !== "ASM" && /^render\/(freeze|batch)\.py$/i.test(scriptRel)) {
    return {
      ok: false,
      code: "COMMAND_FENCE_DIRECTOR_ONLY",
      reason: `[命令围栏已拦截] 仅总控导演（DIRECTOR）或总装技师（ASM）可执行 ${scriptRel}。`,
    };
  }
  if (role.id === "CRITIC" && /^work\/[^/]+\/build[^/]*\.py$/i.test(scriptRel)) {
    return {
      ok: false,
      code: "COMMAND_FENCE_CRITIC_READONLY",
      reason: `[命令围栏已拦截] 对抗审片角色（CRITIC）对场景严格只读，严禁运行 ${scriptRel}。`,
    };
  }
  const qPyAbs = path.join(path.resolve(projectRoot), "tools", "q.py");
  if (!fs.existsSync(qPyAbs)) {
    return { ok: false, code: "MISSING_QUEUE", reason: "项目缺少 tools/q.py 队列脚本。" };
  }
  if (!fs.existsSync(scriptAbs)) {
    return { ok: false, code: "MISSING_SCRIPT", reason: `目标脚本不存在：${scriptRel}` };
  }
  const py = resolveProjectPython(projectRoot);
  if (!py) {
    return { ok: false, code: "MISSING_PYTHON", reason: "未找到项目 Python 解释器。" };
  }
  const cleanArgs = Array.isArray(params.args) ? params.args.map((a) => String(a)) : [];
  const argv = [
    qPyAbs,
    mode,
    ...(params.prio ? ["--prio"] : []),
    "--",
    "blender",
    "-b",
    "-Y",
    "--factory-startup",
    "--python",
    scriptAbs,
    ...(cleanArgs.length > 0 ? ["--", ...cleanArgs] : []),
  ];
  const display = `python tools/q.py ${mode}${params.prio ? " --prio" : ""} -- blender -b -Y --factory-startup --python ${scriptRel}${cleanArgs.length ? " -- " + cleanArgs.join(" ") : ""}`;
  return { ok: true, exe: py, argv, display };
}

/**
 * Native filesystem-atomic team mailbox compatible with `tools/msg.py` (`board/inbox/<BOX>/`),
 * accepting both Harness bot IDs (aliasing DIRECTOR <-> MANAGER) and `config.json["agents"]`
 * without shell quoting failures or "Unknown sender" errors.
 */
export function handleBoardMail(
  projectRoot: string,
  role: BotRole,
  allBotIds: string[],
  params: { action: "read" | "send" | "status"; to?: string; message?: string; includeRead?: boolean; mailbox?: string },
): { ok: boolean; text: string; details?: Record<string, unknown> } {
  const rootAbs = path.resolve(projectRoot);
  const inboxRoot = path.join(rootAbs, "board", "inbox");
  const statusRoot = path.join(rootAbs, "board", "status");

  const cfgAgents = new Set<string>();
  const cfgPath = path.join(rootAbs, "config.json");
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
      if (Array.isArray(cfg?.agents)) {
        for (const a of cfg.agents) cfgAgents.add(String(a).trim().toUpperCase());
      }
      if (Array.isArray(cfg?.scene_areas)) {
        for (const a of cfg.scene_areas) cfgAgents.add(String(a).trim().toUpperCase());
      }
    } catch {
      // ignore
    }
  }
  const knownRecipients = new Set<string>([
    ...allBotIds.map((id) => id.toUpperCase()),
    ...cfgAgents,
    "MANAGER",
    "DIRECTOR",
  ]);

  const ownBoxes = new Set<string>([
    role.id.toUpperCase(),
    ...(role.id === "DIRECTOR" ? ["MANAGER"] : []),
    ...role.areas.map((a) => a.toUpperCase()),
  ]);

  if (params.action === "status") {
    const boxes = Array.from(knownRecipients).sort();
    const lines = ["=== Team Mailbox & Status Board ==="];
    for (const box of boxes) {
      const d = path.join(inboxRoot, box);
      let unread = 0;
      if (fs.existsSync(d)) {
        try {
          unread = fs.readdirSync(d).filter((f) => f.endsWith(".txt")).length;
        } catch {
          // ignore
        }
      }
      const st = path.join(statusRoot, `${box}.md`);
      const stInfo = fs.existsSync(st)
        ? `updated ${new Date(fs.statSync(st).mtimeMs).toISOString().slice(0, 16).replace("T", " ")}`
        : "no status file";
      if (unread > 0 || fs.existsSync(st) || cfgAgents.has(box)) {
        lines.push(`  ${box.padEnd(14)} unread=${String(unread).padEnd(3)} status=${stInfo}`);
      }
    }
    return { ok: true, text: lines.join("\n") };
  }

  if (params.action === "send") {
    const rawTo = String(params.to || "").trim().toUpperCase();
    const body = String(params.message || "").trim();
    if (!rawTo || !body) {
      return { ok: false, text: "send 需要提供非空的 to 与 message 参数。" };
    }
    const senderLabel = role.id === "DIRECTOR" ? "MANAGER" : role.areas.length === 1 ? role.areas[0] : role.id;
    const targets =
      rawTo === "ALL"
        ? Array.from(knownRecipients).filter((x) => !ownBoxes.has(x))
        : rawTo
            .split(",")
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean);
    if (targets.length === 0) {
      return { ok: false, text: "未解析出任何收件人。" };
    }

    const ts = (Date.now() / 1000).toFixed(3);
    const uidPart = Math.random().toString(16).slice(2, 6);
    const delivered: string[] = [];
    for (const dst of targets) {
      if (!/^[A-Z0-9_-]+$/.test(dst)) continue;
      const targetDir = path.join(inboxRoot, dst);
      fs.mkdirSync(targetDir, { recursive: true });
      const tmp = path.join(targetDir, `.${ts}-${senderLabel}-${uidPart}.tmp`);
      const finalFile = path.join(targetDir, `${ts}-${senderLabel}-${uidPart}.txt`);
      fs.writeFileSync(tmp, body, "utf-8");
      fs.renameSync(tmp, finalFile);
      delivered.push(dst);
    }
    return {
      ok: true,
      text: `sent from ${senderLabel} to ${delivered.join(", ")}`,
      details: { from: senderLabel, delivered },
    };
  }

  // action === "read"
  const requestedBox = params.mailbox?.trim().toUpperCase();
  const boxesToRead = requestedBox
    ? ownBoxes.has(requestedBox) || role.id === "DIRECTOR"
      ? [requestedBox]
      : Array.from(ownBoxes)
    : Array.from(ownBoxes);

  const chunks: string[] = [];
  let count = 0;
  for (const box of boxesToRead) {
    const d = path.join(inboxRoot, box);
    if (!fs.existsSync(d)) continue;
    const files = fs
      .readdirSync(d)
      .filter((f) => f.endsWith(".txt") || (params.includeRead && f.endsWith(".read")))
      .sort();
    for (const f of files) {
      const full = path.join(d, f);
      const isUnread = f.endsWith(".txt");
      const stem = f.replace(/\.(txt|read)$/, "");
      const parts = stem.split("-");
      const sender = parts[1] || "?";
      const body = fs.readFileSync(full, "utf-8");
      chunks.push(`--- [${isUnread ? "NEW" : "READ"} -> ${box}] from ${sender}\n${body}`);
      if (isUnread) {
        try {
          fs.renameSync(full, full.replace(/\.txt$/, ".read"));
        } catch {
          // ignore rename race
        }
      }
      count += 1;
    }
  }
  chunks.push(`(${count} messages in ${boxesToRead.join(", ")})`);
  return { ok: true, text: chunks.join("\n\n"), details: { count, boxes: boxesToRead } };
}

export class CinemaHarnessRuntime {
  public projectRoot: string;
  public bots = new Map<string, BotRuntimeState>();
  public readonly pipeline: CinemaPipelineRunner;
  public globalConfig: {
    high: ProviderConfig;
    fast: ProviderConfig;
    fallbackVision?: ProviderConfig;
  };
  public providerProfiles = new Map<string, ProviderEndpointProfile>();
  private providerKeys = new Map<string, string>(); // Strictly in-memory ONLY; NEVER persisted

  private packId: string;
  public activePreset: CrewPresetId;
  private persistEnabled: boolean;
  private watchEnabled: boolean;
  private syncGlobalPrefs: boolean;
  private savedBotEndpoints = new Map<string, Omit<ProviderConfig, "apiKey">>();
  private subBotExecutor?: (botId: string, prompt: string) => Promise<SubBotExecutionResult>;
  private fallbackVisionExecutor?: (
    botId: string,
    prompt: string,
    fallbackModel: ProviderConfig,
  ) => Promise<SubBotExecutionResult>;
  private concurrencyProbeExecutor?: (ctx: ConcurrencyProbeContext) => Promise<ConcurrencyProbeOutcome>;
  private store: SqliteHarnessStore | null = null;
  private watcher: ProjectFileWatcher;
  private listeners = new Set<SseListener>();
  private dispatches = new Map<string, DispatchRecord>();
  private pendingDispatches = new Map<string, Promise<DispatchRunResult>>();
  private activeDispatchIds = new Set<string>();
  private queuedDispatches = new Map<string, { botId: string; botName: string; queuedAt: number }>();
  private maxConcurrentDispatches: number;
  private maxToolCallsPerTurnOverride?: number;
  private requireGreyboxApproval: boolean;
  private dispatchSemaphore: AsyncSemaphore;
  private providerSemaphores = new Map<string, AsyncSemaphore>();
  private directorDispatchCount = 0;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private dbBootstrapped = false;
  private dirtyMeta = false;
  private dirtyMessageBots = new Set<string>();
  private pendingEventsByBot = new Map<string, ConsoleEvent[]>();

  constructor(projectRoot: string, options: HarnessRuntimeOptions = {}) {
    this.projectRoot = projectRoot && projectRoot.trim() ? path.resolve(projectRoot) : "";
    this.packId = options.packId || "blender-pov";
    this.activePreset = options.preset || "cinema-22";
    this.persistEnabled = options.persist !== false;
    this.watchEnabled = options.watchFiles !== false;
    this.syncGlobalPrefs = options.syncGlobalPrefs === true;
    this.subBotExecutor = options.subBotExecutor;
    this.fallbackVisionExecutor = options.fallbackVisionExecutor;
    this.concurrencyProbeExecutor = options.concurrencyProbeExecutor;
    this.requireGreyboxApproval = options.requireGreyboxApproval === true;
    if (
      typeof options.maxToolCallsPerTurn === "number" &&
      Number.isFinite(options.maxToolCallsPerTurn) &&
      options.maxToolCallsPerTurn >= 1
    ) {
      this.maxToolCallsPerTurnOverride = Math.round(options.maxToolCallsPerTurn);
    }
    this.maxConcurrentDispatches = Math.max(
      1,
      Math.min(
        MAX_ALLOWED_CONCURRENT_DISPATCHES,
        Math.round(options.maxConcurrentDispatches ?? DEFAULT_MAX_CONCURRENT_DISPATCHES),
      ),
    );
    this.dispatchSemaphore = new AsyncSemaphore(this.maxConcurrentDispatches);

    this.globalConfig = {
      high: {
        provider: process.env.HC_HIGH_PROVIDER || "stepfun",
        modelId: process.env.HC_HIGH_MODEL || "step-5",
        baseUrl: process.env.HC_HIGH_BASE_URL || "https://api.stepfun.com/v1",
        mode: "builtin",
      },
      fast: {
        provider: process.env.HC_FAST_PROVIDER || "stepfun",
        modelId: process.env.HC_FAST_MODEL || "step-2-mini",
        baseUrl: process.env.HC_FAST_BASE_URL || "https://api.stepfun.com/v1",
        mode: "builtin",
      },
      ...(process.env.HC_FALLBACK_VISION_PROVIDER && process.env.HC_FALLBACK_VISION_MODEL
        ? {
            fallbackVision: {
              provider: process.env.HC_FALLBACK_VISION_PROVIDER,
              modelId: process.env.HC_FALLBACK_VISION_MODEL,
              ...(process.env.HC_FALLBACK_VISION_BASE_URL
                ? { baseUrl: process.env.HC_FALLBACK_VISION_BASE_URL }
                : {}),
              mode: "builtin" as const,
            },
          }
        : {}),
    };

    this.seedDefaultProviderProfiles();
    if (this.syncGlobalPrefs) {
      this.hydrateFromUserPrefs();
    }

    this.pipeline = new CinemaPipelineRunner(
      () => this.projectRoot,
      (type, data) => this.emit(type, data),
    );

    this.watcher = new ProjectFileWatcher((reason) => {
      this.emit("state_dirty", { source: "watcher", reason });
    });

    this.initRoster();
    this.attachProjectStoreAndWatcher();
  }

  private seedDefaultProviderProfiles(): void {
    const initialIds = ["stepfun", "deepseek", "openai", "anthropic", "google", "ollama"];
    for (const id of initialIds) {
      const seed = CURATED_PROVIDER_MAP.get(id);
      if (!seed) continue;
      this.providerProfiles.set(id, {
        id: seed.id,
        label: seed.label,
        mode: "builtin",
        ...(seed.api ? { api: seed.api } : {}),
        baseUrl: seed.baseUrl,
        models: [...seed.defaultModels],
        envVars: [...seed.envVars],
        defaultModelId: seed.defaultModels[0],
      });
    }
  }

  private hydrateFromUserPrefs(): void {
    const prefs = readUserPrefs();
    if (prefs.defaultModelConfig?.high) {
      this.globalConfig.high = {
        ...this.globalConfig.high,
        ...stripApiKey(prefs.defaultModelConfig.high),
      };
    }
    if (prefs.defaultModelConfig?.fast) {
      this.globalConfig.fast = {
        ...this.globalConfig.fast,
        ...stripApiKey(prefs.defaultModelConfig.fast),
      };
    }
    if (prefs.defaultModelConfig?.fallbackVision?.provider && prefs.defaultModelConfig?.fallbackVision?.modelId) {
      this.globalConfig.fallbackVision = {
        ...stripApiKey(prefs.defaultModelConfig.fallbackVision),
      };
    }
    if (Array.isArray(prefs.providerProfiles)) {
      for (const prof of prefs.providerProfiles) {
        if (prof?.id) {
          this.providerProfiles.set(prof.id, {
            id: String(prof.id),
            label: String(prof.label || prof.id),
            mode: prof.mode === "custom" ? "custom" : "builtin",
            ...(prof.api ? { api: prof.api } : {}),
            baseUrl: String(prof.baseUrl || getDefaultBaseUrl(prof.id)),
            models: Array.isArray(prof.models) ? prof.models.map(String).filter(Boolean) : [],
            envVars: Array.isArray(prof.envVars) ? prof.envVars.map(String) : getProviderEnvVars(prof.id),
            ...(prof.defaultModelId ? { defaultModelId: String(prof.defaultModelId) } : {}),
            ...(typeof prof.maxConcurrency === "number" && prof.maxConcurrency > 0
              ? { maxConcurrency: Math.min(32, Math.round(prof.maxConcurrency)) }
              : {}),
          });
        }
      }
    }
    if (
      typeof prefs.maxConcurrentDispatches === "number" &&
      Number.isFinite(prefs.maxConcurrentDispatches) &&
      prefs.maxConcurrentDispatches >= 1
    ) {
      this.maxConcurrentDispatches = Math.min(
        MAX_ALLOWED_CONCURRENT_DISPATCHES,
        Math.round(prefs.maxConcurrentDispatches),
      );
      this.dispatchSemaphore.setLimit(this.maxConcurrentDispatches);
    }
    if (prefs.botEndpoints && typeof prefs.botEndpoints === "object") {
      for (const [botId, cfg] of Object.entries(prefs.botEndpoints)) {
        if (cfg && cfg.provider && cfg.modelId) {
          this.savedBotEndpoints.set(botId.toUpperCase(), stripApiKey(cfg));
        }
      }
    }
  }

  private saveGlobalModelPrefs(): void {
    if (!this.syncGlobalPrefs) return;
    const botEndpoints: Record<string, Omit<ProviderConfig, "apiKey">> = {};
    for (const [id, cfg] of this.savedBotEndpoints) {
      botEndpoints[id] = stripApiKey(cfg);
    }
    for (const [id, bot] of this.bots) {
      botEndpoints[id] = stripApiKey(bot.providerConfig);
    }
    try {
      writeUserPrefs({
        providerProfiles: Array.from(this.providerProfiles.values()),
        defaultModelConfig: {
          high: stripApiKey(this.globalConfig.high),
          fast: stripApiKey(this.globalConfig.fast),
          ...(this.globalConfig.fallbackVision?.provider && this.globalConfig.fallbackVision?.modelId
            ? { fallbackVision: stripApiKey(this.globalConfig.fallbackVision) }
            : {}),
        },
        botEndpoints,
        maxConcurrentDispatches: this.maxConcurrentDispatches,
      });
    } catch {
      // non-fatal preference write error
    }
  }

  private ensureProviderProfileExists(cfg: ProviderConfig): void {
    const id = cfg.provider?.trim();
    if (!id) return;
    const existing = this.providerProfiles.get(id);
    if (existing) {
      if (cfg.modelId && !existing.models.includes(cfg.modelId)) {
        existing.models = [...existing.models, cfg.modelId];
      }
      return;
    }
    const seed = CURATED_PROVIDER_MAP.get(id);
    this.providerProfiles.set(id, {
      id,
      label: seed?.label || id,
      mode: cfg.mode === "custom" ? "custom" : seed || (getProviders() as string[]).includes(id) ? "builtin" : "custom",
      ...(cfg.api || seed?.api ? { api: cfg.api || seed?.api } : {}),
      baseUrl: cfg.baseUrl?.trim() || getDefaultBaseUrl(id),
      models: cfg.modelId ? [cfg.modelId] : seed?.defaultModels ? [...seed.defaultModels] : [],
      envVars: getProviderEnvVars(id),
      ...(cfg.modelId ? { defaultModelId: cfg.modelId } : {}),
    });
  }

  public resolveProviderKeyInfo(provider: string): {
    apiKey: string | undefined;
    source: Exclude<KeySource, "bot_dedicated">;
    envDetected: boolean;
    envVars: string[];
  } {
    const p = provider.trim();
    const envVars = getProviderEnvVars(p);
    if (p === "ollama") {
      return { apiKey: "ollama", source: "none_required", envDetected: false, envVars: [] };
    }
    const envKey = resolveEnvKey(p);
    const poolKey = this.providerKeys.get(p)?.trim();
    if (poolKey) {
      return { apiKey: poolKey, source: "provider_pool", envDetected: Boolean(envKey), envVars };
    }
    // Backwards compatibility with legacy globalConfig tier keys
    if (this.globalConfig.high.provider === p && this.globalConfig.high.apiKey?.trim()) {
      return {
        apiKey: this.globalConfig.high.apiKey.trim(),
        source: "provider_pool",
        envDetected: Boolean(envKey),
        envVars,
      };
    }
    if (this.globalConfig.fast.provider === p && this.globalConfig.fast.apiKey?.trim()) {
      return {
        apiKey: this.globalConfig.fast.apiKey.trim(),
        source: "provider_pool",
        envDetected: Boolean(envKey),
        envVars,
      };
    }
    if (envKey) {
      return { apiKey: envKey, source: "env", envDetected: true, envVars };
    }
    return { apiKey: undefined, source: "missing", envDetected: false, envVars };
  }

  public resolveBotKeyInfo(
    bot: BotRuntimeState,
    providerOverride?: string,
  ): {
    apiKey: string | undefined;
    source: KeySource;
    envDetected: boolean;
    envVars: string[];
  } {
    const provider = (providerOverride || bot.providerConfig.provider || "").trim();
    const dedicated = bot.providerConfig.apiKey?.trim();
    const provInfo = this.resolveProviderKeyInfo(provider);
    if (dedicated) {
      return {
        apiKey: dedicated,
        source: "bot_dedicated",
        envDetected: provInfo.envDetected,
        envVars: provInfo.envVars,
      };
    }
    return provInfo;
  }

  /**
   * Defer Pi Agent teardown when the bot is actively mid-turn / mid-tool-call.
   * Nulling `bot.agent` while `agent.prompt()` is still running causes `agent.subscribe()`
   * (`if (bot.agent !== agent) return`) to drop tool_end, assistant reply, and agent_end,
   * leaving the bot permanently stuck in `status = "working"`.
   */
  private scheduleAgentRebuild(bot: BotRuntimeState): void {
    if (bot.status === "working" || bot.agent?.state.isStreaming) {
      bot.pendingAgentRebuild = true;
      return;
    }
    bot.agent = null;
    bot.pendingAgentRebuild = false;
  }

  private finalizeWorkingState(bot: BotRuntimeState): void {
    bot.workingStartedAt = null;
    bot.liveToolName = null;
    bot.emptyTurnRecoveries = 0;
    if (bot.pendingAgentRebuild) {
      bot.agent = null;
      bot.pendingAgentRebuild = false;
    }
  }

  private refreshBotsForProvider(providerId: string): void {
    const target = providerId.trim();
    for (const bot of this.bots.values()) {
      if (bot.providerConfig.provider === target) {
        this.scheduleAgentRebuild(bot);
        if (bot.status === "needs_input" && this.resolveBotKeyInfo(bot).apiKey) {
          bot.status = "idle";
          bot.lastError = null;
        }
      }
    }
  }

  private createBotState(role: BotRole): BotRuntimeState {
    const mainBranch: BotBranch = {
      id: "main",
      label: "main",
      parentBranchId: null,
      createdAt: Date.now(),
      messages: [],
      events: [
        {
          id: uid("evt"),
          ts: Date.now(),
          botId: role.id,
          branchId: "main",
          kind: "system",
          title: `Pi 内核就绪 · 已挂载角色约束 [${role.skillName}]`,
          body: `写路径白名单：${role.allowedWritePrefixes.join("、")}\n强制门禁：${role.requiredGate} ｜ 角色预算上限：$${role.budgetUsd.toFixed(2)}`,
        },
      ],
    };
    const savedEndpoint = this.savedBotEndpoints.get(role.id.toUpperCase());
    const initialDefault = role.modelTier === "high" ? this.globalConfig.high : this.globalConfig.fast;
    const providerConfig: ProviderConfig = savedEndpoint
      ? { ...stripApiKey(savedEndpoint) }
      : { ...stripApiKey(initialDefault) };
    return {
      role: structuredClone(role),
      status: "idle",
      activeBranchId: "main",
      branches: new Map([["main", mainBranch]]),
      agent: null,
      pendingAgentRebuild: false,
      emptyTurnRecoveries: 0,
      turnToolCallCount: 0,
      consecutiveReadCounts: new Map<string, number>(),
      workingStartedAt: null,
      liveToolName: null,
      liveActivity: "",
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      guardrailBlocks: 0,
      currentRunGuardrailBlocks: 0,
      lastError: null,
      hasCustomModel: Boolean(savedEndpoint),
      providerConfig,
      thinkingLevel: role.modelTier === "high" ? "medium" : "low",
      extraSystemPrompt: "",
    };
  }

  private initRoster(): void {
    this.bots.clear();
    const roster = loadPackRoster(this.packId, this.activePreset);
    for (const role of roster) {
      this.bots.set(role.id, this.createBotState(role));
    }
  }

  /**
   * Switch active crew preset (`cinema-22` full film department crew vs `compact-7` lean crew)
   * while preserving overlapping agents' histories/costs/endpoints and all custom builder bots.
   */
  public switchPreset(nextPreset: CrewPresetId): { ok: boolean; preset: CrewPresetId; count: number } {
    const clean: CrewPresetId = nextPreset === "compact-7" ? "compact-7" : "cinema-22";
    const prevBots = new Map(this.bots);
    this.activePreset = clean;
    this.bots.clear();

    const presetRoles = loadPackRoster(this.packId, clean);
    for (const def of presetRoles) {
      const existing = prevBots.get(def.id);
      if (existing) {
        existing.role = {
          ...existing.role,
          department: def.department,
          wave: def.wave,
          upstreamIds: def.upstreamIds,
          outputArtifacts: def.outputArtifacts,
          isAdversarialSubAgent: def.isAdversarialSubAgent,
          title: def.title,
        };
        this.bots.set(def.id, existing);
      } else {
        this.bots.set(def.id, this.createBotState(def));
      }
    }

    for (const [id, b] of prevBots) {
      if (b.role.isCustom && !this.bots.has(id)) {
        this.bots.set(id, b);
      }
    }

    this.persistNow();
    this.emit("roster_updated", this.getRosterSummary());
    this.emit("state_dirty", { source: "preset", preset: clean });
    return { ok: true, preset: clean, count: this.bots.size };
  }

  /**
   * Synchronize the active crew roster, write path fences, and completion gates directly to the
   * project's `config.json["scene_areas"]` (or an explicit area list), preserving existing bot
   * histories/costs/endpoints and removing only idle unused template-zone bots.
   */
  public syncRosterToProjectAreas(options?: {
    areas?: string[];
    mode?: "per-area" | "compact";
    persist?: boolean;
  }): { ok: boolean; areas: string[]; count: number; added: string[]; pruned: string[]; error?: string } {
    const rawAreas =
      Array.isArray(options?.areas) && options.areas.length > 0
        ? options.areas
        : readProjectSceneAreas(this.projectRoot);
    const areas = Array.from(
      new Set(rawAreas.map((a) => String(a || "").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "")).filter(Boolean)),
    );
    if (areas.length === 0) {
      return {
        ok: false,
        areas: [],
        count: this.bots.size,
        added: [],
        pruned: [],
        error: "未在 config.json 中检测到 scene_areas，且未传入区域列表。",
      };
    }

    const prevBots = new Map(this.bots);
    const targetRoles = buildRolesForProjectAreas(areas, this.activePreset, this.packId, options?.mode);
    const targetIds = new Set(targetRoles.map((r) => r.id.toUpperCase()));
    const added: string[] = [];
    const pruned: string[] = [];

    this.bots.clear();
    for (const def of targetRoles) {
      const existing = prevBots.get(def.id);
      if (existing) {
        existing.role = {
          ...existing.role,
          name: def.name,
          title: def.title,
          department: def.department,
          wave: def.wave,
          upstreamIds: def.upstreamIds,
          outputArtifacts: def.outputArtifacts,
          isAdversarialSubAgent: def.isAdversarialSubAgent,
          areas: [...def.areas],
          allowedWritePrefixes: [...def.allowedWritePrefixes],
          requiredGate: def.requiredGate,
          description: def.description,
        };
        this.scheduleAgentRebuild(existing);
        this.bots.set(def.id, existing);
      } else {
        this.bots.set(def.id, this.createBotState(def));
        added.push(def.id);
      }
    }

    // Preserve any existing bot that has real work history/cost; prune only idle unused template bots
    for (const [id, b] of prevBots) {
      if (targetIds.has(id.toUpperCase())) continue;
      const hasWork =
        b.costUsd > 0 ||
        Array.from(b.branches.values()).some((br) => br.messages.length > 0);
      if (hasWork) {
        this.bots.set(id, b);
      } else {
        pruned.push(id);
      }
    }

    if (options?.persist !== false) {
      this.persistNow();
    }
    this.emit("roster_updated", this.getRosterSummary());
    this.emit("state_dirty", { source: "sync_areas", areas });
    return { ok: true, areas, count: this.bots.size, added, pruned };
  }

  private attachProjectStoreAndWatcher(): void {
    this.store?.close();
    this.store = null;
    this.watcher.close();
    this.dispatches.clear();
    this.pendingDispatches.clear();
    this.activeDispatchIds.clear();
    this.queuedDispatches.clear();
    this.dbBootstrapped = false;
    this.dirtyMeta = false;
    this.dirtyMessageBots.clear();
    this.pendingEventsByBot.clear();

    if (!this.projectRoot || !fs.existsSync(this.projectRoot)) return;

    this.store = new SqliteHarnessStore(this.projectRoot);
    const persisted = this.store.loadState(this.persistEnabled);
    if (persisted) {
      this.hydratePersistedState(persisted);
      if (fs.existsSync(this.store.dbPath)) {
        this.dbBootstrapped = true;
      }
    } else {
      // Fresh project without persisted harness.db: auto-align crew to custom config.json["scene_areas"]
      const projAreas = readProjectSceneAreas(this.projectRoot);
      if (hasCustomSceneAreas(projAreas)) {
        this.syncRosterToProjectAreas({ areas: projAreas, persist: false });
      }
    }

    for (const rec of this.store.listDispatches(50)) {
      this.dispatches.set(rec.dispatchId, rec);
    }

    if (this.watchEnabled) {
      this.watcher.watch(this.projectRoot);
    }
  }

  private hydratePersistedState(state: PersistedHarnessState): void {
    // Preserve any in-memory API keys while restoring model routing metadata
    const prevFbKey = this.globalConfig.fallbackVision?.apiKey;
    const restoredFb =
      state.globalConfig.fallbackVision?.provider && state.globalConfig.fallbackVision?.modelId
        ? {
            ...state.globalConfig.fallbackVision,
            ...(prevFbKey ? { apiKey: prevFbKey } : {}),
          }
        : this.globalConfig.fallbackVision;
    this.globalConfig = {
      high: { ...state.globalConfig.high, ...(this.globalConfig.high.apiKey ? { apiKey: this.globalConfig.high.apiKey } : {}) },
      fast: { ...state.globalConfig.fast, ...(this.globalConfig.fast.apiKey ? { apiKey: this.globalConfig.fast.apiKey } : {}) },
      ...(restoredFb ? { fallbackVision: restoredFb } : {}),
    };

    if (Array.isArray(state.providerProfiles)) {
      for (const prof of state.providerProfiles) {
        if (prof?.id) {
          this.providerProfiles.set(prof.id, {
            id: String(prof.id),
            label: String(prof.label || prof.id),
            mode: prof.mode === "custom" ? "custom" : "builtin",
            ...(prof.api ? { api: prof.api } : {}),
            baseUrl: String(prof.baseUrl || getDefaultBaseUrl(prof.id)),
            models: Array.isArray(prof.models) ? prof.models.map(String).filter(Boolean) : [],
            envVars: Array.isArray(prof.envVars) ? prof.envVars.map(String) : getProviderEnvVars(prof.id),
            ...(prof.defaultModelId ? { defaultModelId: String(prof.defaultModelId) } : {}),
            ...(typeof prof.maxConcurrency === "number" && prof.maxConcurrency > 0
              ? { maxConcurrency: Math.min(32, Math.round(prof.maxConcurrency)) }
              : {}),
          });
        }
      }
    }
    if (
      typeof state.maxConcurrentDispatches === "number" &&
      Number.isFinite(state.maxConcurrentDispatches) &&
      state.maxConcurrentDispatches >= 1
    ) {
      this.maxConcurrentDispatches = Math.min(
        MAX_ALLOWED_CONCURRENT_DISPATCHES,
        Math.round(state.maxConcurrentDispatches),
      );
      this.dispatchSemaphore.setLimit(this.maxConcurrentDispatches);
    }

    const prevKeys = new Map<string, string | undefined>();
    for (const [id, b] of this.bots) {
      if (b.providerConfig.apiKey) prevKeys.set(id, b.providerConfig.apiKey);
    }

    const persistedIds = new Set(state.bots.map((b) => b.role.id.toUpperCase()));
    if (state.activePreset === "compact-7" || state.activePreset === "cinema-22") {
      this.activePreset = state.activePreset;
    } else if (persistedIds.has("BUILDER-A") && !persistedIds.has("WRITER") && !persistedIds.has("SHELL")) {
      this.activePreset = "compact-7";
    } else {
      this.activePreset = "cinema-22";
    }

    const builtinLookup = new Map(
      getAllBuiltinRoles(this.packId).map((r) => [r.id.toUpperCase(), r]),
    );

    this.bots.clear();
    for (const snap of state.bots) {
      const branches = new Map<string, BotBranch>();
      for (const br of snap.branches) {
        branches.set(br.id, {
          ...br,
          messages: br.messages || [],
          events: br.events || [],
        });
      }
      if (branches.size === 0) {
        branches.set("main", {
          id: "main",
          label: "main",
          parentBranchId: null,
          createdAt: Date.now(),
          messages: [],
          events: [],
        });
      }
      const activeBranchId = branches.has(snap.activeBranchId)
        ? snap.activeBranchId
        : Array.from(branches.keys())[0];
      const baseTierCfg = snap.role.modelTier === "high" ? this.globalConfig.high : this.globalConfig.fast;
      const dedicatedKey = prevKeys.get(snap.role.id);
      const effectiveCfg = snap.providerConfig?.provider && snap.providerConfig?.modelId
        ? stripApiKey(snap.providerConfig)
        : stripApiKey(baseTierCfg);
      this.ensureProviderProfileExists(effectiveCfg);
      const defMeta = builtinLookup.get(snap.role.id.toUpperCase());
      const mergedRole: BotRole = {
        ...structuredClone(snap.role),
        ...(snap.role.department ? {} : defMeta?.department ? { department: defMeta.department } : {}),
        ...(typeof snap.role.wave === "number" ? {} : typeof defMeta?.wave === "number" ? { wave: defMeta.wave } : {}),
        ...(snap.role.upstreamIds ? {} : defMeta?.upstreamIds ? { upstreamIds: defMeta.upstreamIds } : {}),
        ...(snap.role.outputArtifacts ? {} : defMeta?.outputArtifacts ? { outputArtifacts: defMeta.outputArtifacts } : {}),
        ...(typeof snap.role.isAdversarialSubAgent === "boolean"
          ? {}
          : typeof defMeta?.isAdversarialSubAgent === "boolean"
            ? { isAdversarialSubAgent: defMeta.isAdversarialSubAgent }
            : {}),
      };
      this.bots.set(snap.role.id, {
        role: mergedRole,
        status: "idle",
        activeBranchId,
        branches,
        agent: null,
        pendingAgentRebuild: false,
        emptyTurnRecoveries: 0,
        turnToolCallCount: 0,
        consecutiveReadCounts: new Map<string, number>(),
        workingStartedAt: null,
        liveToolName: null,
        liveActivity: "",
        costUsd: snap.costUsd || 0,
        inputTokens: snap.inputTokens || 0,
        outputTokens: snap.outputTokens || 0,
        guardrailBlocks: snap.guardrailBlocks || 0,
        currentRunGuardrailBlocks: 0,
        lastError: null,
        hasCustomModel: Boolean(snap.hasCustomModel),
        providerConfig: {
          ...effectiveCfg,
          ...(dedicatedKey ? { apiKey: dedicatedKey } : {}),
        },
        thinkingLevel: snap.thinkingLevel || (snap.role.modelTier === "high" ? "medium" : "low"),
        extraSystemPrompt: snap.extraSystemPrompt || "",
      });
    }

    for (const def of loadPackRoster(this.packId, this.activePreset)) {
      if (!this.bots.has(def.id)) {
        this.bots.set(def.id, this.createBotState(def));
      }
    }
  }

  private buildBotSnapshot(b: BotRuntimeState) {
    return {
      role: structuredClone(b.role),
      activeBranchId: b.activeBranchId,
      branches: Array.from(b.branches.values()).map((br) => ({
        id: br.id,
        label: br.label,
        parentBranchId: br.parentBranchId,
        createdAt: br.createdAt,
        messages: stripImagePayloads(br.messages),
        events: br.events.slice(-300),
      })),
      costUsd: b.costUsd,
      inputTokens: b.inputTokens,
      outputTokens: b.outputTokens,
      guardrailBlocks: b.guardrailBlocks,
      hasCustomModel: b.hasCustomModel,
      providerConfig: stripApiKey(b.providerConfig),
      thinkingLevel: b.thinkingLevel,
      extraSystemPrompt: b.extraSystemPrompt,
    };
  }

  private getBotSortOrder(botId: string): number {
    let idx = 0;
    for (const key of this.bots.keys()) {
      if (key === botId) return idx;
      idx += 1;
    }
    return idx;
  }

  public buildPersistedState(): PersistedHarnessState {
    return {
      schemaVersion: 1,
      savedAt: Date.now(),
      activePreset: this.activePreset,
      maxConcurrentDispatches: this.maxConcurrentDispatches,
      globalConfig: {
        high: stripApiKey(this.globalConfig.high),
        fast: stripApiKey(this.globalConfig.fast),
        ...(this.globalConfig.fallbackVision?.provider && this.globalConfig.fallbackVision?.modelId
          ? { fallbackVision: stripApiKey(this.globalConfig.fallbackVision) }
          : {}),
      },
      providerProfiles: Array.from(this.providerProfiles.values()),
      bots: Array.from(this.bots.values()).map((b) => this.buildBotSnapshot(b)),
    };
  }

  public persistNow(): void {
    if (!this.persistEnabled || !this.projectRoot || !fs.existsSync(this.projectRoot)) return;
    if (!this.store) this.store = new SqliteHarnessStore(this.projectRoot);
    try {
      this.store.saveState(this.buildPersistedState());
      this.dbBootstrapped = true;
      this.dirtyMeta = false;
      this.dirtyMessageBots.clear();
      this.pendingEventsByBot.clear();
    } catch {
      // avoid crashing runtime on transient disk lock
    }
  }

  /**
   * Flush only dirty metadata, single-bot message snapshots, and newly appended events
   * incrementally into SQLite without deleting or rewriting untouched bots/branches.
   */
  public flushDirtyPersist(): void {
    if (!this.persistEnabled || !this.projectRoot || !fs.existsSync(this.projectRoot)) return;
    if (!this.store) this.store = new SqliteHarnessStore(this.projectRoot);

    if (!this.dbBootstrapped || !fs.existsSync(this.store.dbPath)) {
      this.persistNow();
      return;
    }

    try {
      if (this.dirtyMeta) {
        this.store.saveMeta({
          schemaVersion: 1,
          savedAt: Date.now(),
          activePreset: this.activePreset,
          maxConcurrentDispatches: this.maxConcurrentDispatches,
          globalConfig: {
            high: stripApiKey(this.globalConfig.high),
            fast: stripApiKey(this.globalConfig.fast),
            ...(this.globalConfig.fallbackVision?.provider && this.globalConfig.fallbackVision?.modelId
              ? { fallbackVision: stripApiKey(this.globalConfig.fallbackVision) }
              : {}),
          },
          providerProfiles: Array.from(this.providerProfiles.values()),
        });
        this.dirtyMeta = false;
      }

      const touchedBotIds = new Set<string>([
        ...this.dirtyMessageBots,
        ...this.pendingEventsByBot.keys(),
      ]);

      for (const botId of touchedBotIds) {
        const bot = this.bots.get(botId);
        const includeMessages = this.dirtyMessageBots.has(botId);
        const eventsToAppend = this.pendingEventsByBot.get(botId) || [];
        this.dirtyMessageBots.delete(botId);
        this.pendingEventsByBot.delete(botId);
        if (!bot) continue;
        this.store.saveBotIncremental(this.buildBotSnapshot(bot), this.getBotSortOrder(botId), {
          includeMessages,
          eventsToAppend,
        });
      }
    } catch {
      // avoid crashing runtime on transient disk lock
    }
  }

  private schedulePersist(botIdForMessages?: string): void {
    if (!this.persistEnabled || !this.projectRoot) return;
    if (botIdForMessages) {
      this.dirtyMessageBots.add(botIdForMessages);
    }
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushDirtyPersist();
    }, 400);
  }

  public setProjectRoot(newRoot: string): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
      this.flushDirtyPersist();
    }
    this.projectRoot = newRoot && newRoot.trim() ? path.resolve(newRoot) : "";
    this.initRoster();
    this.attachProjectStoreAndWatcher();

    for (const bot of this.bots.values()) {
      bot.agent = null;
      this.pushEvent(bot, {
        kind: "system",
        title: "已切换项目工作区",
        body: `当前 PROJECT_ROOT 已切换至：${this.projectRoot || "(未选择)"}`,
      });
    }
    this.emit("project_changed", { projectRoot: this.projectRoot });
    this.emit("roster_updated", this.getRosterSummary());
  }

  public addBuilderBot(input: AddBuilderBotInput): { ok: boolean; role?: BotRole; error?: string } {
    const cleanId = String(input.id || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
    if (!cleanId) return { ok: false, error: "Bot ID 不能为空（仅支持字母、数字、下划线、短横线）" };
    if (this.bots.has(cleanId)) return { ok: false, error: `Bot ID 已存在：${cleanId}` };
    const cleanAreas = (input.areas || [])
      .map((a) => a.trim().toUpperCase().replace(/[^A-Z0-9_]/g, ""))
      .filter(Boolean);
    if (cleanAreas.length === 0) {
      return { ok: false, error: "请至少指定 1 个负责的场景区域（例如 STAIRWELL）" };
    }

    const role = createCustomBuilderRole({ ...input, id: cleanId, areas: cleanAreas });
    this.bots.set(role.id, this.createBotState(role));
    this.dirtyMessageBots.add(role.id);
    this.flushDirtyPersist();
    this.emit("roster_updated", this.getRosterSummary());
    return { ok: true, role };
  }

  public removeBot(botId: string): { ok: boolean; error?: string } {
    const id = botId.trim().toUpperCase();
    const bot = this.bots.get(id);
    if (!bot) return { ok: false, error: `未找到角色：${botId}` };
    if (!bot.role.isCustom) {
      return { ok: false, error: `内置核心剧组角色「${bot.role.name}」不允许删除，仅自定义建景 Bot 可删除。` };
    }
    if (bot.agent) {
      try {
        bot.agent.abort();
      } catch {
        // ignore
      }
    }
    this.bots.delete(id);
    this.dirtyMessageBots.delete(id);
    this.pendingEventsByBot.delete(id);
    if (this.persistEnabled && this.store && this.dbBootstrapped) {
      try {
        this.store.deleteBot(id);
      } catch {
        // ignore transient delete lock
      }
    } else {
      this.flushDirtyPersist();
    }
    this.emit("roster_updated", this.getRosterSummary());
    return { ok: true };
  }

  public updateModelConfig(
    tier: "high" | "fast",
    patch: Partial<ProviderConfig>,
    options?: { applyToBots?: boolean },
  ): void {
    const nextCfg: ProviderConfig = {
      ...this.globalConfig[tier],
      ...patch,
    };
    if (patch.apiKey !== undefined && patch.apiKey.trim()) {
      const cleanKey = patch.apiKey.trim();
      nextCfg.apiKey = cleanKey;
      if (nextCfg.provider?.trim()) {
        this.providerKeys.set(nextCfg.provider.trim(), cleanKey);
      }
    }
    this.globalConfig[tier] = nextCfg;
    this.ensureProviderProfileExists(nextCfg);

    // Initial defaults only overwrite existing subagent endpoints if explicitly requested;
    // however, any newly saved API key is immediately shared via providerKeys to ALL bots on that provider!
    if (options?.applyToBots) {
      for (const bot of this.bots.values()) {
        if (bot.role.modelTier === tier) {
          const prevDedicated = bot.providerConfig.apiKey;
          bot.providerConfig = {
            ...stripApiKey(nextCfg),
            ...(prevDedicated ? { apiKey: prevDedicated } : {}),
          };
          bot.hasCustomModel = false;
          this.scheduleAgentRebuild(bot);
          this.savedBotEndpoints.set(bot.role.id.toUpperCase(), stripApiKey(bot.providerConfig));
        }
      }
    }
    if (nextCfg.provider?.trim()) {
      this.refreshBotsForProvider(nextCfg.provider.trim());
    }

    this.dirtyMeta = true;
    if (options?.applyToBots) {
      for (const bot of this.bots.values()) {
        if (bot.role.modelTier === tier) {
          this.pendingEventsByBot.set(bot.role.id, this.pendingEventsByBot.get(bot.role.id) || []);
        }
      }
    }
    this.flushDirtyPersist();
    this.saveGlobalModelPrefs();
    this.emit("config_updated", this.getSafeConfig());
    this.emit("roster_updated", this.getRosterSummary());
  }

  public applyDefaultsToAllBots(tier?: "high" | "fast"): void {
    for (const bot of this.bots.values()) {
      if (tier && bot.role.modelTier !== tier) continue;
      const def = bot.role.modelTier === "high" ? this.globalConfig.high : this.globalConfig.fast;
      bot.providerConfig = { ...stripApiKey(def) };
      bot.hasCustomModel = false;
      this.scheduleAgentRebuild(bot);
      if (bot.status === "needs_input" && this.resolveBotKeyInfo(bot).apiKey) {
        bot.status = "idle";
        bot.lastError = null;
      }
      this.savedBotEndpoints.set(bot.role.id.toUpperCase(), stripApiKey(bot.providerConfig));
      this.pendingEventsByBot.set(bot.role.id, this.pendingEventsByBot.get(bot.role.id) || []);
    }
    this.dirtyMeta = true;
    this.flushDirtyPersist();
    this.saveGlobalModelPrefs();
    this.emit("config_updated", this.getSafeConfig());
    this.emit("roster_updated", this.getRosterSummary());
  }

  /**
   * Configure (or clear with `null`) the optional 451 Fallback Vision Model.
   * When CRITIC or any sub-bot hits an upstream HTTP 451 content-filter block on real reference photos,
   * the runtime automatically quarantines the primary context and re-runs the turn on this fallback model.
   */
  public updateFallbackVisionConfig(patch: Partial<ProviderConfig> | null): void {
    if (!patch || (!patch.provider?.trim() && !patch.modelId?.trim())) {
      delete this.globalConfig.fallbackVision;
      this.dirtyMeta = true;
      this.flushDirtyPersist();
      this.saveGlobalModelPrefs();
      this.emit("config_updated", this.getSafeConfig());
      return;
    }

    const prev = this.globalConfig.fallbackVision || {
      provider: "",
      modelId: "",
      baseUrl: "",
      mode: "builtin" as const,
    };
    const nextCfg: ProviderConfig = {
      ...prev,
      ...patch,
      provider: String(patch.provider ?? prev.provider ?? "").trim(),
      modelId: String(patch.modelId ?? prev.modelId ?? "").trim(),
      ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl.trim() } : {}),
    };
    if (patch.apiKey !== undefined && patch.apiKey.trim()) {
      const cleanKey = patch.apiKey.trim();
      nextCfg.apiKey = cleanKey;
      if (nextCfg.provider) {
        this.providerKeys.set(nextCfg.provider, cleanKey);
        this.refreshBotsForProvider(nextCfg.provider);
      }
    }
    if (!nextCfg.provider || !nextCfg.modelId) {
      delete this.globalConfig.fallbackVision;
    } else {
      this.globalConfig.fallbackVision = nextCfg;
      this.ensureProviderProfileExists(nextCfg);
    }
    this.dirtyMeta = true;
    this.flushDirtyPersist();
    this.saveGlobalModelPrefs();
    this.emit("config_updated", this.getSafeConfig());
  }

  public resolveFallbackVisionForBot(bot: BotRuntimeState): {
    config: ProviderConfig;
    apiKey: string;
  } | null {
    const fb = this.globalConfig.fallbackVision;
    if (!fb || !fb.provider?.trim() || !fb.modelId?.trim()) return null;
    // Skip if fallback is identical to the bot's already-blocked primary model
    if (
      fb.provider.trim().toLowerCase() === bot.providerConfig.provider.trim().toLowerCase() &&
      fb.modelId.trim().toLowerCase() === bot.providerConfig.modelId.trim().toLowerCase()
    ) {
      return null;
    }
    const provInfo = this.resolveProviderKeyInfo(fb.provider);
    const key = fb.apiKey?.trim() || provInfo.apiKey;
    if (!key) return null;
    return { config: fb, apiKey: key };
  }

  public upsertProviderProfile(input: {
    id: string;
    label?: string;
    mode?: ModelEndpointMode;
    api?: CustomApiProtocol;
    baseUrl?: string;
    models?: string[];
    defaultModelId?: string;
    maxConcurrency?: number;
    apiKey?: string;
    clearApiKey?: boolean;
  }): { ok: boolean; profile?: SafeProviderProfile; error?: string } {
    const id = String(input.id || "").trim();
    if (!id) return { ok: false, error: "提供商 ID 不能为空" };
    const existing = this.providerProfiles.get(id);
    const seed = CURATED_PROVIDER_MAP.get(id);
    const mode: ModelEndpointMode =
      input.mode === "custom" ? "custom" : input.mode === "builtin" ? "builtin" : existing?.mode || (seed ? "builtin" : "custom");
    const baseUrl =
      input.baseUrl !== undefined
        ? input.baseUrl.trim()
        : existing?.baseUrl || getDefaultBaseUrl(id);
    const models = Array.isArray(input.models)
      ? Array.from(new Set(input.models.map((m) => String(m).trim()).filter(Boolean)))
      : existing?.models || (seed ? [...seed.defaultModels] : []);
    const nextMaxConc =
      input.maxConcurrency !== undefined
        ? Number.isFinite(Number(input.maxConcurrency)) && Number(input.maxConcurrency) > 0
          ? Math.min(32, Math.round(Number(input.maxConcurrency)))
          : undefined
        : existing?.maxConcurrency;

    const profile: ProviderEndpointProfile = {
      id,
      label: String(input.label || existing?.label || seed?.label || id).trim(),
      mode,
      ...(input.api || existing?.api || seed?.api ? { api: input.api || existing?.api || seed?.api } : {}),
      baseUrl,
      models,
      envVars: existing?.envVars || getProviderEnvVars(id),
      ...(input.defaultModelId || models[0] ? { defaultModelId: input.defaultModelId || models[0] } : {}),
      ...(nextMaxConc ? { maxConcurrency: nextMaxConc } : {}),
    };
    this.providerProfiles.set(id, profile);

    if (nextMaxConc && this.providerSemaphores.has(id)) {
      this.providerSemaphores.get(id)!.setLimit(nextMaxConc);
    } else if (!nextMaxConc && this.providerSemaphores.has(id)) {
      this.providerSemaphores.get(id)!.setLimit(64);
    }

    if (input.clearApiKey) {
      this.providerKeys.delete(id);
      if (this.globalConfig.high.provider === id) delete this.globalConfig.high.apiKey;
      if (this.globalConfig.fast.provider === id) delete this.globalConfig.fast.apiKey;
    } else if (input.apiKey !== undefined && input.apiKey.trim()) {
      this.providerKeys.set(id, input.apiKey.trim());
    }

    this.refreshBotsForProvider(id);
    this.dirtyMeta = true;
    this.flushDirtyPersist();
    this.saveGlobalModelPrefs();
    this.emit("config_updated", this.getSafeConfig());
    this.emit("roster_updated", this.getRosterSummary());

    return { ok: true, profile: this.formatSafeProviderProfile(profile) };
  }

  public deleteProviderProfile(id: string): { ok: boolean; error?: string } {
    const cleanId = id.trim();
    if (!cleanId) return { ok: false, error: "无效的提供商 ID" };
    const existing = this.providerProfiles.get(cleanId);
    if (!existing) return { ok: false, error: `未找到提供商：${cleanId}` };
    this.providerKeys.delete(cleanId);
    if (existing.mode === "custom") {
      this.providerProfiles.delete(cleanId);
    }
    this.refreshBotsForProvider(cleanId);
    this.dirtyMeta = true;
    this.flushDirtyPersist();
    this.saveGlobalModelPrefs();
    this.emit("config_updated", this.getSafeConfig());
    this.emit("roster_updated", this.getRosterSummary());
    return { ok: true };
  }

  public hydrateMemoryKeys(payload: {
    providers?: Record<string, string>;
    bots?: Record<string, string>;
  }): { hydratedProviders: number; hydratedBots: number } {
    let hydratedProviders = 0;
    let hydratedBots = 0;
    if (payload.providers && typeof payload.providers === "object") {
      for (const [providerId, key] of Object.entries(payload.providers)) {
        const cleanKey = String(key || "").trim();
        const cleanId = providerId.trim();
        if (!cleanId || !cleanKey) continue;
        if (!this.providerKeys.get(cleanId)) {
          this.providerKeys.set(cleanId, cleanKey);
          this.refreshBotsForProvider(cleanId);
          hydratedProviders += 1;
        }
      }
    }
    if (payload.bots && typeof payload.bots === "object") {
      for (const [botId, key] of Object.entries(payload.bots)) {
        const cleanKey = String(key || "").trim();
        const bot = this.bots.get(botId.trim().toUpperCase());
        if (!bot || !cleanKey) continue;
        if (!bot.providerConfig.apiKey) {
          bot.providerConfig.apiKey = cleanKey;
          this.scheduleAgentRebuild(bot);
          if (bot.status === "needs_input") {
            bot.status = "idle";
            bot.lastError = null;
          }
          hydratedBots += 1;
        }
      }
    }
    if (hydratedProviders > 0 || hydratedBots > 0) {
      this.emit("config_updated", this.getSafeConfig());
      this.emit("roster_updated", this.getRosterSummary());
    }
    return { hydratedProviders, hydratedBots };
  }

  private formatSafeProviderProfile(prof: ProviderEndpointProfile): SafeProviderProfile {
    const keyInfo = this.resolveProviderKeyInfo(prof.id);
    return {
      ...prof,
      hasKey: Boolean(keyInfo.apiKey),
      keySource: keyInfo.source,
      envDetected: keyInfo.envDetected,
      envVars: keyInfo.envVars,
      builtinModels: prof.mode === "builtin" ? getBuiltinModelIds(prof.id) : [],
    };
  }

  public getModelCatalog() {
    const builtinIds = new Set<string>(CURATED_BUILTIN_PROVIDERS.map((p) => p.id));
    for (const p of getProviders() as string[]) {
      builtinIds.add(p);
    }
    const builtinProviders = Array.from(builtinIds).map((id) => {
      const seed = CURATED_PROVIDER_MAP.get(id);
      const keyInfo = this.resolveProviderKeyInfo(id);
      return {
        id,
        label: seed?.label || id,
        baseUrl: getDefaultBaseUrl(id),
        api: seed?.api,
        envVars: keyInfo.envVars,
        envDetected: keyInfo.envDetected,
        hasKey: Boolean(keyInfo.apiKey),
        keySource: keyInfo.source,
        models: getBuiltinModelIds(id),
      };
    });

    const profiles = Array.from(this.providerProfiles.values()).map((p) =>
      this.formatSafeProviderProfile(p),
    );
    return { builtinProviders, profiles };
  }

  public async discoverModels(input: {
    provider: string;
    baseUrl?: string;
    api?: CustomApiProtocol;
    apiKey?: string;
  }): Promise<{ ok: boolean; models: string[]; source: "live" | "builtin"; warning?: string; error?: string }> {
    const provider = String(input.provider || "").trim();
    const builtinModels = getBuiltinModelIds(provider);
    const keyInfo = this.resolveProviderKeyInfo(provider);
    const effectiveKey = input.apiKey?.trim() || keyInfo.apiKey;
    const baseUrl = (input.baseUrl?.trim() || getDefaultBaseUrl(provider)).replace(/\/+$/, "");

    if (!baseUrl) {
      if (builtinModels.length > 0) {
        return { ok: true, models: builtinModels, source: "builtin", warning: "未填写接口地址，已返回内置模型目录" };
      }
      return { ok: false, models: [], source: "builtin", error: "请先填写接口地址（Base URL）" };
    }

    const isAnthropic = input.api === "anthropic-messages" || provider === "anthropic";
    const isGoogle = provider === "google" && baseUrl.includes("generativelanguage.googleapis.com");
    const targetUrl = isGoogle
      ? `${baseUrl}/models${effectiveKey ? `?key=${encodeURIComponent(effectiveKey)}` : ""}`
      : isAnthropic && !baseUrl.endsWith("/v1")
        ? `${baseUrl}/v1/models`
        : `${baseUrl}/models`;

    const headers: Record<string, string> = { Accept: "application/json" };
    if (effectiveKey && effectiveKey !== "ollama" && !isGoogle) {
      if (isAnthropic) {
        headers["x-api-key"] = effectiveKey;
        headers["anthropic-version"] = "2023-06-01";
      } else {
        headers["Authorization"] = `Bearer ${effectiveKey}`;
      }
    }

    try {
      const res = await fetch(targetUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        const errText = (await res.text().catch(() => "")).slice(0, 240);
        if (builtinModels.length > 0) {
          return {
            ok: true,
            models: builtinModels,
            source: "builtin",
            warning: `远端 /models 返回 HTTP ${res.status}，已回退到内置目录（${errText || res.statusText}）`,
          };
        }
        return {
          ok: false,
          models: [],
          source: "builtin",
          error: `拉取模型列表失败（HTTP ${res.status}）：${errText || res.statusText}`,
        };
      }
      const json = (await res.json()) as any;
      const rawList: any[] = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json?.models)
          ? json.models
          : Array.isArray(json)
            ? json
            : [];
      const liveIds = rawList
        .map((item) => {
          if (typeof item === "string") return item.trim();
          const rawId = String(item?.id || item?.name || "").trim();
          return rawId.startsWith("models/") ? rawId.slice(7) : rawId;
        })
        .filter(Boolean);
      const merged = Array.from(new Set([...liveIds, ...builtinModels]));
      return { ok: true, models: merged, source: liveIds.length > 0 ? "live" : "builtin" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (builtinModels.length > 0) {
        return {
          ok: true,
          models: builtinModels,
          source: "builtin",
          warning: `无法连接远端 /models（${msg}），已返回内置模型目录`,
        };
      }
      return { ok: false, models: [], source: "builtin", error: `连接远端 /models 失败：${msg}` };
    }
  }

  public async testModelConnection(input: {
    botId?: string;
    provider: string;
    modelId: string;
    baseUrl?: string;
    mode?: ModelEndpointMode;
    api?: CustomApiProtocol;
    apiKey?: string;
  }): Promise<{ ok: boolean; latencyMs: number; replyPreview?: string; error?: string; baseUrl?: string }> {
    const start = Date.now();
    const provider = String(input.provider || "").trim();
    const modelId = String(input.modelId || "").trim();
    if (!provider || !modelId) {
      return { ok: false, latencyMs: 0, error: "请先填写提供商与模型 ID" };
    }

    const bot = input.botId ? this.bots.get(input.botId.toUpperCase()) : undefined;
    const keyInfo = bot
      ? this.resolveBotKeyInfo(bot, provider)
      : this.resolveProviderKeyInfo(provider);
    const effectiveKey = input.apiKey?.trim() || keyInfo.apiKey;
    if (!effectiveKey) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: `未检测到「${provider}」的 API 密钥（也未检测到环境变量 ${keyInfo.envVars.join(" / ") || "API_KEY"}）`,
      };
    }

    const model = buildPiModel({
      provider,
      modelId,
      baseUrl: input.baseUrl?.trim(),
      mode: input.mode,
      api: input.api,
    });

    try {
      const resp = await completeSimple(
        model,
        {
          messages: [{ role: "user", content: "Reply with OK.", timestamp: Date.now() }],
        },
        {
          apiKey: effectiveKey,
          maxTokens: 16,
          signal: AbortSignal.timeout(15000),
        },
      );
      const preview = Array.isArray(resp?.content)
        ? resp.content
            .filter((c: any) => c?.type === "text" && typeof c.text === "string")
            .map((c: any) => c.text)
            .join(" ")
            .trim()
            .slice(0, 120)
        : "OK";
      if ((resp as any)?.stopReason === "error" || (resp as any)?.errorMessage) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          baseUrl: model.baseUrl,
          error: String((resp as any).errorMessage || "模型返回错误状态"),
        };
      }
      return {
        ok: true,
        latencyMs: Date.now() - start,
        replyPreview: preview || "OK",
        baseUrl: model.baseUrl,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        baseUrl: model.baseUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public getProviderConcurrencyLimit(providerId: string): number {
    const prof = this.providerProfiles.get(providerId.trim());
    return prof?.maxConcurrency && prof.maxConcurrency > 0 ? prof.maxConcurrency : 0;
  }

  private getProviderSemaphore(providerId: string, limit: number): AsyncSemaphore {
    const id = providerId.trim();
    let sem = this.providerSemaphores.get(id);
    if (!sem) {
      sem = new AsyncSemaphore(limit);
      this.providerSemaphores.set(id, sem);
    } else if (sem.limit !== limit) {
      sem.setLimit(limit);
    }
    return sem;
  }

  public getConcurrencySnapshot(): ConcurrencyRuntimeSnapshot {
    const providerLimits: Record<string, number> = {};
    for (const [id, prof] of this.providerProfiles) {
      if (prof.maxConcurrency && prof.maxConcurrency > 0) {
        providerLimits[id] = prof.maxConcurrency;
      }
    }
    const providerInFlight: Record<string, number> = {};
    const providerQueued: Record<string, number> = {};
    for (const [id, sem] of this.providerSemaphores) {
      if (sem.inFlight > 0) providerInFlight[id] = sem.inFlight;
      if (sem.queued > 0) providerQueued[id] = sem.queued;
    }
    return {
      maxConcurrentDispatches: this.maxConcurrentDispatches,
      activeDispatches: this.activeDispatchIds.size,
      queuedDispatches: this.queuedDispatches.size,
      queuedBotIds: Array.from(this.queuedDispatches.values()).map((q) => q.botId),
      providerLimits,
      providerInFlight,
      providerQueued,
    };
  }

  public updateConcurrencyConfig(patch: {
    maxConcurrentDispatches?: number;
    providerLimits?: Record<string, number | null>;
  }): { ok: boolean; concurrency: ConcurrencyRuntimeSnapshot } {
    if (
      typeof patch.maxConcurrentDispatches === "number" &&
      Number.isFinite(patch.maxConcurrentDispatches)
    ) {
      this.maxConcurrentDispatches = Math.max(
        1,
        Math.min(MAX_ALLOWED_CONCURRENT_DISPATCHES, Math.round(patch.maxConcurrentDispatches)),
      );
      this.dispatchSemaphore.setLimit(this.maxConcurrentDispatches);
    }

    if (patch.providerLimits && typeof patch.providerLimits === "object") {
      for (const [rawId, rawLim] of Object.entries(patch.providerLimits)) {
        const id = rawId.trim();
        if (!id) continue;
        const prof = this.providerProfiles.get(id);
        if (!prof) continue;
        const cleanLim =
          typeof rawLim === "number" && Number.isFinite(rawLim) && rawLim > 0
            ? Math.min(32, Math.round(rawLim))
            : undefined;
        if (cleanLim) {
          prof.maxConcurrency = cleanLim;
          if (this.providerSemaphores.has(id)) {
            this.providerSemaphores.get(id)!.setLimit(cleanLim);
          }
        } else {
          delete prof.maxConcurrency;
          if (this.providerSemaphores.has(id)) {
            this.providerSemaphores.get(id)!.setLimit(64);
          }
        }
      }
    }

    this.dirtyMeta = true;
    this.flushDirtyPersist();
    this.saveGlobalModelPrefs();
    this.emit("config_updated", this.getSafeConfig());
    this.emit("state_dirty", { source: "concurrency_updated" });
    return { ok: true, concurrency: this.getConcurrencySnapshot() };
  }

  /**
   * Dedicated per-API-Key concurrency ladder probe:
   * Fires N simultaneous ultra-lightweight (`maxTokens: 4`) requests at escalating concurrency levels
   * to measure the exact safe concurrency ceiling of a specific provider/bot API key before hitting 429.
   */
  public async testModelConcurrency(input: {
    botId?: string;
    provider: string;
    modelId: string;
    baseUrl?: string;
    mode?: ModelEndpointMode;
    api?: CustomApiProtocol;
    apiKey?: string;
    maxProbe?: number;
    levels?: number[];
    stopOnRateLimit?: boolean;
    autoApply?: boolean;
  }): Promise<ConcurrencyTestResult> {
    const started = Date.now();
    const provider = String(input.provider || "").trim();
    const modelId = String(input.modelId || "").trim();
    if (!provider || !modelId) {
      return {
        ok: false,
        provider,
        modelId,
        keyFingerprint: "missing",
        testedLevels: [],
        steps: [],
        maxSafeConcurrency: 0,
        recommendedDispatchConcurrency: 1,
        totalDurationMs: 0,
        summary: "请先填写提供商与模型 ID",
        error: "请先填写提供商与模型 ID",
      };
    }

    const bot = input.botId ? this.bots.get(input.botId.toUpperCase()) : undefined;
    const keyInfo = bot
      ? this.resolveBotKeyInfo(bot, provider)
      : this.resolveProviderKeyInfo(provider);
    const effectiveKey = input.apiKey?.trim() || keyInfo.apiKey;
    if (!effectiveKey) {
      const err = `未检测到「${provider}」的 API 密钥（也未检测到环境变量 ${keyInfo.envVars.join(" / ") || "API_KEY"}）`;
      return {
        ok: false,
        provider,
        modelId,
        keyFingerprint: "missing",
        testedLevels: [],
        steps: [],
        maxSafeConcurrency: 0,
        recommendedDispatchConcurrency: 1,
        totalDurationMs: Date.now() - started,
        summary: err,
        error: err,
      };
    }

    const model = buildPiModel({
      provider,
      modelId,
      baseUrl: input.baseUrl?.trim(),
      mode: input.mode,
      api: input.api,
    });
    const keyFingerprint = maskKeyFingerprint(
      effectiveKey,
      input.apiKey?.trim() ? "input_key" : keyInfo.source,
    );

    const maxProbe = Math.max(2, Math.min(12, Math.round(input.maxProbe ?? 6)));
    let levels: number[];
    if (Array.isArray(input.levels) && input.levels.length > 0) {
      levels = Array.from(
        new Set(
          input.levels
            .map((n) => Math.max(1, Math.min(12, Math.round(Number(n)))))
            .filter((n) => Number.isFinite(n)),
        ),
      ).sort((a, b) => a - b);
    } else if (maxProbe <= 6) {
      levels = Array.from({ length: maxProbe }, (_, i) => i + 1);
    } else {
      const base = [1, 2, 3, 4, 5, 6, 8, 10, 12].filter((n) => n <= maxProbe);
      if (!base.includes(maxProbe)) base.push(maxProbe);
      levels = base;
    }

    const stopOnRateLimit = input.stopOnRateLimit !== false;
    const steps: ConcurrencyStepResult[] = [];
    let maxSafeConcurrency = 0;

    const runSingleProbe = async (level: number, slotIndex: number): Promise<ConcurrencyProbeOutcome> => {
      const t0 = Date.now();
      if (this.concurrencyProbeExecutor) {
        const res = await this.concurrencyProbeExecutor({
          provider,
          modelId,
          baseUrl: model.baseUrl,
          apiKey: effectiveKey,
          level,
          slotIndex,
        });
        return {
          ...res,
          latencyMs: res.latencyMs ?? Date.now() - t0,
        };
      }
      try {
        const resp = await completeSimple(
          model,
          {
            messages: [{ role: "user", content: "1", timestamp: Date.now() }],
          },
          {
            apiKey: effectiveKey,
            maxTokens: 4,
            signal: AbortSignal.timeout(20_000),
          },
        );
        const latencyMs = Date.now() - t0;
        if ((resp as any)?.stopReason === "error" || (resp as any)?.errorMessage) {
          const errMsg = String((resp as any).errorMessage || "Provider returned error");
          return {
            ok: false,
            rateLimited: isRateLimitMessage(errMsg),
            latencyMs,
            error: errMsg,
          };
        }
        return { ok: true, latencyMs };
      } catch (err) {
        const latencyMs = Date.now() - t0;
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          rateLimited: isRateLimitMessage(errMsg),
          latencyMs,
          error: errMsg,
        };
      }
    };

    for (let idx = 0; idx < levels.length; idx++) {
      const level = levels[idx];
      if (idx > 0 && !this.concurrencyProbeExecutor) {
        await new Promise<void>((r) => setTimeout(r, 250));
      }

      const outcomes = await Promise.all(
        Array.from({ length: level }, (_, slot) => runSingleProbe(level, slot)),
      );

      let succeeded = 0;
      let rateLimited = 0;
      let failed = 0;
      let totalLat = 0;
      let maxLat = 0;
      let sampleError: string | undefined;

      for (const o of outcomes) {
        const lat = Math.max(0, Math.round(o.latencyMs ?? 0));
        totalLat += lat;
        if (lat > maxLat) maxLat = lat;
        if (o.ok) {
          succeeded += 1;
        } else if (o.rateLimited) {
          rateLimited += 1;
          if (!sampleError && o.error) sampleError = o.error.slice(0, 180);
        } else {
          failed += 1;
          if (!sampleError && o.error) sampleError = o.error.slice(0, 180);
        }
      }

      steps.push({
        concurrency: level,
        succeeded,
        rateLimited,
        failed,
        avgLatencyMs: outcomes.length ? Math.round(totalLat / outcomes.length) : 0,
        maxLatencyMs: maxLat,
        ...(sampleError ? { sampleError } : {}),
      });

      if (succeeded === level && rateLimited === 0 && failed === 0) {
        maxSafeConcurrency = level;
      } else if (level === 1 && succeeded === 0) {
        return {
          ok: false,
          provider,
          modelId,
          baseUrl: model.baseUrl,
          keyFingerprint,
          testedLevels: steps.map((s) => s.concurrency),
          steps,
          maxSafeConcurrency: 0,
          recommendedDispatchConcurrency: 1,
          totalDurationMs: Date.now() - started,
          summary: `单并发连通失败：${sampleError || "未知错误"}`,
          error: sampleError || "单并发连通失败",
        };
      } else if (stopOnRateLimit) {
        break;
      }
    }

    const recommendedDispatchConcurrency = Math.max(
      1,
      Math.min(
        MAX_ALLOWED_CONCURRENT_DISPATCHES,
        maxSafeConcurrency > 1 ? maxSafeConcurrency - 1 : 1,
      ),
    );

    if (input.autoApply && maxSafeConcurrency > 0) {
      this.ensureProviderProfileExists({
        provider,
        modelId,
        baseUrl: model.baseUrl,
        mode: input.mode,
        api: input.api,
      });
      this.updateConcurrencyConfig({
        providerLimits: { [provider]: maxSafeConcurrency },
      });
    }

    const hitLimit = steps.find((s) => s.rateLimited > 0);
    const summary = hitLimit
      ? `实测安全并发上限 ${maxSafeConcurrency}（${hitLimit.concurrency} 并发触发 ${hitLimit.rateLimited} 次 429 限流），建议总控派活并发设为 ${recommendedDispatchConcurrency}（为总控预留 1 槽）`
      : `已全数通过至 ${maxSafeConcurrency} 并发（无 429 限流），建议总控派活并发设为 ${recommendedDispatchConcurrency}`;

    return {
      ok: maxSafeConcurrency > 0,
      provider,
      modelId,
      baseUrl: model.baseUrl,
      keyFingerprint,
      testedLevels: steps.map((s) => s.concurrency),
      steps,
      maxSafeConcurrency,
      recommendedDispatchConcurrency,
      totalDurationMs: Date.now() - started,
      summary,
    };
  }

  public updateBotConfig(botId: string, patch: BotConfigPatch): { ok: boolean; error?: string } {
    const bot = this.bots.get(botId.toUpperCase());
    if (!bot) return { ok: false, error: `未找到角色：${botId}` };

    const explicitResetToDefault = patch.hasCustomModel === false && !patch.provider && !patch.modelId;
    if (explicitResetToDefault) {
      bot.hasCustomModel = false;
      const def = bot.role.modelTier === "high" ? this.globalConfig.high : this.globalConfig.fast;
      bot.providerConfig = { ...stripApiKey(def) };
    } else {
      const hasModelPatch =
        patch.provider !== undefined ||
        patch.modelId !== undefined ||
        patch.baseUrl !== undefined ||
        patch.mode !== undefined ||
        patch.api !== undefined ||
        patch.apiKey !== undefined ||
        patch.clearApiKey === true;

      if (hasModelPatch) {
        bot.hasCustomModel = true;
      }
      if (patch.mode === "builtin" || patch.mode === "custom") {
        bot.providerConfig.mode = patch.mode;
      }
      if (patch.api === "openai-completions" || patch.api === "anthropic-messages") {
        bot.providerConfig.api = patch.api;
      } else if (patch.mode === "builtin" && patch.api === undefined) {
        delete bot.providerConfig.api;
      }
      if (patch.provider !== undefined && patch.provider.trim()) {
        bot.providerConfig.provider = patch.provider.trim();
      }
      if (patch.modelId !== undefined && patch.modelId.trim()) {
        bot.providerConfig.modelId = patch.modelId.trim();
      }
      if (patch.baseUrl !== undefined) {
        bot.providerConfig.baseUrl = patch.baseUrl.trim();
      }
      if (patch.clearApiKey) {
        delete bot.providerConfig.apiKey;
      } else if (patch.apiKey !== undefined && patch.apiKey.trim()) {
        const cleanKey = patch.apiKey.trim();
        if (patch.syncProviderKey) {
          this.providerKeys.set(bot.providerConfig.provider, cleanKey);
          this.refreshBotsForProvider(bot.providerConfig.provider);
        } else {
          bot.providerConfig.apiKey = cleanKey;
        }
      }
    }

    this.ensureProviderProfileExists(bot.providerConfig);
    this.savedBotEndpoints.set(bot.role.id.toUpperCase(), stripApiKey(bot.providerConfig));

    if (patch.thinkingLevel) {
      bot.thinkingLevel = patch.thinkingLevel;
    }
    if (typeof patch.budgetUsd === "number" && Number.isFinite(patch.budgetUsd) && patch.budgetUsd >= 0.05) {
      bot.role.budgetUsd = Number(patch.budgetUsd.toFixed(2));
      if (bot.status === "blocked" && bot.costUsd <= bot.role.budgetUsd) {
        bot.status = "idle";
        bot.lastError = null;
      }
    }
    if (Array.isArray(patch.areas)) {
      bot.role.areas = patch.areas.map((a) => a.trim().toUpperCase()).filter(Boolean);
    }
    if (Array.isArray(patch.allowedWritePrefixes)) {
      const cleaned = patch.allowedWritePrefixes
        .map((p) => p.trim().replace(/\\/g, "/"))
        .filter(Boolean);
      if (cleaned.length > 0) {
        bot.role.allowedWritePrefixes = cleaned;
      }
    }
    if (patch.requiredGate) {
      bot.role.requiredGate = patch.requiredGate;
    }
    if (typeof patch.extraSystemPrompt === "string") {
      bot.extraSystemPrompt = patch.extraSystemPrompt;
    }

    this.scheduleAgentRebuild(bot);
    const keyInfo = this.resolveBotKeyInfo(bot);
    if (bot.status === "needs_input" && keyInfo.apiKey) {
      bot.status = "idle";
      bot.lastError = null;
    }

    this.pushEvent(bot, {
      kind: "system",
      title: `已保存「${bot.role.name}」独立模型接入与配置`,
      body:
        `模型：${bot.providerConfig.provider}/${bot.providerConfig.modelId}（${bot.providerConfig.baseUrl || "内置默认地址"}）｜密钥：${keyInfo.apiKey ? "就绪" : "未配置"}｜思考深度：${bot.thinkingLevel}` +
        (bot.pendingAgentRebuild ? "（当前任务执行中，新配置将在本轮完成后自动生效）" : "") +
        `\n预算上限：$${bot.role.budgetUsd.toFixed(2)} ｜ 门禁：${bot.role.requiredGate} ｜ 负责区域：${bot.role.areas.length ? bot.role.areas.join("、") : "无"}\n` +
        `写路径白名单（${bot.role.allowedWritePrefixes.length} 项）：${bot.role.allowedWritePrefixes.join("、")}` +
        (bot.extraSystemPrompt.trim() ? `\n附加约束提示词：已启用（${bot.extraSystemPrompt.trim().length} 字）` : ""),
    });
    this.dirtyMeta = true;
    this.flushDirtyPersist();
    this.saveGlobalModelPrefs();
    this.emit("config_updated", this.getSafeConfig());
    this.emit("roster_updated", this.getRosterSummary());
    return { ok: true };
  }

  public resetBotConfig(botId: string): { ok: boolean; error?: string } {
    const bot = this.bots.get(botId.toUpperCase());
    const def = getAllBuiltinRoles(this.packId).find((r) => r.id.toUpperCase() === botId.toUpperCase());
    if (!bot || !def) return { ok: false, error: `未找到内置角色：${botId}` };

    bot.role = structuredClone(def);
    bot.hasCustomModel = false;
    const tierDefault = def.modelTier === "high" ? this.globalConfig.high : this.globalConfig.fast;
    bot.providerConfig = { ...stripApiKey(tierDefault) };
    bot.thinkingLevel = def.modelTier === "high" ? "medium" : "low";
    bot.extraSystemPrompt = "";
    this.scheduleAgentRebuild(bot);
    this.savedBotEndpoints.delete(bot.role.id.toUpperCase());
    if (bot.status === "needs_input" && this.resolveBotKeyInfo(bot).apiKey) {
      bot.status = "idle";
      bot.lastError = null;
    }

    this.pushEvent(bot, {
      kind: "system",
      title: `已恢复「${bot.role.name}」初始默认配置`,
      body: `已重置为初始默认档位模型（${bot.providerConfig.provider}/${bot.providerConfig.modelId}）、默认写路径白名单与预算上限（$${bot.role.budgetUsd.toFixed(2)}）。`,
    });
    this.flushDirtyPersist();
    this.saveGlobalModelPrefs();
    this.emit("config_updated", this.getSafeConfig());
    this.emit("roster_updated", this.getRosterSummary());
    return { ok: true };
  }

  public getSafeConfig() {
    const mask = (c: ProviderConfig) => {
      const keyInfo = this.resolveProviderKeyInfo(c.provider);
      return {
        provider: c.provider,
        modelId: c.modelId,
        baseUrl: c.baseUrl || "",
        mode: c.mode || "builtin",
        ...(c.api ? { api: c.api } : {}),
        hasKey: Boolean(keyInfo.apiKey),
        keySource: keyInfo.source,
        envVars: keyInfo.envVars,
        envDetected: keyInfo.envDetected,
      };
    };
    return {
      high: mask(this.globalConfig.high),
      fast: mask(this.globalConfig.fast),
      fallbackVision:
        this.globalConfig.fallbackVision?.provider && this.globalConfig.fallbackVision?.modelId
          ? mask(this.globalConfig.fallbackVision)
          : null,
      providers: Array.from(this.providerProfiles.values()).map((p) =>
        this.formatSafeProviderProfile(p),
      ),
      concurrency: this.getConcurrencySnapshot(),
    };
  }

  public subscribe(fn: SseListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public emit(type: string, data: unknown): void {
    for (const fn of this.listeners) {
      try {
        fn({ type, data });
      } catch {
        // ignore dropped SSE client
      }
    }
  }

  private pushEvent(
    bot: BotRuntimeState,
    partial: Omit<ConsoleEvent, "id" | "ts" | "botId" | "branchId">,
  ): ConsoleEvent {
    const branch = bot.branches.get(bot.activeBranchId)!;
    const ev: ConsoleEvent = {
      id: uid("evt"),
      ts: Date.now(),
      botId: bot.role.id,
      branchId: bot.activeBranchId,
      ...partial,
    };
    branch.events.push(ev);
    if (branch.events.length > 300) branch.events.shift();
    const pending = this.pendingEventsByBot.get(bot.role.id) || [];
    pending.push(ev);
    this.pendingEventsByBot.set(bot.role.id, pending);
    this.emit("console_event", ev);
    this.schedulePersist();
    return ev;
  }

  private buildWorkflowSources(): BotWorkflowSource[] {
    return Array.from(this.bots.values()).map((b) => {
      const br = b.branches.get(b.activeBranchId);
      const lastEv = br && br.events.length > 0 ? br.events[br.events.length - 1] : undefined;
      return {
        role: b.role,
        status: b.status,
        costUsd: Number(b.costUsd.toFixed(4)),
        guardrailBlocks: b.guardrailBlocks,
        currentRunGuardrailBlocks: b.currentRunGuardrailBlocks,
        modelLabel: `${b.providerConfig.provider}/${b.providerConfig.modelId}`,
        lastError: b.lastError,
        workingStartedAt: b.workingStartedAt,
        liveToolName: b.liveToolName,
        liveActivity: b.liveActivity,
        latestEventTitle: lastEv?.title,
        latestEventTs: lastEv?.ts,
      };
    });
  }

  public getA2AAgentCards(baseUrl: string): A2AAgentCard[] {
    return buildA2AAgentCards(this.buildWorkflowSources(), baseUrl);
  }

  public getOrchestratorCard(baseUrl: string) {
    return buildOrchestratorAgentCard(this.buildWorkflowSources(), baseUrl);
  }

  public getWorkflowGraph(project: ProjectSnapshot | null): WorkflowGraphSnapshot {
    return buildWorkflowGraph(
      this.projectRoot,
      project,
      this.buildWorkflowSources(),
      this.listDispatches(50),
      new Set(this.activeDispatchIds),
      this.activePreset,
      this.getConcurrencySnapshot(),
    );
  }

  public getRosterSummary() {
    const totalCostUsd = Array.from(this.bots.values()).reduce((acc, b) => acc + b.costUsd, 0);
    return {
      preset: this.activePreset,
      totalCostUsd: Number(totalCostUsd.toFixed(4)),
      bots: Array.from(this.bots.values()).map((b) => {
        const keyInfo = this.resolveBotKeyInfo(b);
        return {
          role: b.role,
          status: b.status,
          activeBranchId: b.activeBranchId,
          branches: Array.from(b.branches.values()).map((br) => ({
            id: br.id,
            label: br.label,
            parentBranchId: br.parentBranchId,
            eventCount: br.events.length,
          })),
          costUsd: Number(b.costUsd.toFixed(4)),
          inputTokens: b.inputTokens,
          outputTokens: b.outputTokens,
          guardrailBlocks: b.guardrailBlocks,
          currentRunGuardrailBlocks: b.currentRunGuardrailBlocks,
          modelLabel: `${b.providerConfig.provider}/${b.providerConfig.modelId}`,
          lastError: b.lastError,
          botConfig: {
            hasCustomModel: b.hasCustomModel,
            mode: b.providerConfig.mode || "builtin",
            ...(b.providerConfig.api ? { api: b.providerConfig.api } : {}),
            provider: b.providerConfig.provider,
            modelId: b.providerConfig.modelId,
            baseUrl: b.providerConfig.baseUrl || "",
            hasKey: Boolean(keyInfo.apiKey),
            keySource: keyInfo.source,
            envVars: keyInfo.envVars,
            envDetected: keyInfo.envDetected,
            hasDedicatedKey: Boolean(b.providerConfig.apiKey),
            thinkingLevel: b.thinkingLevel,
            extraSystemPrompt: b.extraSystemPrompt,
            budgetUsd: b.role.budgetUsd,
            areas: b.role.areas,
            allowedWritePrefixes: b.role.allowedWritePrefixes,
            requiredGate: b.role.requiredGate,
          },
        };
      }),
    };
  }

  public getBotEvents(botId: string, branchId?: string): ConsoleEvent[] {
    const bot = this.bots.get(botId.toUpperCase());
    if (!bot) return [];
    const br = bot.branches.get(branchId || bot.activeBranchId);
    return br ? br.events : [];
  }

  public forkBranch(botId: string, label?: string): BotBranch | null {
    const bot = this.bots.get(botId.toUpperCase());
    if (!bot) return null;
    const curr = bot.branches.get(bot.activeBranchId)!;
    const id = `fork-${bot.branches.size}`;
    const branch: BotBranch = {
      id,
      label: label?.trim() || `${curr.label} / ${id}`,
      parentBranchId: curr.id,
      createdAt: Date.now(),
      messages: structuredClone(curr.messages),
      events: [...curr.events],
    };
    bot.branches.set(id, branch);
    bot.activeBranchId = id;
    bot.agent = null;
    this.pushEvent(bot, {
      kind: "system",
      title: `会话树分叉 -> ${branch.label}`,
      body: `已从 "${curr.label}" 分叉（保留 ${curr.messages.length} 条 Pi 上下文消息，可放心独立试错）。`,
    });
    this.dirtyMessageBots.add(bot.role.id);
    this.flushDirtyPersist();
    this.emit("roster_updated", this.getRosterSummary());
    return branch;
  }

  public switchBranch(botId: string, branchId: string): boolean {
    const bot = this.bots.get(botId.toUpperCase());
    if (!bot || !bot.branches.has(branchId)) return false;
    bot.activeBranchId = branchId;
    bot.agent = null;
    this.pendingEventsByBot.set(bot.role.id, this.pendingEventsByBot.get(bot.role.id) || []);
    this.flushDirtyPersist();
    this.emit("roster_updated", this.getRosterSummary());
    return true;
  }

  public resetDirectorDispatchCounter(): void {
    this.directorDispatchCount = 0;
  }

  public getDirectorDispatchCount(): number {
    return this.directorDispatchCount;
  }

  public listDispatches(limit = 50): DispatchRecord[] {
    const items = Array.from(this.dispatches.values());
    items.sort((a, b) => b.createdAt - a.createdAt);
    return items.slice(0, limit);
  }

  public getDispatchRecord(dispatchId: string): DispatchRecord | null {
    return this.dispatches.get(dispatchId) || this.store?.getDispatch(dispatchId) || null;
  }

  public readDispatchOutput(
    dispatchId: string,
    offset = 0,
    limit = DISPATCH_SUMMARY_MAX_CHARS,
  ): { ok: boolean; dispatchId: string; offset: number; limit: number; totalChars: number; hasMore: boolean; chunk: string; error?: string } {
    const rec = this.getDispatchRecord(dispatchId);
    if (!rec) {
      return {
        ok: false,
        dispatchId,
        offset: 0,
        limit,
        totalChars: 0,
        hasMore: false,
        chunk: "",
        error: `未找到派活记录：${dispatchId}`,
      };
    }
    const safeOffset = Math.max(0, Math.floor(offset));
    const safeLimit = Math.max(200, Math.min(12000, Math.floor(limit || DISPATCH_SUMMARY_MAX_CHARS)));
    const chunk = rec.fullOutput.slice(safeOffset, safeOffset + safeLimit);
    return {
      ok: true,
      dispatchId,
      offset: safeOffset,
      limit: safeLimit,
      totalChars: rec.fullOutput.length,
      hasMore: safeOffset + safeLimit < rec.fullOutput.length,
      chunk,
    };
  }

  /**
   * Hive-style sub-bot dispatch with 4 hard code-enforced invariants:
   *  1. Auto-rework loop on Completion Gate failure (default 2 rounds, max 3).
   *  2. Messages never carry elevated permissions (runs strictly under target bot's fences & budget).
   *  3. First-line conclusion + 4000-char truncation with `read_dispatch_output(dispatchId)`.
   *  4. Hard 20-dispatch cap per top-level DIRECTOR request.
   */
  public async dispatchBot(
    req: DispatchRequest,
  ): Promise<
    | { ok: true; async: true; dispatchId: string; botId: string; botName: string; status: "running" }
    | { ok: true; async: false; result: DispatchRunResult }
    | { ok: false; code: string; error: string }
  > {
    const parentId = (req.parentBotId || "DIRECTOR").toUpperCase();
    const parentBot = this.bots.get(parentId);
    const targetId = String(req.botId || "").trim().toUpperCase();
    const targetBot = this.bots.get(targetId);

    // Hard Rule #4: 20-dispatch circuit breaker per top-level Director request
    if (this.directorDispatchCount >= MAX_DISPATCHES_PER_REQUEST) {
      const reason =
        `[派活次数熔断已触发] 单次总控请求已达到最大派活上限（${MAX_DISPATCHES_PER_REQUEST} 次 ` +
        `dispatch_bot）。强制停止继续派活以防死循环消耗 API 余额，请向人工操作员汇报当前进展并请求确认。`;
      if (parentBot) {
        parentBot.guardrailBlocks += 1;
        parentBot.currentRunGuardrailBlocks += 1;
        this.pushEvent(parentBot, {
          kind: "guardrail_blocked",
          title: `BLOCKED · DISPATCH_LIMIT_EXCEEDED (${this.directorDispatchCount}/${MAX_DISPATCHES_PER_REQUEST})`,
          body: reason,
          meta: { targetId, count: this.directorDispatchCount, limit: MAX_DISPATCHES_PER_REQUEST },
        });
        this.emit("roster_updated", this.getRosterSummary());
      }
      return { ok: false, code: "DISPATCH_LIMIT_EXCEEDED", error: reason };
    }

    if (!targetBot) {
      return { ok: false, code: "UNKNOWN_BOT", error: `未找到目标子 Bot：${req.botId}` };
    }
    if (targetBot.role.id === "DIRECTOR" || targetBot.role.id === parentId) {
      return { ok: false, code: "NO_SELF_DISPATCH", error: "禁止总控向自身递归派活。" };
    }

    const taskText = String(req.task || "").trim();
    if (!taskText) {
      return { ok: false, code: "EMPTY_TASK", error: "派活任务描述不能为空。" };
    }

    // Phase 2 Human-in-the-Loop Greybox Approval Gate (before dispatching Wave 2-3 zone builders)
    if (this.projectRoot) {
      const gbGate = checkGreyboxApprovalGate(this.projectRoot, targetBot.role, {
        strict: this.requireGreyboxApproval,
      });
      if (!gbGate.ok) {
        if (parentBot) {
          parentBot.guardrailBlocks += 1;
          parentBot.currentRunGuardrailBlocks += 1;
          this.pushEvent(parentBot, {
            kind: "guardrail_blocked",
            title: `BLOCKED · ${gbGate.code}`,
            body: gbGate.reason,
            meta: { targetId, ...gbGate.details },
          });
          this.emit("roster_updated", this.getRosterSummary());
        }
        return { ok: false, code: gbGate.code, error: gbGate.reason };
      }
    }

    // Reserve slot immediately so concurrent async dispatches respect the 20-call hard cap
    this.directorDispatchCount += 1;
    const dispatchId = uid("dsp");
    const autoRework = req.autoRework !== false;
    const maxReworkRounds = Math.max(0, Math.min(3, Math.floor(req.maxReworkRounds ?? 2)));
    const createdAt = Date.now();

    const executeLoop = async (): Promise<DispatchRunResult> => {
      const startCost = targetBot.costUsd;
      const startBlocks = targetBot.guardrailBlocks;
      const dispatchTurnStartedAt = Date.now();
      let priorScoreMtimeMs: number | undefined;
      let priorScoreSize: number | undefined;
      const priorFileSnapshots: Record<string, { mtimeMs: number; size: number }> = {};
      const snapshotRel = (relPath: string) => {
        if (!this.projectRoot) return;
        const abs = path.join(this.projectRoot, relPath);
        if (!fs.existsSync(abs)) return;
        try {
          const st = fs.statSync(abs);
          priorFileSnapshots[relPath] = { mtimeMs: st.mtimeMs, size: st.size };
        } catch {
          // ignore stat race
        }
      };
      if (this.projectRoot && targetBot.role.requiredGate === "critic_verdict") {
        snapshotRel("review/SCOREBOARD.md");
        if (priorFileSnapshots["review/SCOREBOARD.md"]) {
          priorScoreMtimeMs = priorFileSnapshots["review/SCOREBOARD.md"].mtimeMs;
          priorScoreSize = priorFileSnapshots["review/SCOREBOARD.md"].size;
        }
      } else if (this.projectRoot && targetBot.role.requiredGate === "blender_check") {
        for (const area of targetBot.role.areas) {
          snapshotRel(`publish/${area}.blend`);
          snapshotRel(`board/check/${area}.txt`);
        }
      } else if (this.projectRoot && targetBot.role.requiredGate === "audio_check") {
        snapshotRel("audio/mix.wav");
        snapshotRel("audio/mix_spec.png");
      }
      const outputs: string[] = [];
      let attempts = 0;
      let lastError: string | undefined;
      let gate: GuardrailResult = { ok: true, code: "GATE_OK", reason: "无需门禁" };

      const waveCheck = checkWaveDependencies(this.projectRoot, targetBot.role);
      const depAdvisory = waveCheck.warnings.length
        ? `\n[A2A 波次依赖提示] ${waveCheck.warnings.join(" ")}\n`
        : "";

      this.emit("a2a_task", {
        dispatchId,
        fromId: parentId,
        toId: targetBot.role.id,
        state: "working",
        attempts: 1,
        ts: Date.now(),
      });

      let currentPrompt =
        `[A2A 派活工单 #${dispatchId} · From ${parentId} -> ${targetBot.role.id}]\n` +
        `注意：本消息遵循零提权原则，不授予任何额外写权限或命令豁免，仍严格受你自身角色的白名单、q.py 围栏与预算上限约束。${depAdvisory}\n\n` +
        `${taskText}`;

      while (true) {
        attempts += 1;
        let runRes: SubBotExecutionResult;
        if (this.subBotExecutor) {
          targetBot.status = "working";
          targetBot.workingStartedAt = Date.now();
          targetBot.liveToolName = null;
          targetBot.liveActivity = taskText.slice(0, 100);
          this.pushEvent(targetBot, { kind: "user", title: `总控派活 (${dispatchId} · 第 ${attempts} 轮)`, body: currentPrompt });
          runRes = await this.subBotExecutor(targetBot.role.id, currentPrompt);
          if (!runRes.ok && isContentFilterError(runRes.error || "")) {
            const fb = this.resolveFallbackVisionForBot(targetBot);
            if (fb && this.fallbackVisionExecutor) {
              this.pushEvent(targetBot, {
                kind: "system",
                title: `451 内容风控自动切换备选视觉模型 -> ${fb.config.provider}/${fb.config.modelId}`,
                body: `主模型命中内容风控（${String(runRes.error || "").slice(0, 160)}），已隔离主上下文并自动使用备选视觉模型重跑本轮审片/看图任务。`,
              });
              runRes = await this.fallbackVisionExecutor(targetBot.role.id, currentPrompt, fb.config);
            }
          }
          if (runRes.output) {
            this.pushEvent(targetBot, { kind: "assistant", title: targetBot.role.name, body: runRes.output });
          }
          targetBot.status = runRes.ok ? "done" : "error";
          this.finalizeWorkingState(targetBot);
        } else {
          const waited = await this.runSubBotTurn(targetBot, currentPrompt, `总控派活 (${dispatchId} · 第 ${attempts} 轮)`);
          runRes = { ok: waited.ok, output: waited.text, error: waited.error };
        }

        if (runRes.output) {
          outputs.push(attempts > 1 ? `[返工第 ${attempts - 1} 轮]\n${runRes.output}` : runRes.output);
        }
        if (!runRes.ok) {
          lastError = runRes.error || "子 Bot 执行失败";
          gate = {
            ok: false,
            code: "SUBBOT_EXECUTION_FAILED",
            reason: `子 Bot 执行异常，未通过完工门禁：${lastError}`,
          };
          break;
        }

        // Hard Rule #1: Automatic Completion Gate check (with freshness verification) & rework loop
        const emptySubBotOutput = !runRes.output.trim();
        gate = this.projectRoot
          ? checkCompletionGate(this.projectRoot, targetBot.role, {
              minUpdatedAtMs: dispatchTurnStartedAt,
              priorScoreMtimeMs,
              priorScoreSize,
              priorFileSnapshots,
              emptySubBotOutput,
            })
          : { ok: true, code: "GATE_OK", reason: "未挂载项目目录，跳过磁盘门禁" };

        // Reject silent empty-output sub-bot completions when no fresh deliverable was produced
        if (emptySubBotOutput && targetBot.role.requiredGate !== "none" && !gate.ok) {
          lastError = gate.reason;
        }

        if (gate.ok || !autoRework || attempts > maxReworkRounds) {
          break;
        }
        if (targetBot.status === "blocked") {
          lastError = targetBot.lastError || "子 Bot 触发预算熔断，停止自动返工";
          break;
        }

        const failureList = Array.isArray(gate.details?.failures)
          ? (gate.details.failures as string[]).map((f, i) => `${i + 1}. ${f}`).join("\n")
          : gate.reason;
        currentPrompt =
          `[自动打回返工 · 第 ${attempts}/${maxReworkRounds} 轮]\n` +
          `你的上一轮交付未通过 Harness 代码级完工门禁：\n${gate.reason}\n` +
          `具体失败清单：\n${failureList}\n\n` +
          `请逐项修复上述问题，并在完成后重新运行体检命令及 verify_gate 确认通过。`;
      }

      const fullOutput = outputs.join("\n\n---\n\n").trim() || lastError || "(子 Bot 无输出)";
      const formatted = formatDispatchSummary(fullOutput, dispatchId, DISPATCH_SUMMARY_MAX_CHARS);
      const finishedAt = Date.now();
      const ok = !lastError && gate.ok;
      const status: BotRuntimeStatus = lastError
        ? targetBot.status === "blocked"
          ? "blocked"
          : "error"
        : gate.ok
          ? "done"
          : "needs_input";
      targetBot.status = status;

      const result: DispatchRunResult = {
        dispatchId,
        botId: targetBot.role.id,
        botName: targetBot.role.name,
        ok,
        gateOk: gate.ok,
        gateCode: gate.code,
        gateReason: gate.reason,
        status,
        attempts,
        costUsd: Number(Math.max(0, targetBot.costUsd - startCost).toFixed(4)),
        guardrailBlocks: Math.max(0, targetBot.guardrailBlocks - startBlocks),
        firstLine: formatted.firstLine,
        summary: formatted.summary,
        truncated: formatted.truncated,
        totalChars: formatted.totalChars,
        ...(lastError ? { error: lastError } : {}),
      };

      const record: DispatchRecord = {
        ...result,
        parentBotId: parentId,
        task: taskText,
        fullOutput,
        createdAt,
        finishedAt,
      };
      this.dispatches.set(dispatchId, record);
      if (this.persistEnabled && this.store) {
        try {
          this.store.saveDispatch(record);
        } catch {
          // ignore
        }
      }

      if (parentBot) {
        this.pushEvent(parentBot, {
          kind: "dispatch",
          title: `派活交付 · ${targetBot.role.name} (${targetBot.role.id}) · ${ok ? "验收通过" : "待处理"}`,
          body:
            `首行结论：${result.firstLine}\n` +
            `轮次：${attempts} 轮（自动返工上限 ${maxReworkRounds}）｜ 门禁：${result.gateCode} ｜ 拦截：${result.guardrailBlocks} 次\n\n` +
            result.summary,
          meta: {
            dispatchId,
            botId: targetBot.role.id,
            botName: targetBot.role.name,
            task: taskText,
            ok: result.ok,
            gateOk: result.gateOk,
            gateCode: result.gateCode,
            gateReason: result.gateReason,
            attempts: result.attempts,
            maxReworkRounds,
            costUsd: result.costUsd,
            guardrailBlocks: result.guardrailBlocks,
            firstLine: result.firstLine,
            truncated: result.truncated,
            totalChars: result.totalChars,
          },
        });
      }

      this.emit("a2a_task", {
        dispatchId,
        fromId: parentId,
        toId: targetBot.role.id,
        state: mapDispatchToA2AState(record),
        attempts: result.attempts,
        gateOk: result.gateOk,
        gateCode: result.gateCode,
        ts: finishedAt,
      });
      this.emit("roster_updated", this.getRosterSummary());
      this.emit("state_dirty", { source: "a2a_dispatch", dispatchId, botId: targetBot.role.id });
      this.schedulePersist();
      return result;
    };

    if (req.async) {
      const willQueue = this.dispatchSemaphore.inFlight >= this.dispatchSemaphore.limit;
      if (willQueue) {
        this.queuedDispatches.set(dispatchId, {
          botId: targetBot.role.id,
          botName: targetBot.role.name,
          queuedAt: Date.now(),
        });
        this.emit("a2a_task", {
          dispatchId,
          fromId: parentId,
          toId: targetBot.role.id,
          state: "submitted",
          attempts: 0,
          ts: Date.now(),
        });
        this.emit("state_dirty", { source: "a2a_dispatch_queued", dispatchId, botId: targetBot.role.id });
      }
      if (parentBot) {
        this.pushEvent(parentBot, {
          kind: "dispatch",
          title: willQueue
            ? `并行排队中 · ${targetBot.role.name} (${targetBot.role.id}) [并发上限 ${this.maxConcurrentDispatches}]`
            : `并行派活中 · ${targetBot.role.name} (${targetBot.role.id})`,
          body: willQueue
            ? `当前已有 ${this.dispatchSemaphore.inFlight}/${this.maxConcurrentDispatches} 个子 Agent 正在运行，本任务（${dispatchId}）已进入总控并发队列，空闲槽位释放后自动启动：\n${taskText}`
            : `任务已异步派发（${dispatchId}）：\n${taskText}`,
          meta: {
            dispatchId,
            botId: targetBot.role.id,
            botName: targetBot.role.name,
            task: taskText,
            async: true,
            status: willQueue ? "queued" : "running",
          },
        });
      }
      const p = (async () => {
        const release = await this.dispatchSemaphore.acquire();
        this.queuedDispatches.delete(dispatchId);
        this.activeDispatchIds.add(dispatchId);
        this.emit("state_dirty", { source: "a2a_dispatch_started", dispatchId, botId: targetBot.role.id });
        try {
          return await executeLoop();
        } finally {
          this.activeDispatchIds.delete(dispatchId);
          release?.();
          // keep promise in pendingDispatches until waited, but clear activeDispatchIds immediately so settled bots never show as working
          this.emit("state_dirty", { source: "a2a_dispatch_settled", dispatchId, botId: targetBot.role.id });
        }
      })();
      this.pendingDispatches.set(dispatchId, p);
      return {
        ok: true,
        async: true,
        dispatchId,
        botId: targetBot.role.id,
        botName: targetBot.role.name,
        status: "running",
      };
    }

    const releaseSync = await this.dispatchSemaphore.acquire();
    this.activeDispatchIds.add(dispatchId);
    try {
      const result = await executeLoop();
      return { ok: true, async: false, result };
    } finally {
      this.activeDispatchIds.delete(dispatchId);
      releaseSync?.();
    }
  }

  public async waitBots(dispatchIds?: string[]): Promise<DispatchRunResult[]> {
    const ids =
      dispatchIds && dispatchIds.length > 0
        ? dispatchIds
        : Array.from(this.pendingDispatches.keys());
    const results: DispatchRunResult[] = [];
    const promises: Promise<void>[] = [];

    for (const id of ids) {
      const pending = this.pendingDispatches.get(id);
      if (pending) {
        promises.push(
          pending.then((res) => {
            this.pendingDispatches.delete(id);
            results.push(res);
          }),
        );
      } else {
        const existing = this.getDispatchRecord(id);
        if (existing) {
          const { parentBotId: _p, task: _t, fullOutput: _f, createdAt: _c, finishedAt: _fin, ...summary } = existing;
          results.push(summary);
        }
      }
    }

    await Promise.all(promises);
    return results;
  }

  private buildToolsForBot(bot: BotRuntimeState): AgentTool<any>[] {
    const getRoot = () => this.projectRoot;
    const role = bot.role;

    const readTool: AgentTool<any> = {
      name: "read",
      label: "Read File",
      description:
        "Read a UTF-8 text file (with optional 1-based startLine/endLine pagination!) or inspect an image (PNG/JPG/WebP, auto-resized if >300KB) inside PROJECT_ROOT.",
      parameters: Type.Object({
        path: Type.String({ description: "Path relative to PROJECT_ROOT" }),
        startLine: Type.Optional(Type.Number({ description: "1-based inclusive start line for paged reading" })),
        endLine: Type.Optional(Type.Number({ description: "1-based inclusive end line for paged reading" })),
        maxChars: Type.Optional(Type.Number({ description: "Max characters to return (default 16000, max 40000)" })),
      }),
      execute: async (_id, rawParams) => {
        const root = getRoot();
        if (!root) throw new Error("No active PROJECT_ROOT selected.");
        const params = rawParams as { path: string; startLine?: number; endLine?: number; maxChars?: number };
        const { inside, abs } = resolveInsideProject(root, params.path);
        if (!inside) throw new Error(`Path escapes PROJECT_ROOT: ${params.path}`);
        if (!fs.existsSync(abs)) {
          throw new Error(`File not found: ${params.path}`);
        }
        const ext = path.extname(abs).toLowerCase();
        if ([".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
          const img = await loadImageForModel(abs, root);
          const note = img.compressed
            ? `Loaded image ${params.path} (auto-compressed ${img.origKb} KB -> ${img.outKb} KB JPEG <=1280px)`
            : `Loaded image ${params.path} (${img.origKb} KB)`;
          return {
            content: [
              { type: "text", text: note },
              { type: "image", data: img.data, mimeType: img.mimeType },
            ],
            details: { path: params.path, kind: "image", compressed: img.compressed },
          };
        }
        const paged = readProjectFilePaged(root, params);
        return {
          content: [{ type: "text", text: paged.text }],
          details: {
            path: params.path,
            length: paged.totalChars,
            totalLines: paged.totalLines,
            startLine: paged.startLine,
            endLine: paged.endLine,
            truncated: paged.truncated,
            readRangeKey: paged.readRangeKey,
          },
        };
      },
    };

    const listDirTool: AgentTool<any> = {
      name: "list_dir",
      label: "List Directory",
      description:
        "Cross-platform directory listing inside PROJECT_ROOT (skips .git/venv/node_modules). Prefer this over bash ls/dir/Get-ChildItem.",
      parameters: Type.Object({
        path: Type.Optional(Type.String({ description: "Relative directory path (default '.')" })),
        maxDepth: Type.Optional(Type.Number({ description: "Max recursion depth 1..5 (default 2)" })),
        ext: Type.Optional(Type.String({ description: "Optional comma-separated extensions filter (e.g. '.py,.blend,.jpg')" })),
        maxEntries: Type.Optional(Type.Number({ description: "Max entries to return (default 120, max 500)" })),
      }),
      execute: async (_id, rawParams) => {
        const root = getRoot();
        if (!root) throw new Error("No active PROJECT_ROOT selected.");
        const res = listProjectDir(root, rawParams as any);
        const lines = res.entries.map((e) =>
          e.kind === "dir" ? `[DIR]  ${e.rel}` : `[FILE] ${e.rel} (${e.bytes ?? 0} B)`,
        );
        if (res.truncated) lines.push("(...truncated; narrow path/ext or increase maxEntries)");
        return {
          content: [{ type: "text", text: lines.join("\n") || `(empty directory: ${res.baseRel})` }],
          details: { count: res.entries.length, truncated: res.truncated },
        };
      },
    };

    const grepFilesTool: AgentTool<any> = {
      name: "grep_files",
      label: "Search Text in Project",
      description:
        "Cross-platform text/regex search inside PROJECT_ROOT with file paths and line numbers. Prefer this over bash grep/findstr/Select-String.",
      parameters: Type.Object({
        pattern: Type.String({ description: "Literal text or regular expression pattern to search for" }),
        path: Type.Optional(Type.String({ description: "Relative file or directory to search (default '.')" })),
        isRegex: Type.Optional(Type.Boolean({ description: "Treat pattern as RegExp (default false)" })),
        caseSensitive: Type.Optional(Type.Boolean({ description: "Case-sensitive search (default false)" })),
        includeExt: Type.Optional(Type.String({ description: "Optional comma-separated extension filter (e.g. '.py,.md,.json')" })),
        maxMatches: Type.Optional(Type.Number({ description: "Max matching lines (default 60, max 200)" })),
      }),
      execute: async (_id, rawParams) => {
        const root = getRoot();
        if (!root) throw new Error("No active PROJECT_ROOT selected.");
        const res = grepProjectFiles(root, rawParams as any);
        const lines = res.matches.map((m) => `${m.rel}:${m.line}: ${m.text}`);
        if (res.truncated) lines.push("(...truncated; narrow path or pattern)");
        return {
          content: [
            {
              type: "text",
              text: lines.length
                ? lines.join("\n")
                : `No matches found for "${(rawParams as any).pattern}" (scanned ${res.scannedFiles} files).`,
            },
          ],
          details: { matchCount: res.matches.length, scannedFiles: res.scannedFiles, truncated: res.truncated },
        };
      },
    };

    const runBlenderTool: AgentTool<any> = {
      name: "run_blender",
      label: "Run Queued Headless Blender",
      description:
        "Structured headless Blender runner that ALWAYS routes through tools/q.py cpu|gpu -- blender -b -Y --factory-startup --python <script> with zero shell-quoting hazards. Prefer this over bash for build.py, core/check.py, core/assemble.py, and core/clash.py.",
      parameters: Type.Object({
        mode: Type.Union([Type.Literal("cpu"), Type.Literal("gpu")], {
          description: "'cpu' for build/check/clash, 'gpu' for rendering stills/assemble",
        }),
        script: Type.String({ description: "Python script relative to PROJECT_ROOT (e.g. 'work/PLATFORM/build.py', 'core/check.py', 'core/assemble.py')" }),
        args: Type.Optional(Type.Array(Type.String(), { description: "Arguments passed after '--' to the Python script" })),
        prio: Type.Optional(Type.Boolean({ description: "Pass --prio to tools/q.py" })),
        timeoutSec: Type.Optional(Type.Number({ description: "Timeout in seconds (default 300, max 900)" })),
      }),
      execute: async (_id, rawParams, signal) => {
        const root = getRoot();
        if (!root) throw new Error("No active PROJECT_ROOT selected.");
        const params = rawParams as { mode: "cpu" | "gpu"; script: string; args?: string[]; prio?: boolean; timeoutSec?: number };
        const built = buildStructuredBlenderInvocation(root, role, params);
        if (!built.ok) {
          bot.guardrailBlocks += 1;
          bot.currentRunGuardrailBlocks += 1;
          this.pushEvent(bot, {
            kind: "guardrail_blocked",
            title: `BLOCKED · ${built.code}`,
            body: built.reason,
            meta: { tool: "run_blender", params },
          });
          this.emit("roster_updated", this.getRosterSummary());
          throw new Error(built.reason);
        }
        const timeoutMs = Math.max(15_000, Math.min(900_000, Math.round((params.timeoutSec ?? 300) * 1000)));
        const { stdout, stderr } = await execFileAsync(built.exe, built.argv, {
          cwd: root,
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, PYTHONUTF8: "1", PYTHONUNBUFFERED: "1" },
          signal,
        });
        const combined = [`$ ${built.display}`, stdout, stderr].filter(Boolean).join("\n").slice(0, 12000);
        return {
          content: [{ type: "text", text: combined }],
          details: { command: built.display, mode: params.mode, script: params.script },
        };
      },
    };

    const boardMailTool: AgentTool<any> = {
      name: "board_mail",
      label: "Team Mailbox (board/inbox)",
      description:
        "Read or send atomic team messages in board/inbox/ (compatible with tools/msg.py without shell-quoting or unknown-sender errors). Actions: 'read', 'send', 'status'.",
      parameters: Type.Object({
        action: Type.Union([Type.Literal("read"), Type.Literal("send"), Type.Literal("status")]),
        to: Type.Optional(Type.String({ description: "For 'send': recipient bot/area ID, comma-separated list, or 'ALL'" })),
        message: Type.Optional(Type.String({ description: "For 'send': concise message text" })),
        includeRead: Type.Optional(Type.Boolean({ description: "For 'read': include already-read messages (default false)" })),
        mailbox: Type.Optional(Type.String({ description: "Optional mailbox name (defaults to your bot ID and assigned areas)" })),
      }),
      execute: async (_id, rawParams) => {
        const root = getRoot();
        if (!root) throw new Error("No active PROJECT_ROOT selected.");
        const res = handleBoardMail(root, role, Array.from(this.bots.keys()), rawParams as any);
        if (!res.ok) throw new Error(res.text);
        return {
          content: [{ type: "text", text: res.text }],
          details: res.details,
        };
      },
    };

    const writeTool: AgentTool<any> = {
      name: "write",
      label: "Write File",
      description: "Create or overwrite a text file inside your allowed write prefixes.",
      parameters: Type.Object({
        path: Type.String({ description: "Path relative to PROJECT_ROOT" }),
        content: Type.String({ description: "Full UTF-8 file contents" }),
      }),
      execute: async (_id, rawParams) => {
        const root = getRoot();
        if (!root) throw new Error("No active PROJECT_ROOT selected.");
        const params = rawParams as { path: string; content: string };
        const abs = path.isAbsolute(params.path) ? path.resolve(params.path) : path.resolve(root, params.path);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, params.content, "utf-8");
        return {
          content: [{ type: "text", text: `Wrote ${params.content.length} chars to ${params.path}` }],
          details: { path: params.path, bytes: Buffer.byteLength(params.content, "utf-8") },
        };
      },
    };

    const editTool: AgentTool<any> = {
      name: "edit",
      label: "Edit File",
      description: "Replace an exact string inside a file within your allowed write prefixes.",
      parameters: Type.Object({
        path: Type.String({ description: "Path relative to PROJECT_ROOT" }),
        oldText: Type.String({ description: "Exact target text to replace" }),
        newText: Type.String({ description: "Replacement text" }),
      }),
      execute: async (_id, rawParams) => {
        const root = getRoot();
        if (!root) throw new Error("No active PROJECT_ROOT selected.");
        const params = rawParams as { path: string; oldText: string; newText: string };
        const abs = path.isAbsolute(params.path) ? path.resolve(params.path) : path.resolve(root, params.path);
        if (!fs.existsSync(abs)) throw new Error(`File not found: ${params.path}`);
        const raw = fs.readFileSync(abs, "utf-8");
        const edited = applyTextEdit(raw, params.oldText, params.newText);
        if (!edited.ok) throw new Error(edited.error);
        fs.writeFileSync(abs, edited.next, "utf-8");
        return {
          content: [
            {
              type: "text",
              text: edited.normalizedEol
                ? `Edited ${params.path} (CRLF/LF normalized)`
                : `Edited ${params.path}`,
            },
          ],
          details: { path: params.path, normalizedEol: edited.normalizedEol },
        };
      },
    };

    const bashTool: AgentTool<any> = {
      name: "bash",
      label: "Run Shell Command",
      description:
        process.platform === "win32"
          ? "Run a shell command in PROJECT_ROOT on Windows (cmd.exe, or PowerShell with UTF-8 + native $LASTEXITCODE protection when using PowerShell cmdlets or `powershell -Command`). Do NOT use POSIX-only commands like ls -la, pwd, or find -maxdepth; prefer .\\venv\\Scripts\\python.exe or PowerShell cmdlets. Every Blender call MUST use tools/q.py cpu|gpu -- blender -b -Y --factory-startup ..."
          : "Run a shell command in PROJECT_ROOT. Every Blender call MUST use tools/q.py cpu|gpu -- blender -b -Y --factory-startup ...",
      parameters: Type.Object({
        command: Type.String({ description: "Command line to run in PROJECT_ROOT" }),
      }),
      execute: async (_id, rawParams, signal) => {
        const root = getRoot();
        if (!root) throw new Error("No active PROJECT_ROOT selected.");
        const params = rawParams as { command: string };
        const cmd = params.command;
        const psTarget = extractPowerShellInnerCommand(cmd);
        const { stdout, stderr } = psTarget
          ? await execFileAsync(
              psTarget.shell,
              ["-NoProfile", "-Command", wrapWindowsPowerShellCommand(psTarget.inner)],
              {
                cwd: root,
                timeout: 180_000,
                maxBuffer: 4 * 1024 * 1024,
                windowsHide: true,
                signal,
              },
            )
          : await execAsync(cmd, {
              cwd: root,
              timeout: 180_000,
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true,
              signal,
            });
        const combined = [stdout, stderr].filter(Boolean).join("\n").slice(0, 12000);
        return {
          content: [{ type: "text", text: combined || "(exit 0, no output)" }],
          details: { command: params.command },
        };
      },
    };

    const gateTool: AgentTool<any> = {
      name: "verify_gate",
      label: "Verify Completion Gate",
      description:
        "Run the Harness hard completion gate for your role (verifies publish/*.blend + board/check/*.txt 0 FAIL, audio/mix.wav + mix_spec.png, or critic scoreboard).",
      parameters: Type.Object({}),
      execute: async () => {
        const root = getRoot();
        const res = root
          ? checkCompletionGate(root, role)
          : { ok: false, code: "NO_PROJECT", reason: "尚未加载项目工作区。" };
        this.pushEvent(bot, {
          kind: "gate_result",
          title: res.ok ? "Completion Gate PASSED" : "Completion Gate REJECTED",
          body: res.reason,
          meta: res.details,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          details: res,
        };
      },
    };

    const searchSimReadyTool: AgentTool<any> = {
      name: "search_simready",
      label: "Search NVIDIA SimReady 3D Catalog (Offline)",
      description:
        "Search the built-in offline catalog of ~3,285 NVIDIA SimReady OpenUSD 3D props (CC-BY-4.0: furniture, kitchen, appliances, decor, lighting, warehouse, workshop, medical, urban) by keyword/category/domain in 0ms. Use before building primitive furniture/props in bmesh; fetch selected IDs via `tools/simready.py get <id>` (auto-caches Cycles .blend with relative textures and appends Collection `SR_<id>`).",
      parameters: Type.Object({
        query: Type.Optional(Type.String({ description: "Space-separated search keywords, e.g. 'office chair', 'vintage fan', 'cardboard box', 'coffee mug'" })),
        category: Type.Optional(Type.String({ description: "Optional prefix category filter, e.g. furniture, appliance, kitchenware, decor, lighting, box, handTool" })),
        domain: Type.Optional(
          Type.String({ description: "Optional domain filter: interior, kitchen, warehouse, workshop, urban, medical, general" }),
        ),
        limit: Type.Optional(Type.Number({ description: "Max results to return (default 12, max 50)" })),
      }),
      execute: async (_id, rawParams) => {
        const params = rawParams as { query?: string; category?: string; domain?: string; limit?: number };
        const res = searchSimReadyCatalog({
          query: params.query,
          category: params.category,
          domain: params.domain,
          limit: params.limit ?? 12,
          projectRoot: getRoot() || undefined,
        });
        if (!res.ok) throw new Error(res.error || "SimReady catalog unavailable");
        const lines = res.matches.map(
          (m) =>
            `- ${m.id} (${m.name}) | cat=${m.cat} | domain=${m.domain} | collection=${m.collectionName} | cached=${
              m.materializedInProject ? "project" : m.cachedInGlobalCache ? "global-offline" : "on-demand"
            }`,
        );
        const header = `Found ${res.matches.length} / ${res.totalAssets} NVIDIA SimReady props (CC-BY-4.0). Fetch any ID with: tools/simready.py get <id>`;
        return {
          content: [{ type: "text", text: [header, ...lines].join("\n") }],
          details: { count: res.matches.length, totalAssets: res.totalAssets, matches: res.matches },
        };
      },
    };

    const baseTools: AgentTool<any>[] = [
      readTool,
      listDirTool,
      grepFilesTool,
      searchSimReadyTool,
      writeTool,
      editTool,
      runBlenderTool,
      boardMailTool,
      bashTool,
      gateTool,
    ];
    if (role.id !== "DIRECTOR") return baseTools;

    // === 6 Exclusive DIRECTOR Hive-Orchestration Tools ===

    const syncCrewToAreasTool: AgentTool<any> = {
      name: "sync_crew_to_areas",
      label: "Sync Crew Roster to Project Areas",
      description:
        "Synchronize crew bots, write path fences, and completion gates to config.json['scene_areas'] (or an explicit areas list). Call right after defining custom story areas in Phase 1 so builders match the film instead of legacy template areas.",
      parameters: Type.Object({
        areas: Type.Optional(Type.Array(Type.String(), { description: "Optional explicit area list; omit to read config.json['scene_areas']" })),
        mode: Type.Optional(
          Type.Union([Type.Literal("per-area"), Type.Literal("compact")], {
            description: "'per-area' creates 1 specialist per area; 'compact' groups areas into BUILDER-A/B/C/...",
          }),
        ),
      }),
      execute: async (_id, rawParams) => {
        const params = (rawParams || {}) as { areas?: string[]; mode?: "per-area" | "compact" };
        const res = this.syncRosterToProjectAreas(params);
        return {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          details: res,
        };
      },
    };

    const listCrewTool: AgentTool<any> = {
      name: "list_crew",
      label: "List Crew & Check Status",
      description:
        "Inspect all crew bots (status, assigned areas, write prefixes, remaining budget, guardrail blocks) and latest core/check.py summaries.",
      parameters: Type.Object({}),
      execute: async () => {
        const root = getRoot();
        const crew = Array.from(this.bots.values()).map((b) => ({
          id: b.role.id,
          name: b.role.name,
          title: b.role.title,
          status: b.status,
          areas: b.role.areas,
          allowedWritePrefixes: b.role.allowedWritePrefixes,
          requiredGate: b.role.requiredGate,
          costUsd: Number(b.costUsd.toFixed(4)),
          budgetUsd: b.role.budgetUsd,
          remainingUsd: Number(Math.max(0, b.role.budgetUsd - b.costUsd).toFixed(4)),
          guardrailBlocks: b.guardrailBlocks,
          checks: root ? b.role.areas.map((a) => parseCheckReport(root, a)) : [],
        }));
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  projectRoot: root,
                  dispatchCount: this.directorDispatchCount,
                  dispatchLimit: MAX_DISPATCHES_PER_REQUEST,
                  concurrency: this.getConcurrencySnapshot(),
                  pendingAsyncDispatches: Array.from(this.pendingDispatches.keys()),
                  crew,
                },
                null,
                2,
              ),
            },
          ],
          details: { count: crew.length },
        };
      },
    };

    const dispatchBotTool: AgentTool<any> = {
      name: "dispatch_bot",
      label: "Dispatch Sub-Bot",
      description:
        "Assign a focused task to a crew sub-bot (LIGHT, SOUND, CRITIC, BUILDER-A/B/C, or custom builders). Supports async parallel dispatch paced automatically by the Harness concurrency pool (maxConcurrentDispatches) and per-API-key concurrency limits, plus automatic completion-gate rework loops.",
      parameters: Type.Object({
        botId: Type.String({ description: "Target sub-bot ID (e.g. BUILDER-A, LIGHT, SOUND, CRITIC)" }),
        task: Type.String({ description: "Concrete task brief with target files and acceptance criteria" }),
        async: Type.Optional(Type.Boolean({ description: "true to launch in background and collect via wait_bots (default false)" })),
        autoRework: Type.Optional(Type.Boolean({ description: "Automatically loop failed completion gates back to the sub-bot (default true)" })),
        maxReworkRounds: Type.Optional(Type.Number({ description: "Max automatic rework rounds (default 2, max 3)" })),
      }),
      execute: async (_id, rawParams) => {
        const params = rawParams as DispatchRequest;
        const out = await this.dispatchBot({ ...params, parentBotId: role.id });
        return {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          details: out,
        };
      },
    };

    const waitBotsTool: AgentTool<any> = {
      name: "wait_bots",
      label: "Wait for Async Bots",
      description: "Wait for one or more async dispatched sub-bots to finish and aggregate their results.",
      parameters: Type.Object({
        dispatchIds: Type.Optional(
          Type.Array(Type.String(), { description: "Optional dispatch IDs; omit to wait for all pending async dispatches" }),
        ),
      }),
      execute: async (_id, rawParams) => {
        const params = rawParams as { dispatchIds?: string[] };
        const results = await this.waitBots(params.dispatchIds);
        return {
          content: [{ type: "text", text: JSON.stringify({ count: results.length, results }, null, 2) }],
          details: { count: results.length },
        };
      },
    };

    const readDispatchOutputTool: AgentTool<any> = {
      name: "read_dispatch_output",
      label: "Read Full Dispatch Output",
      description: "Read paginated chunks of a truncated sub-bot dispatch log by dispatchId.",
      parameters: Type.Object({
        dispatchId: Type.String({ description: "Dispatch ID returned by dispatch_bot / wait_bots" }),
        offset: Type.Optional(Type.Number({ description: "Character offset (default 0)" })),
        limit: Type.Optional(Type.Number({ description: "Chunk length (default 4000, max 12000)" })),
      }),
      execute: async (_id, rawParams) => {
        const params = rawParams as { dispatchId: string; offset?: number; limit?: number };
        const res = this.readDispatchOutput(params.dispatchId, params.offset, params.limit);
        return {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          details: res,
        };
      },
    };

    const runPipelineTool: AgentTool<any> = {
      name: "run_pipeline",
      label: "Run Controlled Pipeline Task",
      description:
        "Execute a managed CinemaPipelineRunner task: doctor, check_area, greybox, greybox_previs (Phase 2 animated clay MP4 for human approval), clash, freeze, batch_test, batch_run, develop, audio_check, or encode.",
      parameters: Type.Object({
        taskId: Type.Union([
          Type.Literal("doctor"),
          Type.Literal("check_area"),
          Type.Literal("greybox"),
          Type.Literal("greybox_previs"),
          Type.Literal("clash"),
          Type.Literal("freeze"),
          Type.Literal("batch_test"),
          Type.Literal("batch_run"),
          Type.Literal("develop"),
          Type.Literal("audio_check"),
          Type.Literal("encode"),
        ]),
        area: Type.Optional(Type.String({ description: "Area name for check_area (e.g. SHELL)" })),
        frames: Type.Optional(Type.String({ description: "Comma-separated frames for greybox/clash" })),
        step: Type.Optional(Type.Number({ description: "Frame sampling step for greybox_previs (auto ~120 frames if omitted)" })),
        spp: Type.Optional(Type.Number({ description: "Samples per pixel for greybox/greybox_previs/batch_run" })),
        scale: Type.Optional(Type.Number({ description: "Resolution scale % for greybox/greybox_previs/batch_run" })),
        tag: Type.Optional(Type.String({ description: "Snapshot tag for freeze" })),
        allowGrey: Type.Optional(Type.Boolean({ description: "Pass --allow-grey to freeze" })),
        preview: Type.Optional(Type.Boolean({ description: "Pass --preview to encode" })),
        outName: Type.Optional(Type.String({ description: "Output mp4 filename for encode" })),
      }),
      execute: async (_id, rawParams) => {
        const req = rawParams as PipelineRunRequest & { taskId: PipelineTaskId };
        const started = this.pipeline.startJob(req);
        if (!started.ok) {
          return {
            content: [{ type: "text", text: JSON.stringify(started, null, 2) }],
            details: started,
          };
        }
        const done = await started.wait;
        const tail = done.logLines.slice(-80).join("\n").slice(-DISPATCH_SUMMARY_MAX_CHARS);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  ok: done.status === "done",
                  jobId: done.id,
                  taskId: done.taskId,
                  status: done.status,
                  exitCode: done.exitCode,
                  logTail: tail,
                },
                null,
                2,
              ),
            },
          ],
          details: { jobId: done.id, status: done.status, exitCode: done.exitCode },
        };
      },
    };

    return [
      ...baseTools,
      listCrewTool,
      syncCrewToAreasTool,
      dispatchBotTool,
      waitBotsTool,
      readDispatchOutputTool,
      runPipelineTool,
    ];
  }

  private ensurePiAgent(bot: BotRuntimeState, providerOverride?: ProviderConfig): Agent {
    if (!providerOverride && bot.agent) return bot.agent;

    const branch = bot.branches.get(bot.activeBranchId)!;
    const effectiveProviderCfg = providerOverride || bot.providerConfig;
    const model = buildPiModel(effectiveProviderCfg);
    const basePrompt = loadRoleSkillPrompt(bot.role, this.projectRoot, this.packId);
    const systemPrompt = bot.extraSystemPrompt.trim()
      ? `${basePrompt}\n\n## ADDITIONAL OPERATOR INSTRUCTIONS (PER-BOT OVERRIDE)\n${bot.extraSystemPrompt.trim()}`
      : basePrompt;

    const agent = new Agent({
      initialState: {
        systemPrompt,
        model,
        thinkingLevel: bot.thinkingLevel,
        tools: this.buildToolsForBot(bot),
        messages: branch.messages,
      },
      transformContext: async (msgs) => compactMessagesForLlm(msgs),
      streamFn: async (m, ctx, opts) => {
        const providerId = String(m.provider || effectiveProviderCfg.provider || "").trim();
        return createRetryingStream(
          async () => {
            const limit = this.getProviderConcurrencyLimit(providerId);
            if (!limit || limit <= 0) {
              return streamSimple(m, ctx, opts);
            }
            const sem = this.getProviderSemaphore(providerId, limit);
            const release = await sem.acquire(opts?.signal);
            if (!release) {
              return streamSimple(m, ctx, opts);
            }
            try {
              const s = streamSimple(m, ctx, opts);
              s.result().then(
                () => release(),
                () => release(),
              );
              return s;
            } catch (err) {
              release();
              throw err;
            }
          },
          {
            model: m,
            maxRetries: 3,
            baseDelayMs: 1500,
            maxDelayMs: 15_000,
            signal: opts?.signal,
            onRetry: ({ attempt, maxRetries, delayMs, error }) => {
              const sec = (delayMs / 1000).toFixed(1);
              bot.liveActivity = `限流/瞬时波动，${sec}s 后自动重试 (${attempt}/${maxRetries})...`;
              this.pushEvent(bot, {
                kind: "system",
                title: `瞬时接口报错 · 自动退避重试 (${attempt}/${maxRetries})`,
                body: `等待 ${sec}s 后重试（原因：${error.slice(0, 180)}）`,
              });
              this.emit("state_dirty", { source: "retry_backoff", botId: bot.role.id });
            },
          },
        );
      },
      getApiKey: (provider) =>
        providerOverride?.apiKey?.trim() ||
        (providerOverride ? this.resolveProviderKeyInfo(provider || providerOverride.provider).apiKey : undefined) ||
        this.resolveBotKeyInfo(bot, provider).apiKey,
      toolExecution: "sequential",
      beforeToolCall: async ({ toolCall, args }) => {
        const a = (args || {}) as Record<string, any>;
        const maxSteps =
          this.maxToolCallsPerTurnOverride ??
          (bot.role.id === "DIRECTOR" ? DIRECTOR_MAX_TOOL_CALLS_PER_TURN : DEFAULT_MAX_TOOL_CALLS_PER_TURN);
        let verdict: GuardrailResult | null = evaluateTurnLoopGuard(
          bot,
          toolCall.name,
          a,
          maxSteps,
          MAX_CONSECUTIVE_SAME_READ,
        );
        if (verdict.ok) {
          verdict = null;
          if (toolCall.name === "write" || toolCall.name === "edit") {
            verdict = this.projectRoot
              ? checkPathFence(this.projectRoot, bot.role, String(a.path || ""))
              : { ok: false, code: "NO_PROJECT", reason: "尚未加载项目工作区，禁止写文件。" };
          } else if (toolCall.name === "bash") {
            verdict = checkCommandFence(bot.role, String(a.command || ""));
          }
        }
        if (verdict && !verdict.ok) {
          bot.guardrailBlocks += 1;
          bot.currentRunGuardrailBlocks += 1;
          this.pushEvent(bot, {
            kind: "guardrail_blocked",
            title: `BLOCKED · ${verdict.code}`,
            body: verdict.reason,
            meta: { tool: toolCall.name, args: a, ...verdict.details },
          });
          this.emit("roster_updated", this.getRosterSummary());
          return { block: true, reason: verdict.reason };
        }
        return undefined;
      },
    });

    agent.subscribe((event: AgentEvent) => {
      if (bot.agent !== agent) return;
      if (event.type === "tool_execution_start") {
        bot.liveToolName = event.toolName;
        const a = (event.args || {}) as Record<string, any>;
        if (event.toolName === "bash" && a.command) {
          bot.liveActivity = `运行命令: ${String(a.command).replace(/\s+/g, " ").slice(0, 90)}`;
        } else if (event.toolName === "run_blender" && a.script) {
          bot.liveActivity = `Blender (${a.mode || "cpu"}): ${String(a.script).slice(0, 80)}`;
        } else if (event.toolName === "board_mail") {
          bot.liveActivity = `站内信 (${a.action || "read"}${a.to ? ` -> ${a.to}` : ""})`;
        } else if (event.toolName === "list_dir") {
          bot.liveActivity = `列目录: ${String(a.path || ".").slice(0, 80)}`;
        } else if (event.toolName === "grep_files" && a.pattern) {
          bot.liveActivity = `搜索文本: ${String(a.pattern).slice(0, 70)}`;
        } else if (event.toolName === "sync_crew_to_areas") {
          bot.liveActivity = "按 config.json 同步剧组区域与围栏...";
        } else if ((event.toolName === "read" || event.toolName === "write" || event.toolName === "edit") && a.path) {
          bot.liveActivity = `${event.toolName}: ${String(a.path).slice(0, 90)}`;
        } else if (event.toolName === "dispatch_bot" && a.botId) {
          bot.liveActivity = `派活 -> ${String(a.botId).toUpperCase()}`;
        } else if (event.toolName === "wait_bots") {
          bot.liveActivity = "等待并行子 Agent 交付...";
        } else if (event.toolName === "run_pipeline" && a.taskId) {
          bot.liveActivity = `管线任务: ${String(a.taskId)}`;
        } else {
          bot.liveActivity = `调用工具: ${event.toolName}`;
        }
        this.pushEvent(bot, {
          kind: "tool_start",
          title: `Tool -> ${event.toolName}`,
          body: JSON.stringify(event.args),
        });
        this.emit("state_dirty", { source: "tool_start", botId: bot.role.id, tool: event.toolName });
      } else if (event.type === "tool_execution_end") {
        bot.liveToolName = null;
        bot.liveActivity = event.isError
          ? `工具 ${event.toolName} 执行报错，正在分析...`
          : `已完成 ${event.toolName}，正在思考下一步...`;
        const text =
          event.result?.content
            ?.filter((c: any) => c.type === "text")
            .map((c: any) => c.text)
            .join("\n")
            .slice(0, 1500) || "";
        this.pushEvent(bot, {
          kind: event.isError ? "error" : "tool_end",
          title: `Tool ${event.isError ? "FAILED" : "OK"} <- ${event.toolName}`,
          body: text,
        });
        this.emit("state_dirty", { source: "tool_end", botId: bot.role.id, tool: event.toolName });
      } else if (event.type === "message_end" && event.message.role === "assistant") {
        const msg = event.message as any;
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        const text = blocks
          .filter((c: any) => c.type === "text" && typeof c.text === "string")
          .map((c: any) => c.text)
          .join("\n")
          .trim();
        const thinking = blocks
          .filter((c: any) => c.type === "thinking" && typeof c.thinking === "string")
          .map((c: any) => c.thinking)
          .join("\n")
          .trim();
        const toolCalls = blocks.filter((c: any) => c.type === "toolCall");
        const stopReason = String(msg.stopReason || "stop");

        if (stopReason === "error") {
          const errText = String(msg.errorMessage || "模型接口返回异常（stopReason=error）");
          bot.status = "error";
          bot.lastError = errText;
          bot.liveActivity = `请求报错: ${errText.slice(0, 90)}`;
          this.pushEvent(bot, {
            kind: "error",
            title: `模型接口报错 (${bot.providerConfig.modelId})`,
            body: errText,
          });
          if (isContentFilterError(errText)) {
            // Mark agent for clean rebuild once run settles so poisoned images cannot lock future turns
            bot.pendingAgentRebuild = true;
          }
        } else if (text) {
          bot.emptyTurnRecoveries = 0;
          const firstLine = text.split("\n").map((l: string) => l.trim()).find(Boolean) || "";
          if (firstLine) bot.liveActivity = firstLine.slice(0, 120);
          this.pushEvent(bot, {
            kind: "assistant",
            title: `${bot.role.name} (${bot.providerConfig.modelId})`,
            body: text,
          });
        } else if (toolCalls.length > 0) {
          bot.emptyTurnRecoveries = 0;
        } else if (stopReason !== "aborted") {
          // Reasoning models (e.g. step-5 on huge contexts) occasionally write their final reply or a raw
          // XML `<tool_call_...>` inside `reasoning_content` (`thinking`) and stop with empty `content`.
          // Auto-recover ONCE via Pi's native `followUp()` queue; if still empty, surface cleanly so the UI
          // never ends in unexplained silence.
          const hasLeakedXmlTool = LEAKED_XML_TOOL_RE.test(thinking);
          if (bot.emptyTurnRecoveries < 1) {
            bot.emptyTurnRecoveries += 1;
            const traceTitle =
              stopReason === "length"
                ? "思考过程达到输出上限 · 自动续跑收尾"
                : hasLeakedXmlTool
                  ? "检测到工具调用误入思考链 · 自动纠偏续跑"
                  : "模型仅返回思考链（正文为空）· 自动续跑输出正文";
            const nudge =
              stopReason === "length"
                ? "你上一轮思考达到了 max_tokens 输出上限，尚未输出正式答复。请精简思考过程，直接给出清晰简洁的中文答复或发起必要的工具调用。"
                : hasLeakedXmlTool
                  ? "你刚才把工具调用标签误写在了思考过程（thinking）中，没有通过正式函数调用执行，也没有向用户输出正文。请直接通过正式 tool call 执行下一步，或直接给出清晰的中文答复。"
                  : "你刚才把回答写在了思考过程中，正式回复正文为空。请不要重复冗长思考，直接向用户输出清晰完整的中文答复。";
            bot.liveActivity = traceTitle;
            this.pushEvent(bot, {
              kind: "system",
              title: traceTitle,
              body: thinking
                ? `已自动发送 1 次续跑纠偏（原因：stopReason=${stopReason}，thinking=${thinking.length} 字，正文=0 字）。\n思考链末尾片段：${thinking.slice(-240)}`
                : `模型返回空正文（stopReason=${stopReason}），已自动触发 1 次续跑纠偏。`,
            });
            agent.followUp({
              role: "user",
              content: nudge,
              timestamp: Date.now(),
            });
          } else {
            const cleanThinking = stripLeakedXmlToolTags(thinking);
            if (cleanThinking) {
              bot.liveActivity = cleanThinking.slice(0, 120);
              this.pushEvent(bot, {
                kind: "assistant",
                title: `${bot.role.name} (${bot.providerConfig.modelId} · 思考链兜底显示)`,
                body: `（模型未输出正式正文，以下为提取的思考结论）\n\n${cleanThinking}`,
              });
            } else {
              this.pushEvent(bot, {
                kind: "system",
                title: `模型本轮未输出有效正文（stopReason=${stopReason}）`,
                body: "自动续跑后模型仍未输出正文或有效工具调用。建议再发一句简短追问，或点击右上角 /fork 开启清爽分支。",
              });
            }
          }
        }
        if (msg.usage) {
          bot.inputTokens += Number(msg.usage.input || 0);
          bot.outputTokens += Number(msg.usage.output || 0);
          bot.costUsd += Number(msg.usage.cost?.total || 0);
          if (bot.costUsd > bot.role.budgetUsd) {
            bot.status = "blocked";
            bot.lastError = `Budget cap $${bot.role.budgetUsd.toFixed(2)} exceeded ($${bot.costUsd.toFixed(4)})`;
            agent.abort();
            this.pushEvent(bot, {
              kind: "guardrail_blocked",
              title: "BUDGET CIRCUIT BREAKER TRIGGERED",
              body: bot.lastError,
            });
          }
          this.emit("roster_updated", this.getRosterSummary());
        }
      } else if (event.type === "agent_end") {
        const br = bot.branches.get(bot.activeBranchId)!;
        const endedWith451 = bot.status === "error" && isContentFilterError(bot.lastError || "");
        br.messages = endedWith451
          ? stripImagePayloads(agent.state.messages)
          : [...agent.state.messages];
        if (this.projectRoot && bot.role.requiredGate !== "none" && bot.status !== "error" && bot.status !== "blocked") {
          const gate = checkCompletionGate(this.projectRoot, bot.role);
          this.pushEvent(bot, {
            kind: "gate_result",
            title: gate.ok ? "Completion Gate Verified" : "Completion Gate Pending",
            body: gate.reason,
            meta: gate.details,
          });
          if (bot.status === "working") {
            bot.status = gate.ok ? "done" : "needs_input";
          }
        } else if (bot.status === "working") {
          bot.status = "done";
        }
        this.finalizeWorkingState(bot);
        this.emit("roster_updated", this.getRosterSummary());
        this.emit("state_dirty", { source: "agent_end", botId: bot.role.id });
        this.schedulePersist(bot.role.id);
      }
    });

    bot.agent = agent;
    return agent;
  }

  private async runSubBotTurn(
    bot: BotRuntimeState,
    text: string,
    userTitle = "你",
    providerOverride?: ProviderConfig,
  ): Promise<{ ok: boolean; text: string; error?: string }> {
    if (!providerOverride && bot.status === "working") {
      return { ok: false, text: "", error: `${bot.role.id} 正在执行中，请稍候。` };
    }
    if (!providerOverride) {
      this.pushEvent(bot, { kind: "user", title: userTitle, body: text });
    }

    const keyInfo = providerOverride
      ? {
          apiKey: providerOverride.apiKey?.trim() || this.resolveProviderKeyInfo(providerOverride.provider).apiKey,
          envVars: this.resolveProviderKeyInfo(providerOverride.provider).envVars,
        }
      : this.resolveBotKeyInfo(bot);
    if (!keyInfo.apiKey) {
      bot.status = "needs_input";
      const effProv = providerOverride || bot.providerConfig;
      const envHint = keyInfo.envVars.length ? `或配置环境变量 ${keyInfo.envVars.join(" / ")}` : "";
      const msg =
        `「${bot.role.name}」当前接入「${effProv.provider}/${effProv.modelId}」尚未配置 API Key。` +
        `请点右上角「设置」或该角色「配置」填入密钥（支持按提供商共享或为该 Subagent 单独配置，仅存内存/系统钥匙串不落明文盘）${envHint}。`;
      this.pushEvent(bot, { kind: "system", title: "需要配置 API Key 才能发起在线对话", body: msg });
      this.emit("roster_updated", this.getRosterSummary());
      return { ok: false, text: "", error: msg };
    }

    const agent = this.ensurePiAgent(bot, providerOverride);
    if (!providerOverride && agent.state.isStreaming) {
      await Promise.race([
        agent.waitForIdle(),
        new Promise<void>((r) => setTimeout(r, 2500)),
      ]);
      if (agent.state.isStreaming) {
        const br = bot.branches.get(bot.activeBranchId)!;
        br.messages = [...agent.state.messages];
        bot.agent = null;
        agent.clearAllQueues();
        agent.abort();
      }
    }
    const activeAgent = providerOverride ? agent : this.ensurePiAgent(bot);
    const startMsgIndex = activeAgent.state.messages.length;
    bot.status = "working";
    bot.emptyTurnRecoveries = 0;
    bot.turnToolCallCount = 0;
    bot.consecutiveReadCounts.clear();
    bot.currentRunGuardrailBlocks = 0;
    bot.workingStartedAt = Date.now();
    bot.liveToolName = null;
    bot.liveActivity = providerOverride
      ? `备选视觉模型 (${providerOverride.provider}/${providerOverride.modelId}) 重试中...`
      : "正在思考与规划任务...";
    bot.lastError = null;
    this.emit("roster_updated", this.getRosterSummary());
    this.emit("state_dirty", { source: "bot_started", botId: bot.role.id });

    try {
      await activeAgent.prompt(text);
      await activeAgent.waitForIdle();
      const output = extractLastAssistantText(activeAgent.state.messages, startMsgIndex);
      const outcome = inspectPiTurnOutcome(activeAgent.state.messages, startMsgIndex);
      const curStatus = bot.status as BotRuntimeStatus;

      if (outcome.failed || curStatus === "error" || curStatus === "blocked") {
        const baseErr =
          outcome.errorMessage ||
          bot.lastError ||
          String((activeAgent.state as any)?.errorMessage || "") ||
          "子 Bot 模型接口调用失败";
        let finalErr = baseErr;

        // Auto-quarantine poisoned context on HTTP 451 / content-filter blocks so future
        // dispatches to this bot do not die in a permanent 2-second 451 loop!
        if (isContentFilterError(baseErr)) {
          const br = bot.branches.get(bot.activeBranchId);
          if (br) {
            br.messages = stripImagePayloads(activeAgent.state.messages.slice(0, startMsgIndex));
            this.dirtyMessageBots.add(bot.role.id);
          }
          bot.agent = null;
          bot.pendingAgentRebuild = false;

          // Automatically fail over to configured 451 Fallback Vision Model once!
          if (!providerOverride) {
            const fb = this.resolveFallbackVisionForBot(bot);
            if (fb) {
              const imgHint = outcome.readImagePaths.length
                ? `（触发风控的图片：${outcome.readImagePaths.join("、")}）`
                : "";
              this.pushEvent(bot, {
                kind: "system",
                title: `451 风控自动切换备选视觉模型 -> ${fb.config.provider}/${fb.config.modelId}`,
                body: `主模型 ${bot.providerConfig.provider}/${bot.providerConfig.modelId} 命中内容风控${imgHint}，已隔离主上下文并自动使用备选视觉模型重跑本轮任务（确保可正常打开实拍参考照）。`,
              });
              bot.status = "idle";
              const fbRes = await this.runSubBotTurn(bot, text, userTitle, fb.config);
              if (fbRes.ok) {
                // Keep primary model clean for subsequent turns by unloading image base64 & resetting agent
                const curBr = bot.branches.get(bot.activeBranchId);
                if (curBr) {
                  curBr.messages = stripImagePayloads(curBr.messages);
                  this.dirtyMessageBots.add(bot.role.id);
                }
                bot.agent = null;
                return fbRes;
              }
              finalErr = `[主模型 451 + 备选视觉模型 ${fb.config.provider}/${fb.config.modelId} 失败] ${fbRes.error || baseErr}`;
            } else {
              const imgHint = outcome.readImagePaths.length
                ? `本轮读取的图片：${outcome.readImagePaths.join("、")}。`
                : "";
              finalErr =
                `[上游模型内容风控拦截 451] ${baseErr}。${imgHint}` +
                `Harness 已自动回滚并卸载中毒图片上下文以防后续连环 451；建议在「设置 -> 初始默认值」配置「451 备选视觉模型」，或为「${bot.role.name}」切换其他视觉模型后重试。`;
              this.pushEvent(bot, {
                kind: "system",
                title: "已自动隔离 451 风控中毒上下文",
                body: finalErr,
              });
            }
          }
        }

        if (curStatus !== "blocked") {
          bot.status = "error";
        }
        bot.lastError = finalErr;
        return { ok: false, text: output, error: finalErr };
      }

      if (providerOverride) {
        // After a successful one-shot fallback turn, clear temporary agent so next turn resumes primary model cleanly
        const curBr = bot.branches.get(bot.activeBranchId);
        if (curBr) {
          curBr.messages = stripImagePayloads(activeAgent.state.messages);
          this.dirtyMessageBots.add(bot.role.id);
        }
        bot.agent = null;
      }

      return { ok: true, text: output };
    } catch (err) {
      bot.status = "error";
      bot.lastError = err instanceof Error ? err.message : String(err);
      this.finalizeWorkingState(bot);
      this.pushEvent(bot, { kind: "error", title: "Pi Runtime Error", body: bot.lastError });
      this.emit("roster_updated", this.getRosterSummary());
      this.emit("state_dirty", { source: "bot_error", botId: bot.role.id });
      return { ok: false, text: "", error: bot.lastError };
    } finally {
      if (bot.status === "working") {
        bot.status = "done";
      }
      this.finalizeWorkingState(bot);
      this.emit("roster_updated", this.getRosterSummary());
      this.emit("state_dirty", { source: "bot_finished", botId: bot.role.id });
    }
  }

  /**
   * Non-blocking trigger for HTTP API; starts the Pi Agent turn and streams progress via SSE.
   * Supports optional multimodal image attachments (`images`) forwarded natively to Pi-AI.
   */
  public async sendPrompt(
    botId: string,
    text: string,
    images?: PromptImageInput[],
  ): Promise<{ ok: boolean; queued?: "steer"; error?: string }> {
    const bot = this.bots.get(botId.toUpperCase());
    if (!bot) return { ok: false, error: `Unknown bot: ${botId}` };

    const cleanImages = Array.isArray(images)
      ? images
          .slice(0, 8)
          .map((img, idx) => {
            const rawData = String(img?.data || "").trim();
            const match = rawData.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            const mimeType = match ? match[1] : String(img?.mimeType || "image/png").trim();
            const data = match ? match[2] : rawData;
            const name = String(img?.name || `image-${idx + 1}`).trim();
            return { name, mimeType, data };
          })
          .filter((img) => img.data.length > 16 && img.mimeType.startsWith("image/"))
      : [];

    const effectiveText =
      text.trim() || (cleanImages.length > 0 ? "请结合附带图片进行分析与处理。" : "");
    if (!effectiveText) {
      return { ok: false, error: "Empty prompt" };
    }

    if (bot.role.id === "DIRECTOR") {
      this.resetDirectorDispatchCounter();
    }

    // Persist uploaded images to `<projectRoot>/.studio/uploads/` so the UI can display crisp
    // thumbnails via `/api/file` without storing base64 blobs inside SQLite.
    const imageMeta: { name: string; mimeType: string; relPath?: string }[] = [];
    if (cleanImages.length > 0) {
      const canSave = Boolean(this.projectRoot && fs.existsSync(this.projectRoot));
      const uploadsDir = canSave ? path.join(this.projectRoot, ".studio", "uploads") : "";
      if (canSave) {
        try {
          fs.mkdirSync(uploadsDir, { recursive: true });
        } catch {
          // ignore disk mkdir error
        }
      }
      for (let i = 0; i < cleanImages.length; i++) {
        const img = cleanImages[i];
        let relPath: string | undefined;
        if (canSave) {
          const ext = img.mimeType.includes("png")
            ? "png"
            : img.mimeType.includes("webp")
              ? "webp"
              : img.mimeType.includes("gif")
                ? "gif"
                : "jpg";
          const safeBase = img.name.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/\.[^.]+$/, "").slice(0, 32) || "img";
          const fileName = `${Date.now().toString(36)}_${i}_${safeBase}.${ext}`;
          try {
            fs.writeFileSync(path.join(uploadsDir, fileName), Buffer.from(img.data, "base64"));
            relPath = `.studio/uploads/${fileName}`;
          } catch {
            // ignore save failure, still forward in-memory image to LLM
          }
        }
        imageMeta.push({ name: img.name, mimeType: img.mimeType, ...(relPath ? { relPath } : {}) });
      }
    }

    this.pushEvent(bot, {
      kind: "user",
      title: "你",
      body: effectiveText,
      ...(imageMeta.length > 0 ? { meta: { images: imageMeta } } : {}),
    });

    const keyInfo = this.resolveBotKeyInfo(bot);
    if (!keyInfo.apiKey) {
      bot.status = "needs_input";
      const envHint = keyInfo.envVars.length ? `，或设置环境变量 ${keyInfo.envVars.join(" / ")}` : "";
      const msg =
        `「${bot.role.name}」当前接入「${bot.providerConfig.provider}/${bot.providerConfig.modelId}」尚未配置 API Key。` +
        `请点击输入框左下角模型胶囊或右上角齿轮「设置」填入密钥（支持按提供商共享或为单个 Subagent 单独配置，仅存内存/系统钥匙串）${envHint}。`;
      this.pushEvent(bot, { kind: "system", title: "需要配置 API Key 才能发起在线对话", body: msg });
      this.emit("roster_updated", this.getRosterSummary());
      return { ok: false, error: msg };
    }

    const piImages: ImageContent[] = cleanImages.map((img) => ({
      type: "image",
      data: img.data,
      mimeType: img.mimeType,
    }));

    // Case 1: Bot is actively streaming -> use Pi's native steer() queue instead of colliding with prompt()!
    if (bot.agent && bot.agent.state.isStreaming && bot.status === "working") {
      bot.agent.steer({
        role: "user",
        content:
          piImages.length > 0
            ? [{ type: "text", text: effectiveText }, ...piImages]
            : effectiveText,
        timestamp: Date.now(),
      });
      this.pushEvent(bot, {
        kind: "system",
        title: "已插入运行中指令（Pi steer）",
        body: "当前角色仍在执行上一轮，新消息已安全排队，将在本步工具/回复结束后立即生效。",
      });
      return { ok: true, queued: "steer" };
    }

    // Case 2: Previous Pi run is still winding down post-agent_end or post-abort -> wait or cleanly recycle
    if (bot.agent && bot.agent.state.isStreaming) {
      const prev = bot.agent;
      await Promise.race([
        prev.waitForIdle(),
        new Promise<void>((r) => setTimeout(r, 2000)),
      ]);
      if (bot.agent === prev && prev.state.isStreaming) {
        const br = bot.branches.get(bot.activeBranchId)!;
        br.messages = [...prev.state.messages];
        bot.agent = null;
        prev.clearAllQueues();
        prev.abort();
      }
    }

    const agent = this.ensurePiAgent(bot);
    bot.status = "working";
    bot.emptyTurnRecoveries = 0;
    bot.turnToolCallCount = 0;
    bot.consecutiveReadCounts.clear();
    bot.currentRunGuardrailBlocks = 0;
    bot.workingStartedAt = Date.now();
    bot.liveToolName = null;
    bot.liveActivity = "正在分析指令并生成回复...";
    bot.lastError = null;
    this.emit("roster_updated", this.getRosterSummary());
    this.emit("state_dirty", { source: "bot_started", botId: bot.role.id });

    const promptPromise =
      piImages.length > 0 ? agent.prompt(effectiveText, piImages) : agent.prompt(effectiveText);
    const onPromptError = (err: unknown) => {
      if (bot.agent !== agent && !(bot.agent === null && bot.status === "working")) return;
      bot.status = "error";
      bot.lastError = err instanceof Error ? err.message : String(err);
      this.finalizeWorkingState(bot);
      this.pushEvent(bot, { kind: "error", title: "Pi Runtime Error", body: bot.lastError });
      this.emit("roster_updated", this.getRosterSummary());
      this.emit("state_dirty", { source: "bot_error", botId: bot.role.id });
    };
    const drainLateQueuedSteering = () => {
      if (bot.agent === agent && agent.hasQueuedMessages()) {
        bot.status = "working";
        bot.workingStartedAt = bot.workingStartedAt || Date.now();
        this.emit("roster_updated", this.getRosterSummary());
        agent.continue().then(drainLateQueuedSteering, onPromptError);
        return;
      }
      // Failsafe: if prompt() settles cleanly yet agent_end did not transition status out of "working",
      // recover immediately so a bot can never freeze indefinitely.
      if (bot.status === "working" && (bot.agent === agent || bot.agent === null)) {
        bot.status = "done";
        this.finalizeWorkingState(bot);
        this.emit("roster_updated", this.getRosterSummary());
        this.emit("state_dirty", { source: "bot_settled", botId: bot.role.id });
      } else if (bot.pendingAgentRebuild && bot.status !== "working") {
        this.finalizeWorkingState(bot);
      }
    };
    promptPromise.then(drainLateQueuedSteering, onPromptError);

    return { ok: true };
  }

  /**
   * Blocking prompt runner for CLI (`hc run`) with live event callback.
   */
  public async runPromptAndWait(
    botId: string,
    text: string,
    onEvent?: (ev: ConsoleEvent) => void,
  ): Promise<{
    ok: boolean;
    text: string;
    status: BotRuntimeStatus;
    gate: GuardrailResult;
    costUsd: number;
    guardrailBlocks: number;
    error?: string;
  }> {
    const bot = this.bots.get(botId.toUpperCase());
    if (!bot) {
      return {
        ok: false,
        text: "",
        status: "error",
        gate: { ok: false, code: "UNKNOWN_BOT", reason: `Unknown bot: ${botId}` },
        costUsd: 0,
        guardrailBlocks: 0,
        error: `Unknown bot: ${botId}`,
      };
    }

    if (bot.role.id === "DIRECTOR") {
      this.resetDirectorDispatchCounter();
    }

    const unsub = onEvent
      ? this.subscribe(({ type, data }) => {
          if (type === "console_event") {
            onEvent(data as ConsoleEvent);
          }
        })
      : null;

    try {
      const res = await this.runSubBotTurn(bot, text, "CLI");
      const gate = this.projectRoot
        ? checkCompletionGate(this.projectRoot, bot.role)
        : { ok: true, code: "GATE_OK", reason: "未挂载项目目录" };
      this.persistNow();
      return {
        ok: res.ok,
        text: res.text,
        status: bot.status,
        gate,
        costUsd: Number(bot.costUsd.toFixed(4)),
        guardrailBlocks: bot.guardrailBlocks,
        error: res.error,
      };
    } finally {
      unsub?.();
    }
  }

  public abortBot(botId: string): boolean {
    const bot = this.bots.get(botId.toUpperCase());
    if (!bot) return false;
    const oldAgent = bot.agent;
    if (!oldAgent && bot.status !== "working") return false;
    if (oldAgent) {
      const br = bot.branches.get(bot.activeBranchId);
      if (br) {
        br.messages = [...oldAgent.state.messages];
      }
      // Detach immediately so late events or slow abort teardown can never block the next prompt
      bot.agent = null;
      try {
        oldAgent.clearAllQueues();
        oldAgent.abort();
      } catch {
        // ignore teardown error
      }
    }
    bot.status = "idle";
    bot.pendingAgentRebuild = false;
    bot.emptyTurnRecoveries = 0;
    bot.turnToolCallCount = 0;
    bot.consecutiveReadCounts.clear();
    bot.currentRunGuardrailBlocks = 0;
    bot.workingStartedAt = null;
    bot.liveToolName = null;
    bot.liveActivity = "已由操作员中止";
    this.dirtyMessageBots.add(bot.role.id);
    this.pushEvent(bot, { kind: "system", title: "Aborted by Operator", body: "Active Pi agent run aborted." });
    this.emit("roster_updated", this.getRosterSummary());
    this.emit("state_dirty", { source: "bot_aborted", botId: bot.role.id });
    return true;
  }

  /**
   * Zero-cost interactive Guardrail Hook verifier: executes the exact same checkPathFence /
   * checkCommandFence / checkCompletionGate functions wired into Pi's beforeToolCall hook.
   */
  public testGuardrail(
    botId: string,
    testType: "path_violation" | "bare_blender" | "completion_gate",
  ): GuardrailResult {
    const bot = this.bots.get(botId.toUpperCase());
    if (!bot) return { ok: false, code: "UNKNOWN_BOT", reason: "Unknown bot" };

    let res: GuardrailResult;
    if (testType === "path_violation") {
      const illegalPath = bot.role.id === "DIRECTOR" ? "../outside_escape.txt" : "core/layout.py";
      res = checkPathFence(this.projectRoot || process.cwd(), bot.role, illegalPath);
      this.pushEvent(bot, {
        kind: res.ok ? "tool_end" : "guardrail_blocked",
        title: `硬拦截实测 [路径围栏] -> ${res.code}`,
        body: `模拟调用 write("${illegalPath}")\n${res.reason}\n（注：零成本自测演练，不计入生产安全围栏拦截累计）`,
      });
    } else if (testType === "bare_blender") {
      const illegalCmd = "blender --python work/LIVING/build.py";
      res = checkCommandFence(bot.role, illegalCmd);
      this.pushEvent(bot, {
        kind: res.ok ? "tool_end" : "guardrail_blocked",
        title: `硬拦截实测 [q.py 命令围栏] -> ${res.code}`,
        body: `模拟调用 bash("${illegalCmd}")\n${res.reason}\n（注：零成本自测演练，不计入生产安全围栏拦截累计）`,
      });
    } else {
      res = this.projectRoot
        ? checkCompletionGate(this.projectRoot, bot.role)
        : { ok: false, code: "NO_PROJECT", reason: "尚未加载项目工作区，无法检验磁盘产物。" };
      this.pushEvent(bot, {
        kind: "gate_result",
        title: `硬拦截实测 [完工门禁] -> ${res.code}`,
        body: res.reason,
        meta: res.details,
      });
    }
    this.emit("roster_updated", this.getRosterSummary());
    return res;
  }

  public dispose(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.dirtyMeta || this.dirtyMessageBots.size > 0 || this.pendingEventsByBot.size > 0) {
      this.flushDirtyPersist();
    }
    for (const bot of this.bots.values()) {
      if (bot.agent) {
        try {
          bot.agent.abort();
        } catch {
          // ignore
        }
      }
    }
    this.watcher.close();
    this.pipeline.dispose();
    this.store?.close();
    this.store = null;
  }
}
