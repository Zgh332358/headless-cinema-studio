import type { AgentMessage, ThinkingLevel } from "@mariozechner/pi-agent-core";

export type GateType =
  | "none"
  | "script_gate"
  | "breakdown_gate"
  | "asm_gate"
  | "blender_check"
  | "audio_check"
  | "critic_verdict";
export type ModelTier = "high" | "fast";
export type BotRuntimeStatus = "idle" | "working" | "needs_input" | "blocked" | "done" | "error";
export type ModelEndpointMode = "builtin" | "custom";
export type CustomApiProtocol = "openai-completions" | "anthropic-messages";
export type BotDepartment = "development" | "direction" | "house" | "garden" | "character" | "post_qa";
export type CrewPresetId = "cinema-22" | "compact-7";
export type A2ATaskState = "submitted" | "working" | "input-required" | "completed" | "failed" | "rejected";

export interface BotRole {
  id: string;
  name: string;
  title: string;
  department?: BotDepartment;
  wave?: number;
  upstreamIds?: string[];
  outputArtifacts?: string[];
  isAdversarialSubAgent?: boolean;
  isPrimary?: boolean;
  isCustom?: boolean;
  avatar: string;
  accent: string;
  areas: string[];
  modelTier: ModelTier;
  skillName: string;
  budgetUsd: number;
  requiredGate: GateType;
  allowedWritePrefixes: string[];
  description: string;
}

export interface PromptImageInput {
  name?: string;
  mimeType: string;
  data: string; // base64 payload (with or without data URL prefix)
}

export interface ProviderConfig {
  provider: string;
  modelId: string;
  baseUrl?: string;
  mode?: ModelEndpointMode;
  api?: CustomApiProtocol;
  apiKey?: string; // Strictly in-memory ONLY; NEVER persisted to disk
}

export interface ProviderEndpointProfile {
  id: string;
  label: string;
  mode: ModelEndpointMode;
  api?: CustomApiProtocol;
  baseUrl: string;
  models: string[];
  envVars?: string[];
  defaultModelId?: string;
  /** Optional max simultaneous in-flight LLM requests allowed for this provider/key (0 or omitted = unlimited) */
  maxConcurrency?: number;
}

export interface ConcurrencyStepResult {
  concurrency: number;
  succeeded: number;
  rateLimited: number;
  failed: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  sampleError?: string;
}

export interface ConcurrencyTestResult {
  ok: boolean;
  provider: string;
  modelId: string;
  baseUrl?: string;
  keyFingerprint: string;
  testedLevels: number[];
  steps: ConcurrencyStepResult[];
  maxSafeConcurrency: number;
  recommendedDispatchConcurrency: number;
  totalDurationMs: number;
  summary: string;
  error?: string;
}

export interface ConcurrencyRuntimeSnapshot {
  maxConcurrentDispatches: number;
  activeDispatches: number;
  queuedDispatches: number;
  queuedBotIds: string[];
  providerLimits: Record<string, number>;
  providerInFlight: Record<string, number>;
  providerQueued: Record<string, number>;
}

export type KeySource = "bot_dedicated" | "provider_pool" | "env" | "none_required" | "missing";

export interface SafeProviderProfile extends ProviderEndpointProfile {
  hasKey: boolean;
  keySource: Exclude<KeySource, "bot_dedicated">;
  envDetected: boolean;
  envVars: string[];
  builtinModels: string[];
}

export interface ConsoleEvent {
  id: string;
  ts: number;
  botId: string;
  branchId: string;
  kind:
    | "user"
    | "assistant"
    | "tool_start"
    | "tool_end"
    | "guardrail_blocked"
    | "gate_result"
    | "dispatch"
    | "system"
    | "error";
  title: string;
  body: string;
  meta?: Record<string, unknown>;
}

export interface BotBranch {
  id: string;
  label: string;
  parentBranchId: string | null;
  createdAt: number;
  messages: AgentMessage[];
  events: ConsoleEvent[];
}

export interface BotConfigPatch {
  hasCustomModel?: boolean;
  mode?: ModelEndpointMode;
  api?: CustomApiProtocol;
  provider?: string;
  modelId?: string;
  baseUrl?: string;
  apiKey?: string;
  syncProviderKey?: boolean;
  clearApiKey?: boolean;
  thinkingLevel?: ThinkingLevel;
  budgetUsd?: number;
  areas?: string[];
  allowedWritePrefixes?: string[];
  requiredGate?: GateType;
  extraSystemPrompt?: string;
}

export interface AddBuilderBotInput {
  id: string;
  name: string;
  areas: string[];
  budgetUsd?: number;
  accent?: string;
  description?: string;
}

export interface GuardrailResult {
  ok: boolean;
  code: string;
  reason: string;
  details?: Record<string, unknown>;
}

export interface CheckAreaSummary {
  area: string;
  status: "PASS" | "WARN" | "FAIL" | "MISSING";
  failCount: number;
  warnCount: number;
  blendExists: boolean;
  blendSizeMb: number;
  checkReportPath: string;
  highlights: string[];
}

export interface DispatchRunResult {
  dispatchId: string;
  botId: string;
  botName: string;
  ok: boolean;
  gateOk: boolean;
  gateCode: string;
  gateReason: string;
  status: BotRuntimeStatus;
  attempts: number;
  costUsd: number;
  guardrailBlocks: number;
  firstLine: string;
  summary: string;
  truncated: boolean;
  totalChars: number;
  error?: string;
}

export interface DispatchRecord extends DispatchRunResult {
  parentBotId: string;
  task: string;
  fullOutput: string;
  createdAt: number;
  finishedAt: number;
}

export interface HostRecord {
  pid: number;
  port: number;
  host: string;
  token: string;
  version: string;
  startedAt: number;
  projectRoot: string;
}

export interface UserPrefs {
  lastProjectRoot?: string;
  recentProjects?: string[];
  /** Saved non-secret provider endpoint profiles (never contains apiKey) */
  providerProfiles?: ProviderEndpointProfile[];
  /** Initial default dual-tier model configs + optional 451 fallback vision model (never contains apiKey) */
  defaultModelConfig?: {
    high: Omit<ProviderConfig, "apiKey">;
    fast: Omit<ProviderConfig, "apiKey">;
    fallbackVision?: Omit<ProviderConfig, "apiKey">;
  };
  /** Saved non-secret per-subagent default endpoints (never contains apiKey) */
  botEndpoints?: Record<string, Omit<ProviderConfig, "apiKey">>;
  /** Director parallel sub-bot dispatch concurrency limit (1..12, default 3) */
  maxConcurrentDispatches?: number;
}

export type PipelineTaskId =
  | "doctor"
  | "check_area"
  | "greybox"
  | "greybox_previs"
  | "clash"
  | "freeze"
  | "batch_test"
  | "batch_run"
  | "develop"
  | "audio_check"
  | "encode";

export interface PipelineRunRequest {
  taskId: PipelineTaskId;
  area?: string;
  frames?: string;
  step?: number;
  spp?: number;
  scale?: number;
  tag?: string;
  allowGrey?: boolean;
  preview?: boolean;
  outName?: string;
}

export interface PipelineJobSnapshot {
  id: string;
  taskId: PipelineTaskId;
  label: string;
  commandDisplay: string;
  status: "running" | "done" | "error" | "killed";
  startedAt: number;
  finishedAt: number | null;
  exitCode: number | null;
  logLines: string[];
}

export interface PersistedBotSnapshot {
  role: BotRole;
  activeBranchId: string;
  branches: BotBranch[];
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  guardrailBlocks: number;
  hasCustomModel: boolean;
  providerConfig: Omit<ProviderConfig, "apiKey">;
  thinkingLevel: ThinkingLevel;
  extraSystemPrompt: string;
}

export interface PersistedHarnessState {
  schemaVersion: 1;
  savedAt: number;
  activePreset?: CrewPresetId;
  maxConcurrentDispatches?: number;
  globalConfig: {
    high: Omit<ProviderConfig, "apiKey">;
    fast: Omit<ProviderConfig, "apiKey">;
    fallbackVision?: Omit<ProviderConfig, "apiKey">;
  };
  providerProfiles?: ProviderEndpointProfile[];
  bots: PersistedBotSnapshot[];
}

export interface A2AAgentCard {
  protocolVersion: string;
  id: string;
  name: string;
  title: string;
  description: string;
  url: string;
  department: BotDepartment;
  wave: number;
  isPrimary: boolean;
  isAdversarialSubAgent: boolean;
  model: string;
  status: BotRuntimeStatus;
  capabilities: {
    streaming: boolean;
    asyncDispatch: boolean;
    autoRework: boolean;
    hardPathFence: boolean;
    hardCommandFence: boolean;
    zeroPrivilegeEscalation: boolean;
  };
  upstreamIds: string[];
  outputArtifacts: string[];
  allowedWritePrefixes: string[];
  requiredGate: GateType;
  budgetUsd: number;
  costUsd: number;
}

export interface WorkflowWaveInfo {
  wave: number;
  code: string;
  label: string;
  subtitle: string;
  status: "pending" | "active" | "done" | "blocked";
  progressPct: number;
  activeStepLabel: string;
  nodeIds: string[];
  workingCount: number;
  blockedCount: number;
  passedCount: number;
  totalCount: number;
  artifacts: { label: string; ready: boolean }[];
}

export interface WorkflowNode {
  id: string;
  name: string;
  title: string;
  department: BotDepartment;
  wave: number;
  isPrimary: boolean;
  isCustom: boolean;
  isAdversarialSubAgent: boolean;
  status: BotRuntimeStatus;
  gateStatus: "PASS" | "WARN" | "FAIL" | "MISSING" | "NA";
  gateHint: string;
  areas: string[];
  upstreamIds: string[];
  outputArtifacts: string[];
  modelLabel: string;
  costUsd: number;
  guardrailBlocks: number;
  currentRunGuardrailBlocks: number;
  currentTask: string;
  workingStartedAt?: number | null;
  liveToolName?: string | null;
  lastDispatchId?: string;
  lastDispatchState?: A2ATaskState;
  lastDispatchAttempts?: number;
  lastError: string | null;
}

export interface WorkflowEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: "flow" | "dispatch" | "rework" | "adversarial_review";
  state: A2ATaskState;
  active: boolean;
  label: string;
  attempts: number;
  ts: number;
}

export interface WorkflowGraphSnapshot {
  protocolVersion: string;
  preset: CrewPresetId;
  updatedAt: number;
  summary: {
    overallProgressPct: number;
    currentWave: number;
    currentWaveCode: string;
    currentWaveLabel: string;
    activeWaves?: number[];
    activeWorkingBots: {
      id: string;
      name: string;
      wave: number;
      task: string;
      workingStartedAt?: number | null;
      liveToolName?: string | null;
    }[];
    blockedBots: { id: string; name: string; reason: string }[];
    passedGates: number;
    totalGates: number;
    totalBots: number;
    adversarialSubAgents: number;
    totalDispatches: number;
    activeDispatches: number;
    reworkDispatches: number;
    concurrency?: ConcurrencyRuntimeSnapshot;
  };
  waves: WorkflowWaveInfo[];
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  recentDispatches: {
    dispatchId: string;
    fromId: string;
    toId: string;
    toName: string;
    state: A2ATaskState;
    attempts: number;
    gateOk: boolean;
    gateCode: string;
    costUsd: number;
    firstLine: string;
    ts: number;
  }[];
}
