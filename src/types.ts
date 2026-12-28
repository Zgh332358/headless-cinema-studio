export type BotRuntimeStatus = "idle" | "working" | "needs_input" | "blocked" | "done" | "error";
export type GateType =
  | "none"
  | "script_gate"
  | "breakdown_gate"
  | "asm_gate"
  | "blender_check"
  | "audio_check"
  | "critic_verdict";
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
  modelTier: "high" | "fast";
  skillName: string;
  budgetUsd: number;
  requiredGate: GateType;
  allowedWritePrefixes: string[];
  description: string;
}

export interface BranchSummary {
  id: string;
  label: string;
  parentBranchId: string | null;
  eventCount: number;
}

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
export type ModelEndpointMode = "builtin" | "custom";
export type CustomApiProtocol = "openai-completions" | "anthropic-messages";
export type KeySource = "bot_dedicated" | "provider_pool" | "env" | "none_required" | "missing";

export interface BotIndividualConfig {
  hasCustomModel: boolean;
  mode: ModelEndpointMode;
  api?: CustomApiProtocol;
  provider: string;
  modelId: string;
  baseUrl: string;
  hasKey: boolean;
  keySource: KeySource;
  envVars: string[];
  envDetected: boolean;
  hasDedicatedKey: boolean;
  thinkingLevel: ThinkingLevel;
  extraSystemPrompt: string;
  budgetUsd: number;
  areas: string[];
  allowedWritePrefixes: string[];
  requiredGate: GateType;
}

export interface BotRosterItem {
  role: BotRole;
  status: BotRuntimeStatus;
  activeBranchId: string;
  branches: BranchSummary[];
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  guardrailBlocks: number;
  currentRunGuardrailBlocks?: number;
  modelLabel: string;
  lastError: string | null;
  botConfig: BotIndividualConfig;
}

export interface RosterSummary {
  preset?: CrewPresetId;
  totalCostUsd: number;
  bots: BotRosterItem[];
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
  currentRunGuardrailBlocks?: number;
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

export interface PromptImageInput {
  name?: string;
  mimeType: string;
  data: string;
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

export interface DispatchRecord {
  dispatchId: string;
  parentBotId: string;
  botId: string;
  botName: string;
  task: string;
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
  fullOutput: string;
  error?: string;
  createdAt: number;
  finishedAt: number;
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

export interface ComparePair {
  id: string;
  title: string;
  leftLabel: string;
  leftRel: string;
  rightLabel: string;
  rightRel: string;
}

export interface GpuTelemetry {
  available: boolean;
  name: string;
  utilizationPct: number;
  vramUsedMb: number;
  vramTotalMb: number;
  tempC: number;
  timestamp: number;
}

export interface ProjectSnapshot {
  projectRoot: string;
  exists: boolean;
  projectName: string;
  persistedStateExists?: boolean;
  film: { frames: number; fps: number; width: number; height: number; durationSec: number };
  sceneAreas: string[];
  checks: CheckAreaSummary[];
  statusNotes: Record<string, string>;
  scoreboardMd: string;
  criticNotesMd: string;
  stills: { label: string; relPath: string; group: string }[];
  comparePairs: ComparePair[];
  audio: {
    wavRel: string | null;
    specRel: string | null;
    lufs: string | null;
    truePeak: string | null;
  };
  render: {
    frozenScene: string | null;
    approved: boolean;
    stopped: boolean;
    greyboxPrevisRel?: string | null;
    exrCount: number;
    developedCount: number;
    totalFrames: number;
    videos: { name: string; relPath: string; sizeMb: number }[];
  };
  queue: {
    gpuLocked: boolean;
    cpuLocked: boolean;
  };
  phase: {
    current: number;
    labels: string[];
    greyboxReady: boolean;
    greyboxApproved?: boolean;
    allChecksPass: boolean;
    frozen: boolean;
    approved: boolean;
    finalVideoReady: boolean;
  };
  gpu: GpuTelemetry;
}

export interface SafeTierConfig {
  provider: string;
  modelId: string;
  baseUrl: string;
  mode?: ModelEndpointMode;
  api?: CustomApiProtocol;
  hasKey: boolean;
  keySource?: Exclude<KeySource, "bot_dedicated">;
  envVars?: string[];
  envDetected?: boolean;
}

export interface SafeProviderProfile {
  id: string;
  label: string;
  mode: ModelEndpointMode;
  api?: CustomApiProtocol;
  baseUrl: string;
  models: string[];
  defaultModelId?: string;
  maxConcurrency?: number;
  hasKey: boolean;
  keySource: Exclude<KeySource, "bot_dedicated">;
  envDetected: boolean;
  envVars: string[];
  builtinModels: string[];
}

export interface BuiltinProviderInfo {
  id: string;
  label: string;
  baseUrl: string;
  api?: CustomApiProtocol;
  envVars: string[];
  envDetected: boolean;
  hasKey: boolean;
  keySource: Exclude<KeySource, "bot_dedicated">;
  models: string[];
}

export interface ModelCatalogResponse {
  builtinProviders: BuiltinProviderInfo[];
  profiles: SafeProviderProfile[];
}

export interface SafeModelConfig {
  high: SafeTierConfig;
  fast: SafeTierConfig;
  fallbackVision?: SafeTierConfig | null;
  providers?: SafeProviderProfile[];
  concurrency?: ConcurrencyRuntimeSnapshot;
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

export interface PipelineTaskCatalogItem {
  id: PipelineTaskId;
  label: string;
  description: string;
}

export interface HostInfo {
  pid: number;
  port: number;
  host: string;
  version: string;
  startedAt: number;
  authRequired: boolean;
}

export interface StudioStateResponse {
  project: ProjectSnapshot;
  roster: RosterSummary;
  workflow?: WorkflowGraphSnapshot;
  config: SafeModelConfig;
  catalog?: ModelCatalogResponse;
  pipeline?: {
    jobs: PipelineJobSnapshot[];
    catalog: PipelineTaskCatalogItem[];
  };
  host?: HostInfo;
  prefs?: {
    lastProjectRoot?: string;
    recentProjects?: string[];
  };
}
