import {
  CheckCircle2,
  Gauge,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Wifi,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { apiJson, isTauriDesktop } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import type {
  BuiltinProviderInfo,
  ConcurrencyTestResult,
  CustomApiProtocol,
  KeySource,
  ModelCatalogResponse,
  ModelEndpointMode,
  ThinkingLevel,
} from "../types";
import { Badge, Button } from "./ui/primitives";

export interface EndpointDraft {
  mode: ModelEndpointMode;
  provider: string;
  modelId: string;
  baseUrl: string;
  api?: CustomApiProtocol;
  apiKey: string;
  syncProviderKey: boolean;
  clearApiKey: boolean;
  storeInKeychain: boolean;
  thinkingLevel: ThinkingLevel;
}

export const FALLBACK_BUILTIN_PROVIDERS: BuiltinProviderInfo[] = [
  {
    id: "stepfun",
    label: "阶跃星辰 StepFun",
    baseUrl: "https://api.stepfun.com/v1",
    api: "openai-completions",
    envVars: ["STEPFUN_API_KEY", "STEP_API_KEY"],
    envDetected: false,
    hasKey: false,
    keySource: "missing",
    models: ["step-5", "step-2-mini", "step-2-16k", "step-1v-8k"],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    api: "openai-completions",
    envVars: ["DEEPSEEK_API_KEY"],
    envDetected: false,
    hasKey: false,
    keySource: "missing",
    models: ["deepseek-reasoner", "deepseek-chat"],
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    envVars: ["OPENAI_API_KEY"],
    envDetected: false,
    hasKey: false,
    keySource: "missing",
    models: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o", "o4-mini"],
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    baseUrl: "https://api.anthropic.com",
    api: "anthropic-messages",
    envVars: ["ANTHROPIC_API_KEY"],
    envDetected: false,
    hasKey: false,
    keySource: "missing",
    models: ["claude-sonnet-4-20250514", "claude-3-5-haiku-latest"],
  },
  {
    id: "google",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    envDetected: false,
    hasKey: false,
    keySource: "missing",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  {
    id: "moonshotai-cn",
    label: "Moonshot / Kimi (国内)",
    baseUrl: "https://api.moonshot.cn/v1",
    api: "openai-completions",
    envVars: ["MOONSHOT_API_KEY"],
    envDetected: false,
    hasKey: false,
    keySource: "missing",
    models: ["kimi-k2-0711-preview", "moonshot-v1-auto"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    api: "openai-completions",
    envVars: ["OPENROUTER_API_KEY"],
    envDetected: false,
    hasKey: false,
    keySource: "missing",
    models: ["anthropic/claude-sonnet-4", "openai/gpt-4.1"],
  },
  {
    id: "ollama",
    label: "Ollama 本地模型",
    baseUrl: "http://127.0.0.1:11434/v1",
    api: "openai-completions",
    envVars: [],
    envDetected: false,
    hasKey: true,
    keySource: "none_required",
    models: ["qwen2.5-coder:32b", "qwen3:32b", "deepseek-r1:32b"],
  },
];

const THINKING_OPTIONS: { value: ThinkingLevel; label: string }[] = [
  { value: "off", label: "off（关闭思考）" },
  { value: "minimal", label: "minimal（极简）" },
  { value: "low", label: "low（轻量快速）" },
  { value: "medium", label: "medium（均衡）" },
  { value: "high", label: "high（深度推理）" },
  { value: "xhigh", label: "xhigh（极限推理）" },
];

export function formatKeySourceLabel(source?: KeySource, lang: "zh" | "en" = "zh"): string {
  switch (source) {
    case "bot_dedicated":
      return lang === "zh" ? "独立密钥就绪" : "Dedicated Key Ready";
    case "provider_pool":
      return lang === "zh" ? "提供商密钥就绪" : "Provider Key Ready";
    case "env":
      return lang === "zh" ? "环境变量就绪" : "Env Key Ready";
    case "none_required":
      return lang === "zh" ? "本地免密钥" : "No Key Needed";
    default:
      return lang === "zh" ? "未配置密钥" : "Key Missing";
  }
}

interface SubagentEndpointEditorProps {
  botId?: string;
  catalog: ModelCatalogResponse | null;
  draft: EndpointDraft;
  onChange: (patch: Partial<EndpointDraft>) => void;
  hasDedicatedKey?: boolean;
  showThinkingLevel?: boolean;
  showSyncProviderToggle?: boolean;
}

export function SubagentEndpointEditor({
  botId,
  catalog,
  draft,
  onChange,
  hasDedicatedKey = false,
  showThinkingLevel = true,
  showSyncProviderToggle = true,
}: SubagentEndpointEditorProps) {
  const { lang, L } = useI18n();
  const [discovering, setDiscovering] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [discoverNote, setDiscoverNote] = useState<string | null>(null);
  const [addingModel, setAddingModel] = useState(false);
  const [newModelInput, setNewModelInput] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    message: string;
  } | null>(null);
  const [probeMax, setProbeMax] = useState(6);
  const [probingConc, setProbingConc] = useState(false);
  const [concResult, setConcResult] = useState<ConcurrencyTestResult | null>(null);
  const [applyingConc, setApplyingConc] = useState(false);

  const builtinProviders =
    catalog?.builtinProviders && catalog.builtinProviders.length > 0
      ? catalog.builtinProviders
      : FALLBACK_BUILTIN_PROVIDERS;
  const savedProfiles = catalog?.profiles || [];

  const matchedProfile = useMemo(
    () => savedProfiles.find((p) => p.id === draft.provider),
    [savedProfiles, draft.provider],
  );
  const matchedBuiltin = useMemo(
    () => builtinProviders.find((p) => p.id === draft.provider),
    [builtinProviders, draft.provider],
  );

  const availableModels = useMemo(() => {
    const set = new Set<string>();
    if (draft.modelId.trim()) set.add(draft.modelId.trim());
    for (const m of discoveredModels) set.add(m);
    for (const m of matchedProfile?.models || []) set.add(m);
    for (const m of matchedBuiltin?.models || []) set.add(m);
    return Array.from(set);
  }, [draft.modelId, discoveredModels, matchedProfile, matchedBuiltin]);

  const envVars = matchedProfile?.envVars || matchedBuiltin?.envVars || [];
  const providerHasKey = Boolean(matchedProfile?.hasKey || matchedBuiltin?.hasKey);
  const providerKeySource = matchedProfile?.keySource || matchedBuiltin?.keySource || "missing";
  const envDetected = Boolean(matchedProfile?.envDetected || matchedBuiltin?.envDetected);
  const isOllama = draft.provider.trim() === "ollama";
  const effectiveReady =
    isOllama ||
    Boolean(draft.apiKey.trim()) ||
    (hasDedicatedKey && !draft.clearApiKey) ||
    providerHasKey;

  const inputCls =
    "w-full rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2.5 py-1.5 font-mono-code text-xs text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:border-[var(--hc-accent)] focus:outline-none";

  const handleSelectPresetProvider = (nextId: string) => {
    const prof = savedProfiles.find((p) => p.id === nextId);
    const built = builtinProviders.find((p) => p.id === nextId);
    const nextBaseUrl = prof?.baseUrl || built?.baseUrl || "";
    const nextModels = prof?.models?.length ? prof.models : built?.models || [];
    const nextModel = nextModels[0] || "";
    setDiscoveredModels([]);
    setDiscoverNote(null);
    setTestResult(null);
    setConcResult(null);
    onChange({
      mode: prof?.mode || (built ? "builtin" : "custom"),
      provider: nextId,
      baseUrl: nextBaseUrl,
      api: prof?.api || built?.api,
      ...(nextModel ? { modelId: nextModel } : {}),
      syncProviderKey: !(prof?.hasKey || built?.hasKey),
    });
  };

  const handleDiscover = async () => {
    if (!draft.provider.trim()) return;
    setDiscovering(true);
    setDiscoverNote(null);
    try {
      const res = await apiJson<{
        ok: boolean;
        models?: string[];
        source?: string;
        warning?: string;
        error?: string;
      }>("/api/models/discover", {
        method: "POST",
        body: JSON.stringify({
          provider: draft.provider.trim(),
          baseUrl: draft.baseUrl.trim(),
          api: draft.api,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        }),
      });
      if (res.models && res.models.length > 0) {
        setDiscoveredModels(res.models);
        if (!draft.modelId.trim()) {
          onChange({ modelId: res.models[0] });
        }
        setDiscoverNote(
          res.warning ||
            `已获取 ${res.models.length} 个可用模型（来源：${res.source === "live" ? "实时接口 /models" : "内置目录"}）`,
        );
      } else {
        setDiscoverNote(res.error || "未获取到模型列表，可直接手动输入模型 ID");
      }
    } catch (err) {
      setDiscoverNote(`获取模型失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDiscovering(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiJson<{
        ok: boolean;
        latencyMs: number;
        replyPreview?: string;
        error?: string;
      }>("/api/models/test", {
        method: "POST",
        body: JSON.stringify({
          ...(botId ? { botId } : {}),
          provider: draft.provider.trim(),
          modelId: draft.modelId.trim(),
          baseUrl: draft.baseUrl.trim(),
          mode: draft.mode,
          api: draft.api,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        }),
      });
      setTestResult({
        ok: Boolean(res.ok),
        latencyMs: res.latencyMs || 0,
        message: res.ok
          ? `连通成功（${res.latencyMs}ms · 回复：${res.replyPreview || "OK"}）`
          : res.error || "连接失败",
      });
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestConcurrency = async () => {
    setProbingConc(true);
    setConcResult(null);
    try {
      const res = await apiJson<ConcurrencyTestResult>("/api/models/test-concurrency", {
        method: "POST",
        body: JSON.stringify({
          ...(botId ? { botId } : {}),
          provider: draft.provider.trim(),
          modelId: draft.modelId.trim(),
          baseUrl: draft.baseUrl.trim(),
          mode: draft.mode,
          api: draft.api,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
          maxProbe: probeMax,
          stopOnRateLimit: true,
        }),
      });
      setConcResult(res);
    } catch (err) {
      setConcResult({
        ok: false,
        provider: draft.provider.trim(),
        modelId: draft.modelId.trim(),
        keyFingerprint: "error",
        testedLevels: [],
        steps: [],
        maxSafeConcurrency: 0,
        recommendedDispatchConcurrency: 1,
        totalDurationMs: 0,
        summary: err instanceof Error ? err.message : String(err),
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProbingConc(false);
    }
  };

  const handleApplyConcurrencyLimit = async (mode: "provider" | "director") => {
    if (!concResult || concResult.maxSafeConcurrency <= 0) return;
    setApplyingConc(true);
    try {
      const body =
        mode === "provider"
          ? { providerLimits: { [concResult.provider]: concResult.maxSafeConcurrency } }
          : { maxConcurrentDispatches: concResult.recommendedDispatchConcurrency };
      const res = await apiJson<{ ok: boolean }>("/api/concurrency", {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (res.ok) {
        toast.success(
          mode === "provider"
            ? L(
                `已将「${concResult.provider}」API Key 并发上限设为 ${concResult.maxSafeConcurrency}`,
                `Set ${concResult.provider} API key max concurrency to ${concResult.maxSafeConcurrency}`,
              )
            : L(
                `已将总控并行派活并发上限设为 ${concResult.recommendedDispatchConcurrency}`,
                `Set Director dispatch concurrency to ${concResult.recommendedDispatchConcurrency}`,
              ),
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "应用并发配置失败");
    } finally {
      setApplyingConc(false);
    }
  };

  const handleConfirmAddModel = () => {
    const clean = newModelInput.trim();
    if (!clean) return;
    setDiscoveredModels((prev) => Array.from(new Set([clean, ...prev])));
    onChange({ modelId: clean });
    setNewModelInput("");
    setAddingModel(false);
  };

  const providerOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: { id: string; label: string; hasKey: boolean }[] = [];
    for (const p of savedProfiles) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      list.push({ id: p.id, label: p.label, hasKey: p.hasKey });
    }
    for (const p of builtinProviders) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      list.push({ id: p.id, label: p.label, hasKey: p.hasKey });
    }
    return list;
  }, [savedProfiles, builtinProviders]);

  return (
    <div className="space-y-3.5 rounded-[12px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-3.5">
      {/* Status & Live Test Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={effectiveReady ? "ok" : "warn"}>
            <KeyRound className="h-2.5 w-2.5" />
            {draft.apiKey.trim()
              ? L("将保存新密钥", "New Key Ready to Save")
              : hasDedicatedKey && !draft.clearApiKey
                ? L("独立密钥就绪", "Dedicated Key Ready")
                : formatKeySourceLabel(providerKeySource, lang)}
          </Badge>
          {matchedProfile?.maxConcurrency && matchedProfile.maxConcurrency > 0 && (
            <Badge variant="accent" className="font-mono-code">
              {L(`并发上限 ${matchedProfile.maxConcurrency}`, `Max ${matchedProfile.maxConcurrency}`)}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            onClick={handleTest}
            disabled={testing || probingConc || !draft.provider.trim() || !draft.modelId.trim()}
          >
            {testing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wifi className="h-3 w-3" />}
            {L("测试连通", "Test")}
          </Button>
          <select
            value={probeMax}
            onChange={(e) => setProbeMax(Number(e.target.value))}
            title={L("并发阶梯探测上限", "Max concurrency probe level")}
            className="h-6 rounded-[6px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-1.5 font-mono-code text-[10.5px] text-[var(--hc-text)] focus:border-[var(--hc-accent)] focus:outline-none"
          >
            {[4, 6, 8, 10, 12].map((n) => (
              <option key={n} value={n}>
                1→{n}
              </option>
            ))}
          </select>
          <Button
            size="xs"
            variant="secondary"
            onClick={handleTestConcurrency}
            disabled={probingConc || testing || !draft.provider.trim() || !draft.modelId.trim()}
            title={L("对该 API Key 单独发起阶梯并发压测，测出 429 真实上限", "Probe this API key's exact concurrency ceiling")}
          >
            {probingConc ? <Loader2 className="h-3 w-3 animate-spin" /> : <Gauge className="h-3 w-3 text-[var(--hc-accent)]" />}
            {probingConc ? L("探测中...", "Probing...") : L("并发测试", "Concurrency Test")}
          </Button>
        </div>
      </div>

      {/* Unified Provider / Protocol / Base URL fields */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
          <span>{L("快速选择提供商", "Provider Preset")}</span>
          <select
            value={
              providerOptions.some((p) => p.id === draft.provider)
                ? draft.provider
                : "__custom__"
            }
            onChange={(e) => {
              if (e.target.value !== "__custom__") {
                handleSelectPresetProvider(e.target.value);
              }
            }}
            className={inputCls}
          >
            {providerOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} ({p.id}){p.hasKey ? " ✓" : ""}
              </option>
            ))}
            <option value="__custom__">
              {L("自定义标识（右侧手填）", "Custom ID (type on right)")}
            </option>
          </select>
        </label>

        <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
          <span>{L("提供商标识（可自定义）", "Provider ID (editable)")}</span>
          <input
            value={draft.provider}
            onChange={(e) => {
              const val = e.target.value;
              const isKnown = builtinProviders.some((p) => p.id === val.trim());
              onChange({
                provider: val,
                mode: isKnown ? "builtin" : "custom",
              });
            }}
            placeholder="e.g. stepfun / deepseek / my-relay"
            className={inputCls}
          />
        </label>

        <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
          <span>{L("接口协议", "API Protocol")}</span>
          <select
            value={draft.api || ""}
            onChange={(e) =>
              onChange({
                api: (e.target.value || undefined) as CustomApiProtocol | undefined,
              })
            }
            className={inputCls}
          >
            <option value="">
              {L("自动匹配", "Auto")}
            </option>
            <option value="openai-completions">
              OpenAI (/chat/completions)
            </option>
            <option value="anthropic-messages">
              Anthropic (/messages)
            </option>
          </select>
        </label>
      </div>

      <label className="block space-y-1 text-[11px] text-[var(--hc-text-2)]">
        <span>{L("接口地址（Base URL，支持官方或任意中转/本地地址）", "Base URL (official, proxy, or local endpoint)")}</span>
        <input
          value={draft.baseUrl}
          onChange={(e) => onChange({ baseUrl: e.target.value })}
          placeholder={matchedBuiltin?.baseUrl || "https://api.example.com/v1"}
          className={inputCls}
        />
      </label>

      {/* API Key */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-[var(--hc-text-2)]">
          <span>{L("API 密钥", "API Key")}</span>
          {hasDedicatedKey && !draft.clearApiKey && (
            <button
              type="button"
              onClick={() => onChange({ apiKey: "", clearApiKey: true })}
              className="inline-flex items-center gap-1 text-[10.5px] text-[var(--hc-fail-text)] hover:underline cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              {L("清除独立密钥（改用提供商共享密钥）", "Clear dedicated key (use provider key)")}
            </button>
          )}
        </div>
        <input
          type="password"
          value={draft.apiKey}
          onChange={(e) => onChange({ apiKey: e.target.value, clearApiKey: false })}
          placeholder={
            isOllama
              ? "Ollama 本地模型无需 API Key"
              : providerHasKey
                ? "已就绪（留空直接复用现有密钥，填入则更新）"
                : envVars.length > 0
                  ? `留空使用环境变量（${envVars.join(" / ")}）`
                  : "填入 sk-... API Key"
          }
          className={inputCls}
        />

        {isOllama ? (
          <div className="text-[11px] text-[var(--hc-ok-text)]">
            本地 Ollama 接口无需 API 密钥，保存后即可直接对话。
          </div>
        ) : effectiveReady ? (
          <div className="text-[11px] text-[var(--hc-ok-text)]">
            {draft.apiKey.trim()
              ? "已输入新密钥，点击「保存」后立即写入内存生效（不落明文盘）。"
              : hasDedicatedKey && !draft.clearApiKey
                ? "当前 Subagent 已配置独立内存密钥，留空即可保持不变。"
                : envDetected && providerKeySource === "env"
                  ? `已检测到环境变量（${envVars.join(" / ")}），可直接留空使用。`
                  : `已自动复用「${draft.provider}」提供商密钥，可直接留空使用（也可在此输入专用密钥单独覆盖）。`}
          </div>
        ) : (
          <div className="text-[11px] text-[var(--hc-warn-text)]">
            未检测到环境变量{envVars.length > 0 ? `（${envVars.join(" / ")}）` : ""}，也未配置「{draft.provider}」提供商密钥。请填写 API 密钥即可立即启用。
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5">
          {showSyncProviderToggle && !isOllama && (
            <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--hc-text-2)] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.syncProviderKey}
                onChange={(e) => onChange({ syncProviderKey: e.target.checked })}
                className="h-3.5 w-3.5 accent-[var(--hc-accent)]"
              />
              <span>同时共享给使用「{draft.provider || "此提供商"}」的其他 Subagent</span>
            </label>
          )}
          {isTauriDesktop() && !isOllama && (
            <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--hc-text-2)] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.storeInKeychain}
                onChange={(e) => onChange({ storeInKeychain: e.target.checked })}
                className="h-3.5 w-3.5 accent-[var(--hc-accent)]"
              />
              <span>加密存入系统钥匙串（重启自动恢复）</span>
            </label>
          )}
        </div>
      </div>

      {/* Model selection + Discover + Add model */}
      <div className="space-y-2 border-t border-[var(--hc-border)] pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-medium text-[var(--hc-text)]">{L("模型", "Model")}</span>
          <div className="flex items-center gap-1.5">
            <Button size="xs" variant="secondary" onClick={handleDiscover} disabled={discovering}>
              {discovering ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              {L("获取可用模型", "Fetch Models")}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => setAddingModel((v) => !v)}
            >
              <Plus className="h-3 w-3" />
              {L("添加模型", "Add Model")}
            </Button>
          </div>
        </div>

        <input
          value={draft.modelId}
          onChange={(e) => onChange({ modelId: e.target.value })}
          placeholder="输入或从下方点选模型 ID（例如 step-5 / deepseek-reasoner / gpt-4.1）"
          className={inputCls}
        />

        {addingModel && (
          <div className="flex items-center gap-1.5">
            <input
              value={newModelInput}
              onChange={(e) => setNewModelInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleConfirmAddModel()}
              placeholder="输入新模型 ID 回车添加..."
              className={inputCls}
            />
            <Button size="xs" variant="primary" onClick={handleConfirmAddModel}>
              确定
            </Button>
          </div>
        )}

        <div className="rounded-[9px] border border-dashed border-[var(--hc-border-strong)] bg-[var(--hc-surface)] p-2">
          {availableModels.length === 0 ? (
            <div className="py-1.5 text-center text-[11px] text-[var(--hc-text-3)]">
              点击「获取可用模型」拉取接口列表，或点击「+ 添加模型」直接输入模型 ID
            </div>
          ) : (
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {availableModels.slice(0, 60).map((m) => {
                const selected = draft.modelId === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onChange({ modelId: m })}
                    className={cn(
                      "rounded-[6px] border px-2 py-0.5 font-mono-code text-[10.5px] transition-colors cursor-pointer",
                      selected
                        ? "border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] font-medium text-[var(--hc-accent-text)]"
                        : "border-[var(--hc-border)] bg-[var(--hc-tray)] text-[var(--hc-text-2)] hover:border-[var(--hc-border-strong)] hover:text-[var(--hc-text)]",
                    )}
                  >
                    {m}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {discoverNote && (
          <div className="text-[11px] text-[var(--hc-text-2)]">{discoverNote}</div>
        )}
      </div>

      {showThinkingLevel && (
        <div className="border-t border-[var(--hc-border)] pt-2.5">
          <label className="block space-y-1 text-[11px] text-[var(--hc-text-2)]">
            <span>Pi 思考深度（thinkingLevel）</span>
            <select
              value={draft.thinkingLevel}
              onChange={(e) => onChange({ thinkingLevel: e.target.value as ThinkingLevel })}
              className={inputCls}
            >
              {THINKING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {testResult && (
        <div
          className={cn(
            "flex items-start gap-2 rounded-[8px] border px-2.5 py-2 text-[11.5px]",
            testResult.ok
              ? "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]"
              : "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)]",
          )}
        >
          {testResult.ok ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span className="break-all font-mono-code text-[11px]">{testResult.message}</span>
        </div>
      )}

      {concResult && (
        <div
          className={cn(
            "space-y-2 rounded-[10px] border px-3 py-2.5 text-[11px]",
            concResult.ok
              ? "border-[var(--hc-accent-border)] bg-[var(--hc-surface)]"
              : "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)]",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-[var(--hc-text)]">
              <Gauge className="h-3.5 w-3.5 text-[var(--hc-accent)]" />
              <span>
                {L("API Key 并发实测结果", "API Key Concurrency Probe")} ({concResult.keyFingerprint})
              </span>
            </div>
            <span className="font-mono-code text-[10px] text-[var(--hc-text-3)]">
              {concResult.totalDurationMs}ms
            </span>
          </div>

          {concResult.steps.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {concResult.steps.map((s) => {
                const clean = s.succeeded === s.concurrency && s.rateLimited === 0 && s.failed === 0;
                const rl = s.rateLimited > 0;
                return (
                  <div
                    key={s.concurrency}
                    title={s.sampleError || `${s.succeeded}/${s.concurrency} OK, avg ${s.avgLatencyMs}ms`}
                    className={cn(
                      "rounded-[6px] border px-2 py-1 font-mono-code text-[10px]",
                      clean
                        ? "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]"
                        : rl
                          ? "border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] text-[var(--hc-accent-text)]"
                          : "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)]",
                    )}
                  >
                    <span className="font-semibold">{s.concurrency}×</span>{" "}
                    <span>
                      {s.succeeded}/{s.concurrency}
                    </span>
                    {rl ? (
                      <span className="ml-1 text-[var(--hc-fail-text)]">{s.rateLimited}×429</span>
                    ) : s.failed > 0 ? (
                      <span className="ml-1 text-[var(--hc-fail-text)]">{s.failed}×ERR</span>
                    ) : (
                      <span className="ml-1 opacity-75">{s.avgLatencyMs}ms</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className={cn("text-[11px]", concResult.ok ? "text-[var(--hc-text-2)]" : "text-[var(--hc-fail-text)]")}>
            {concResult.summary}
          </div>

          {concResult.ok && concResult.maxSafeConcurrency > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <Button
                size="xs"
                variant="secondary"
                disabled={applyingConc}
                onClick={() => void handleApplyConcurrencyLimit("provider")}
              >
                {L(
                  `设为 Key 并发上限 (${concResult.maxSafeConcurrency})`,
                  `Apply Key Limit (${concResult.maxSafeConcurrency})`,
                )}
              </Button>
              <Button
                size="xs"
                variant="primary"
                disabled={applyingConc}
                onClick={() => void handleApplyConcurrencyLimit("director")}
              >
                {L(
                  `同步总控派活并发 (${concResult.recommendedDispatchConcurrency})`,
                  `Set Director Pool (${concResult.recommendedDispatchConcurrency})`,
                )}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
