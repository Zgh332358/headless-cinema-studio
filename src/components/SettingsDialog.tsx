import * as Dialog from "@radix-ui/react-dialog";
import {
  Bot,
  Database,
  Gauge,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Sliders,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  apiJson,
  deleteKeychainSecret,
  isTauriDesktop,
  saveKeychainSecret,
} from "../lib/api";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import type {
  BotRosterItem,
  ConcurrencyTestResult,
  CustomApiProtocol,
  ModelCatalogResponse,
  ModelEndpointMode,
  RosterSummary,
  SafeModelConfig,
  SafeProviderProfile,
} from "../types";
import type { BotConfigSavePayload } from "./BotConfigDialog";
import {
  type EndpointDraft,
  FALLBACK_BUILTIN_PROVIDERS,
  formatKeySourceLabel,
  SubagentEndpointEditor,
} from "./SubagentEndpointEditor";
import { Badge, Button } from "./ui/primitives";

type SettingsSection = "agents" | "providers" | "defaults";

export interface ProviderSavePayload {
  id: string;
  label?: string;
  mode: ModelEndpointMode;
  api?: CustomApiProtocol;
  baseUrl: string;
  models: string[];
  defaultModelId?: string;
  maxConcurrency?: number;
  apiKey?: string;
  clearApiKey?: boolean;
}

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: SafeModelConfig | null;
  roster: RosterSummary | null;
  catalog: ModelCatalogResponse | null;
  onSaveDefaults: (payload: {
    high: { provider: string; modelId: string; baseUrl: string; apiKey?: string };
    fast: { provider: string; modelId: string; baseUrl: string; apiKey?: string };
    fallbackVision?: { provider: string; modelId: string; baseUrl: string; apiKey?: string } | null;
    applyToBots?: boolean;
  }) => Promise<boolean>;
  onApplyDefaultsToAll: () => Promise<boolean>;
  onSaveProvider: (payload: ProviderSavePayload) => Promise<boolean>;
  onDeleteProvider: (providerId: string) => Promise<boolean>;
  onSaveBotConfig: (botId: string, payload: BotConfigSavePayload) => Promise<boolean>;
  onResetBotConfig: (botId: string) => Promise<boolean>;
  onUpdateConcurrency: (patch: {
    maxConcurrentDispatches?: number;
    providerLimits?: Record<string, number | null>;
  }) => Promise<boolean>;
}

const DEFAULT_PRESETS = [
  {
    label: "阶跃星辰 StepFun",
    high: { provider: "stepfun", modelId: "step-5", baseUrl: "https://api.stepfun.com/v1" },
    fast: { provider: "stepfun", modelId: "step-2-mini", baseUrl: "https://api.stepfun.com/v1" },
  },
  {
    label: "DeepSeek",
    high: { provider: "deepseek", modelId: "deepseek-reasoner", baseUrl: "https://api.deepseek.com/v1" },
    fast: { provider: "deepseek", modelId: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1" },
  },
  {
    label: "OpenAI",
    high: { provider: "openai", modelId: "gpt-4.1", baseUrl: "https://api.openai.com/v1" },
    fast: { provider: "openai", modelId: "gpt-4.1-mini", baseUrl: "https://api.openai.com/v1" },
  },
  {
    label: "Anthropic",
    high: { provider: "anthropic", modelId: "claude-sonnet-4-20250514", baseUrl: "https://api.anthropic.com" },
    fast: { provider: "anthropic", modelId: "claude-3-5-haiku-latest", baseUrl: "https://api.anthropic.com" },
  },
  {
    label: "Ollama 本地",
    high: { provider: "ollama", modelId: "qwen2.5-coder:32b", baseUrl: "http://127.0.0.1:11434/v1" },
    fast: { provider: "ollama", modelId: "qwen2.5-coder:14b", baseUrl: "http://127.0.0.1:11434/v1" },
  },
];

function makeBotDraft(bot: BotRosterItem): EndpointDraft {
  const cfg = bot.botConfig;
  return {
    mode: cfg.mode || "builtin",
    provider: cfg.provider,
    modelId: cfg.modelId,
    baseUrl: cfg.baseUrl,
    api: cfg.api,
    apiKey: "",
    syncProviderKey: !cfg.hasKey,
    clearApiKey: false,
    storeInKeychain: true,
    thinkingLevel: cfg.thinkingLevel,
  };
}

export function SettingsDialog({
  open,
  onOpenChange,
  config,
  roster,
  catalog,
  onSaveDefaults,
  onApplyDefaultsToAll,
  onSaveProvider,
  onDeleteProvider,
  onSaveBotConfig,
  onResetBotConfig,
  onUpdateConcurrency,
}: SettingsDialogProps) {
  const { L, botDisplayName } = useI18n();
  const [section, setSection] = useState<SettingsSection>("agents");

  // --- Section 1: Subagent independent endpoints ---
  const [editingBotId, setEditingBotId] = useState<string | null>(null);
  const [botDraft, setBotDraft] = useState<EndpointDraft | null>(null);
  const [savingBot, setSavingBot] = useState(false);

  // --- Section 2: Model Providers (reference screenshot style) ---
  const [provId, setProvId] = useState("stepfun");
  const [provLabel, setProvLabel] = useState("阶跃星辰 StepFun");
  const [provApi, setProvApi] = useState<CustomApiProtocol | "">("");
  const [provBaseUrl, setProvBaseUrl] = useState("https://api.stepfun.com/v1");
  const [provApiKey, setProvApiKey] = useState("");
  const [provClearKey, setProvClearKey] = useState(false);
  const [provModels, setProvModels] = useState<string[]>(["step-5", "step-2-mini"]);
  const [provMaxConcurrency, setProvMaxConcurrency] = useState<string>("");
  const [provProbeMax, setProvProbeMax] = useState<number>(6);
  const [provProbeModel, setProvProbeModel] = useState<string>("");
  const [provProbingConc, setProvProbingConc] = useState(false);
  const [provConcResult, setProvConcResult] = useState<ConcurrencyTestResult | null>(null);
  const [provStoreKeychain, setProvStoreKeychain] = useState(true);
  const [provDiscovering, setProvDiscovering] = useState(false);
  const [provDiscovered, setProvDiscovered] = useState<string[]>([]);
  const [provDiscoverNote, setProvDiscoverNote] = useState<string | null>(null);
  const [addingProvModel, setAddingProvModel] = useState(false);
  const [newProvModelText, setNewProvModelText] = useState("");
  const [savingProvider, setSavingProvider] = useState(false);

  // --- Section 3: Initial Default Tiers ---
  const [highProvider, setHighProvider] = useState("stepfun");
  const [highModel, setHighModel] = useState("step-5");
  const [highUrl, setHighUrl] = useState("https://api.stepfun.com/v1");
  const [highKey, setHighKey] = useState("");
  const [fastProvider, setFastProvider] = useState("stepfun");
  const [fastModel, setFastModel] = useState("step-2-mini");
  const [fastUrl, setFastUrl] = useState("https://api.stepfun.com/v1");
  const [fastKey, setFastKey] = useState("");
  const [fbProvider, setFbProvider] = useState("");
  const [fbModel, setFbModel] = useState("");
  const [fbUrl, setFbUrl] = useState("");
  const [fbKey, setFbKey] = useState("");
  const [storeDefaultKeychain, setStoreDefaultKeychain] = useState(true);
  const [savingDefaults, setSavingDefaults] = useState(false);

  // Only hydrate once per open cycle — NEVER reset form fields on 10s poll / SSE updates!
  const hydratedOpenRef = useRef(false);

  const bots = roster?.bots || [];
  const builtinProviders =
    catalog?.builtinProviders && catalog.builtinProviders.length > 0
      ? catalog.builtinProviders
      : FALLBACK_BUILTIN_PROVIDERS;
  const savedProfiles = catalog?.profiles || config?.providers || [];

  const loadProviderIntoEditor = (prof: SafeProviderProfile) => {
    setProvId(prof.id);
    setProvLabel(prof.label);
    setProvApi(prof.api || "");
    setProvBaseUrl(prof.baseUrl || "");
    setProvModels([...(prof.models || [])]);
    setProvMaxConcurrency(prof.maxConcurrency ? String(prof.maxConcurrency) : "");
    setProvProbeModel(prof.defaultModelId || prof.models?.[0] || prof.builtinModels?.[0] || "");
    setProvConcResult(null);
    setProvApiKey("");
    setProvClearKey(false);
    setProvDiscovered([]);
    setProvDiscoverNote(null);
  };

  useEffect(() => {
    if (!open) {
      hydratedOpenRef.current = false;
      return;
    }
    if (hydratedOpenRef.current) return;
    if (!config && bots.length === 0) return;

    hydratedOpenRef.current = true;
    if (config) {
      setHighProvider(config.high.provider);
      setHighModel(config.high.modelId);
      setHighUrl(config.high.baseUrl);
      setFastProvider(config.fast.provider);
      setFastModel(config.fast.modelId);
      setFastUrl(config.fast.baseUrl);
      setFbProvider(config.fallbackVision?.provider || "");
      setFbModel(config.fallbackVision?.modelId || "");
      setFbUrl(config.fallbackVision?.baseUrl || "");
    }
    if (savedProfiles.length > 0) {
      loadProviderIntoEditor(savedProfiles[0]);
    }
    if (bots.length > 0 && !editingBotId) {
      setEditingBotId(bots[0].role.id);
      setBotDraft(makeBotDraft(bots[0]));
    }
  }, [open, config, bots, savedProfiles, editingBotId]);

  const editingBot = useMemo(
    () => bots.find((b) => b.role.id === editingBotId) || null,
    [bots, editingBotId],
  );

  const currentProvProfile = useMemo(
    () => savedProfiles.find((p) => p.id === provId),
    [savedProfiles, provId],
  );
  const currentProvBuiltin = useMemo(
    () => builtinProviders.find((p) => p.id === provId),
    [builtinProviders, provId],
  );

  const provEnvVars = currentProvProfile?.envVars || currentProvBuiltin?.envVars || [];
  const provHasKey = Boolean(currentProvProfile?.hasKey || currentProvBuiltin?.hasKey);
  const provKeySource = currentProvProfile?.keySource || currentProvBuiltin?.keySource || "missing";
  const provEnvDetected = Boolean(currentProvProfile?.envDetected || currentProvBuiltin?.envDetected);
  const isProvOllama = provId.trim() === "ollama";

  const inputCls =
    "w-full rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2.5 py-1.5 font-mono-code text-xs text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:border-[var(--hc-accent)] focus:outline-none";

  const handleSelectBotToEdit = (bot: BotRosterItem) => {
    setEditingBotId(bot.role.id);
    setBotDraft(makeBotDraft(bot));
  };

  const handleSaveEditingBot = async () => {
    if (!editingBot || !botDraft) return;
    setSavingBot(true);
    try {
      const cleanProvider = botDraft.provider.trim();
      const cleanKey = botDraft.apiKey.trim();
      const ok = await onSaveBotConfig(editingBot.role.id, {
        hasCustomModel: true,
        mode: botDraft.mode,
        api: botDraft.api,
        provider: cleanProvider,
        modelId: botDraft.modelId.trim(),
        baseUrl: botDraft.baseUrl.trim(),
        ...(cleanKey ? { apiKey: cleanKey, syncProviderKey: botDraft.syncProviderKey } : {}),
        ...(botDraft.clearApiKey ? { clearApiKey: true } : {}),
        thinkingLevel: botDraft.thinkingLevel,
        budgetUsd: editingBot.botConfig.budgetUsd,
        areas: editingBot.botConfig.areas,
        allowedWritePrefixes: editingBot.botConfig.allowedWritePrefixes,
        requiredGate: editingBot.botConfig.requiredGate,
        extraSystemPrompt: editingBot.botConfig.extraSystemPrompt,
      });
      if (!ok) return;

      if (isTauriDesktop()) {
        if (botDraft.clearApiKey) {
          await deleteKeychainSecret(`bot:${editingBot.role.id}`);
        } else if (cleanKey && botDraft.storeInKeychain) {
          if (botDraft.syncProviderKey && cleanProvider) {
            await saveKeychainSecret(`provider:${cleanProvider}`, cleanKey);
          } else {
            await saveKeychainSecret(`bot:${editingBot.role.id}`, cleanKey);
          }
        }
      }
      setBotDraft((prev) => (prev ? { ...prev, apiKey: "", clearApiKey: false } : prev));
    } finally {
      setSavingBot(false);
    }
  };

  const handleResetEditingBot = async () => {
    if (!editingBot) return;
    setSavingBot(true);
    try {
      const ok = await onResetBotConfig(editingBot.role.id);
      if (ok && config) {
        const tierDef = editingBot.role.modelTier === "high" ? config.high : config.fast;
        setBotDraft((prev) =>
          prev
            ? {
                ...prev,
                mode: tierDef.mode || "builtin",
                provider: tierDef.provider,
                modelId: tierDef.modelId,
                baseUrl: tierDef.baseUrl,
                api: tierDef.api,
                apiKey: "",
                clearApiKey: false,
              }
            : prev,
        );
      }
    } finally {
      setSavingBot(false);
    }
  };

  const handleSelectBuiltinInProviderTab = (nextId: string) => {
    const existing = savedProfiles.find((p) => p.id === nextId);
    if (existing) {
      loadProviderIntoEditor(existing);
      return;
    }
    const built = builtinProviders.find((p) => p.id === nextId);
    setProvId(nextId);
    setProvLabel(built?.label || nextId);
    setProvApi(built?.api || "");
    setProvBaseUrl(built?.baseUrl || "");
    setProvModels([]);
    setProvMaxConcurrency("");
    setProvProbeModel(built?.models?.[0] || "");
    setProvConcResult(null);
    setProvApiKey("");
    setProvClearKey(false);
    setProvDiscovered([]);
    setProvDiscoverNote(null);
  };

  const handleDiscoverProviderModels = async () => {
    if (!provId.trim()) return;
    setProvDiscovering(true);
    setProvDiscoverNote(null);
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
          provider: provId.trim(),
          baseUrl: provBaseUrl.trim(),
          api: provApi,
          ...(provApiKey.trim() ? { apiKey: provApiKey.trim() } : {}),
        }),
      });
      if (res.models && res.models.length > 0) {
        setProvDiscovered(res.models);
        setProvDiscoverNote(
          res.warning ||
            `已获取 ${res.models.length} 个模型（来源：${res.source === "live" ? "实时接口 /models" : "内置目录"}），点击下方标签即可加入已选列表。`,
        );
      } else {
        setProvDiscoverNote(res.error || "未获取到可用模型，可点击「+ 添加模型」手动录入");
      }
    } catch (err) {
      setProvDiscoverNote(`获取模型失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setProvDiscovering(false);
    }
  };

  const handleAddProvModel = () => {
    const clean = newProvModelText.trim();
    if (!clean) return;
    setProvModels((prev) => Array.from(new Set([...prev, clean])));
    setNewProvModelText("");
    setAddingProvModel(false);
  };

  const handleSubmitProvider = async () => {
    const cleanId = provId.trim();
    if (!cleanId) return;
    setSavingProvider(true);
    try {
      const cleanKey = provApiKey.trim();
      const isKnown = builtinProviders.some((p) => p.id === cleanId);
      const parsedMaxConc = Number.parseInt(provMaxConcurrency.trim(), 10);
      const ok = await onSaveProvider({
        id: cleanId,
        label: provLabel.trim() || cleanId,
        mode: isKnown ? "builtin" : "custom",
        api: provApi || currentProvBuiltin?.api,
        baseUrl: provBaseUrl.trim(),
        models: provModels,
        defaultModelId: provModels[0],
        maxConcurrency: Number.isFinite(parsedMaxConc) && parsedMaxConc > 0 ? parsedMaxConc : 0,
        ...(cleanKey ? { apiKey: cleanKey } : {}),
        ...(provClearKey ? { clearApiKey: true } : {}),
      });
      if (!ok) return;

      if (isTauriDesktop()) {
        if (provClearKey) {
          await deleteKeychainSecret(`provider:${cleanId}`);
        } else if (cleanKey && provStoreKeychain) {
          await saveKeychainSecret(`provider:${cleanId}`, cleanKey);
        }
      }
      setProvApiKey("");
      setProvClearKey(false);
    } finally {
      setSavingProvider(false);
    }
  };

  const handleProbeProviderConcurrency = async () => {
    const cleanId = provId.trim();
    const targetModel =
      provProbeModel.trim() ||
      provModels[0] ||
      currentProvProfile?.defaultModelId ||
      currentProvBuiltin?.models?.[0] ||
      "";
    if (!cleanId || !targetModel) {
      toast.warning(L("请先选择或填写至少一个用于压测的模型 ID", "Please specify a model ID to probe"));
      return;
    }
    setProvProbingConc(true);
    setProvConcResult(null);
    try {
      const isKnown = builtinProviders.some((p) => p.id === cleanId);
      const res = await apiJson<ConcurrencyTestResult>("/api/models/test-concurrency", {
        method: "POST",
        body: JSON.stringify({
          provider: cleanId,
          modelId: targetModel,
          baseUrl: provBaseUrl.trim(),
          mode: isKnown ? "builtin" : "custom",
          api: provApi || currentProvBuiltin?.api,
          ...(provApiKey.trim() ? { apiKey: provApiKey.trim() } : {}),
          maxProbe: provProbeMax,
          stopOnRateLimit: true,
        }),
      });
      setProvConcResult(res);
    } catch (err) {
      setProvConcResult({
        ok: false,
        provider: cleanId,
        modelId: targetModel,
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
      setProvProbingConc(false);
    }
  };

  const handleSubmitDefaults = async () => {
    setSavingDefaults(true);
    try {
      const hp = highProvider.trim();
      const fp = fastProvider.trim();
      const fbp = fbProvider.trim();
      const fbm = fbModel.trim();
      const ok = await onSaveDefaults({
        high: {
          provider: hp,
          modelId: highModel.trim(),
          baseUrl: highUrl.trim(),
          ...(highKey.trim() ? { apiKey: highKey.trim() } : {}),
        },
        fast: {
          provider: fp,
          modelId: fastModel.trim(),
          baseUrl: fastUrl.trim(),
          ...(fastKey.trim() ? { apiKey: fastKey.trim() } : {}),
        },
        fallbackVision:
          fbp && fbm
            ? {
                provider: fbp,
                modelId: fbm,
                baseUrl: fbUrl.trim(),
                ...(fbKey.trim() ? { apiKey: fbKey.trim() } : {}),
              }
            : null,
        applyToBots: false,
      });
      if (!ok) return;

      if (isTauriDesktop() && storeDefaultKeychain) {
        if (highKey.trim()) await saveKeychainSecret(`provider:${hp}`, highKey.trim());
        if (fastKey.trim()) await saveKeychainSecret(`provider:${fp}`, fastKey.trim());
        if (fbp && fbKey.trim()) await saveKeychainSecret(`provider:${fbp}`, fbKey.trim());
      }
      setHighKey("");
      setFastKey("");
      setFbKey("");
    } finally {
      setSavingDefaults(false);
    }
  };

  const navItemCls = (active: boolean) =>
    cn(
      "flex w-full items-center gap-2 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] transition-colors cursor-pointer",
      active
        ? "bg-[var(--hc-active)] font-medium text-[var(--hc-text)]"
        : "text-[var(--hc-text-2)] hover:bg-[var(--hc-hover)] hover:text-[var(--hc-text)]",
    );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[86vh] max-h-[780px] w-[94vw] max-w-[960px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[16px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] shadow-[var(--hc-popover-shadow)] focus:outline-none">
          {/* Left Navigation Sidebar */}
          <aside className="flex w-[206px] shrink-0 flex-col border-r border-[var(--hc-border)] bg-[var(--hc-sidebar)] p-3.5">
            <div className="mb-3.5 px-2 pt-1">
              <Dialog.Title className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--hc-text)]">
                {L("设置", "Settings")}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-[11px] text-[var(--hc-text-3)]">
                {L("模型接入与 Subagent 路由", "Models & Subagent Routing")}
              </Dialog.Description>
            </div>

            <nav className="space-y-1">
              <button
                type="button"
                onClick={() => setSection("agents")}
                className={navItemCls(section === "agents")}
              >
                <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--hc-accent)]" />
                <span>{L("Subagent 接入", "Subagent Models")}</span>
              </button>
              <button
                type="button"
                onClick={() => setSection("providers")}
                className={navItemCls(section === "providers")}
              >
                <Database className="h-3.5 w-3.5 shrink-0 text-[var(--hc-text-3)]" />
                <span>{L("模型提供商", "Providers")}</span>
              </button>
              <button
                type="button"
                onClick={() => setSection("defaults")}
                className={navItemCls(section === "defaults")}
              >
                <Sliders className="h-3.5 w-3.5 shrink-0 text-[var(--hc-text-3)]" />
                <span>{L("初始默认值", "Initial Defaults")}</span>
              </button>
            </nav>

            <div className="mt-auto rounded-[10px] border border-[var(--hc-border)] bg-[var(--hc-surface)] p-2.5 text-[10.5px] leading-relaxed text-[var(--hc-text-3)]">
              {L(
                "所有非密钥配置（提供商、接口地址、模型）会自动保存；API 密钥仅存内存/系统钥匙串，绝不写明文文件。",
                "All non-secret settings (provider, base URL, model) persist automatically. API keys stay strictly in RAM / OS Keychain and never touch disk in plaintext.",
              )}
            </div>
          </aside>

          {/* Right Main Panel */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--hc-bg)]">
            {/* Top header bar */}
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--hc-border)] px-5 py-3.5">
              <div>
                <h2 className="text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--hc-text)]">
                  {section === "agents"
                    ? L("Subagent 独立模型接入", "Per-Subagent Model Endpoints")
                    : section === "providers"
                      ? L("模型提供商与密钥池", "Model Providers & Key Pool")
                      : L("全局初始默认值", "Global Initial Defaults")}
                </h2>
                <p className="mt-0.5 text-[11.5px] text-[var(--hc-text-2)]">
                  {section === "agents"
                    ? L(
                        "每个 Subagent 均持有独立持久化的模型接口配置，随时可点「编辑」单独修改并测试连通。",
                        "Each Subagent keeps its own persisted model endpoint. Click Edit on any agent to customize or test connectivity.",
                      )
                    : section === "providers"
                      ? L(
                          "填入各提供商的 API 密钥即可使用其模型；配置后，所有指向该提供商的 Subagent 会立即就绪。",
                          "Configure API keys per provider; all Subagents targeting that provider unlock immediately.",
                        )
                      : L(
                          "仅作为新建 Subagent 或点击「恢复初始默认」时的初始模板，不会覆盖已单独配置的 Subagent。",
                          "Used only as initial defaults for newly added or reset Subagents — never silently overwrites configured agents.",
                        )}
                </p>
              </div>
              <Dialog.Close asChild>
                <Button variant="ghost" size="icon" aria-label="关闭" className="h-7 w-7">
                  <X className="h-4 w-4" />
                </Button>
              </Dialog.Close>
            </div>

            {/* Scrollable Body */}
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {/* ================= SECTION 1: SUBAGENT INDEPENDENT ENDPOINTS ================= */}
              {section === "agents" && (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    {bots.map((bot) => {
                      const active = editingBotId === bot.role.id;
                      const cfg = bot.botConfig;
                      return (
                        <div
                          key={bot.role.id}
                          className={cn(
                            "flex items-center justify-between gap-3 rounded-[11px] border px-3.5 py-2.5 transition-all",
                            active
                              ? "border-[var(--hc-accent-border)] bg-[var(--hc-active-wave-bg)]"
                              : "border-[var(--hc-border)] bg-[var(--hc-surface)] hover:border-[var(--hc-border-strong)]",
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[12.5px] font-semibold text-[var(--hc-text)]">
                                {botDisplayName(bot.role.id, bot.role.name)}
                              </span>
                              <span className="font-mono-code text-[10.5px] text-[var(--hc-text-3)]">
                                {bot.role.id}
                              </span>
                              <Badge variant={cfg.hasKey ? "ok" : "warn"}>
                                <KeyRound className="h-2.5 w-2.5" />
                                {formatKeySourceLabel(cfg.keySource)}
                              </Badge>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2 font-mono-code text-[11px] text-[var(--hc-text-2)]">
                              <span className="font-medium text-[var(--hc-accent-text)]">
                                {cfg.provider}/{cfg.modelId}
                              </span>
                              {cfg.baseUrl && (
                                <span className="truncate text-[var(--hc-text-3)]">{cfg.baseUrl}</span>
                              )}
                            </div>
                          </div>

                          <Button
                            size="xs"
                            variant={active ? "primary" : "secondary"}
                            onClick={() => handleSelectBotToEdit(bot)}
                          >
                            {active ? L("正在编辑", "Editing") : L("编辑", "Edit")}
                          </Button>
                        </div>
                      );
                    })}
                  </div>

                  {editingBot && botDraft && (
                    <div className="space-y-3 pt-1">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-semibold text-[var(--hc-text)]">
                          {L("编辑独立接入", "Edit Endpoint")}：
                          {botDisplayName(editingBot.role.id, editingBot.role.name)} ({editingBot.role.id})
                        </div>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={handleResetEditingBot}
                          disabled={savingBot}
                        >
                          <RotateCcw className="h-3 w-3" />
                          {L("恢复初始默认", "Reset to Default")}
                        </Button>
                      </div>

                      <SubagentEndpointEditor
                        botId={editingBot.role.id}
                        catalog={catalog}
                        draft={botDraft}
                        onChange={(patch) =>
                          setBotDraft((prev) => (prev ? { ...prev, ...patch } : prev))
                        }
                        hasDedicatedKey={editingBot.botConfig.hasDedicatedKey}
                        showThinkingLevel
                        showSyncProviderToggle
                      />

                      <div className="flex justify-end gap-2 pt-1">
                        <Button
                          variant="ghost"
                          onClick={() => handleSelectBotToEdit(editingBot)}
                          disabled={savingBot}
                        >
                          {L("还原未保存修改", "Revert")}
                        </Button>
                        <Button
                          variant="primary"
                          size="md"
                          onClick={handleSaveEditingBot}
                          disabled={savingBot || !botDraft.provider.trim() || !botDraft.modelId.trim()}
                        >
                          {savingBot
                            ? L("保存中...", "Saving...")
                            : L(
                                `保存 ${editingBot.role.name} 接入`,
                                `Save ${botDisplayName(editingBot.role.id, editingBot.role.name)}`,
                              )}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ================= SECTION 2: PROVIDERS ================= */}
              {section === "providers" && (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    {savedProfiles.map((prof) => {
                      const active = provId === prof.id;
                      return (
                        <div
                          key={prof.id}
                          className={cn(
                            "flex items-center justify-between gap-3 rounded-[11px] border px-3.5 py-2.5 transition-all",
                            active
                              ? "border-[var(--hc-accent-border)] bg-[var(--hc-active-wave-bg)]"
                              : "border-[var(--hc-border)] bg-[var(--hc-surface)] hover:border-[var(--hc-border-strong)]",
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[12.5px] font-semibold text-[var(--hc-text)]">
                                {prof.label}
                              </span>
                              <span className="font-mono-code text-[10.5px] text-[var(--hc-text-3)]">
                                {prof.id}
                              </span>
                              <Badge variant={prof.hasKey ? "ok" : "warn"}>
                                <KeyRound className="h-2.5 w-2.5" />
                                {formatKeySourceLabel(prof.keySource)}
                              </Badge>
                              {prof.maxConcurrency && prof.maxConcurrency > 0 && (
                                <Badge variant="accent" className="font-mono-code">
                                  <Gauge className="h-2.5 w-2.5" />
                                  {L(`并发 ${prof.maxConcurrency}`, `Max ${prof.maxConcurrency}`)}
                                </Badge>
                              )}
                              {prof.mode === "custom" && (
                                <Badge variant="accent">自定义 API</Badge>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2 font-mono-code text-[10.5px] text-[var(--hc-text-3)]">
                              <span className="truncate">{prof.baseUrl || "内置默认接口"}</span>
                              {prof.models.length > 0 && (
                                <span className="text-[var(--hc-text-2)]">
                                  · {prof.models.slice(0, 3).join(", ")}
                                  {prof.models.length > 3 ? ` +${prof.models.length - 3}` : ""}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {prof.mode === "custom" && (
                              <Button
                                size="icon"
                                variant="ghost"
                                title="删除自定义提供商"
                                onClick={() => void onDeleteProvider(prof.id)}
                                className="h-6 w-6 text-[var(--hc-text-3)] hover:text-[var(--hc-fail-text)]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            <Button
                              size="xs"
                              variant={active ? "primary" : "secondary"}
                              onClick={() => loadProviderIntoEditor(prof)}
                            >
                              编辑
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="space-y-3.5 rounded-[12px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
                        <span>快速选择内置提供商</span>
                        <select
                          value={
                            builtinProviders.some((p) => p.id === provId)
                              ? provId
                              : "__custom__"
                          }
                          onChange={(e) => {
                            if (e.target.value !== "__custom__") {
                              handleSelectBuiltinInProviderTab(e.target.value);
                            }
                          }}
                          className={inputCls}
                        >
                          {builtinProviders.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label} ({p.id}){p.hasKey ? " ✓" : ""}
                            </option>
                          ))}
                          <option value="__custom__">
                            自定义提供商（下方手填 ID）
                          </option>
                        </select>
                      </label>

                      <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
                        <span>接口协议</span>
                        <select
                          value={provApi}
                          onChange={(e) => setProvApi(e.target.value as CustomApiProtocol | "")}
                          className={inputCls}
                        >
                          <option value="">自动匹配</option>
                          <option value="openai-completions">OpenAI 兼容 (/chat/completions)</option>
                          <option value="anthropic-messages">Anthropic 兼容 (/messages)</option>
                        </select>
                      </label>

                      <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
                        <span>提供商标识 ID（可自定义）</span>
                        <input
                          value={provId}
                          onChange={(e) => setProvId(e.target.value)}
                          placeholder="例如 stepfun / my-relay"
                          className={inputCls}
                        />
                      </label>

                      <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
                        <span>显示名称</span>
                        <input
                          value={provLabel}
                          onChange={(e) => setProvLabel(e.target.value)}
                          placeholder="例如 阶跃星辰 / 公司中转 API"
                          className={inputCls}
                        />
                      </label>
                    </div>

                    <label className="block space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
                      <span>接口地址（Base URL）</span>
                      <input
                        value={provBaseUrl}
                        onChange={(e) => setProvBaseUrl(e.target.value)}
                        placeholder={currentProvBuiltin?.baseUrl || "https://api.example.com/v1"}
                        className={inputCls}
                      />
                    </label>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px] text-[var(--hc-text-2)]">
                        <span>API 密钥</span>
                        {provHasKey && provKeySource === "provider_pool" && !provClearKey && (
                          <button
                            type="button"
                            onClick={() => {
                              setProvApiKey("");
                              setProvClearKey(true);
                            }}
                            className="text-[10.5px] text-[var(--hc-fail-text)] hover:underline cursor-pointer"
                          >
                            清除已存密钥
                          </button>
                        )}
                      </div>
                      <input
                        type="password"
                        value={provApiKey}
                        onChange={(e) => {
                          setProvApiKey(e.target.value);
                          setProvClearKey(false);
                        }}
                        placeholder={
                          isProvOllama
                            ? "Ollama 本地模型无需 API 密钥"
                            : provEnvVars.length > 0
                              ? `留空使用环境认证（${provEnvVars.join(" / ")}）`
                              : "输入 API 密钥..."
                        }
                        className={inputCls}
                      />

                      {isProvOllama ? (
                        <div className="text-[11px] text-[var(--hc-ok-text)]">
                          Ollama 本地模型免密钥，直接保存即可使用。
                        </div>
                      ) : provApiKey.trim() ? (
                        <div className="text-[11px] text-[var(--hc-ok-text)]">
                          点击「保存」后该密钥将立即生效，并同步解锁所有使用「{provId}」的 Subagent。
                        </div>
                      ) : provHasKey && !provClearKey ? (
                        <div className="text-[11px] text-[var(--hc-ok-text)]">
                          {provEnvDetected && provKeySource === "env"
                            ? `已检测到环境变量（${provEnvVars.join(" / ")}），可直接留空使用。`
                            : "密钥已就绪（保存在内存/系统钥匙串中），留空将保持现有密钥不变。"}
                        </div>
                      ) : (
                        <div className="text-[11px] text-[var(--hc-warn-text)]">
                          未检测到环境变量。请填写 API 密钥
                          {provEnvVars.length > 0 ? `，或设置环境变量 ${provEnvVars.join(" / ")}` : ""}。
                        </div>
                      )}

                      {isTauriDesktop() && !isProvOllama && (
                        <label className="inline-flex items-center gap-1.5 pt-0.5 text-[11px] text-[var(--hc-text-2)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={provStoreKeychain}
                            onChange={(e) => setProvStoreKeychain(e.target.checked)}
                            className="h-3.5 w-3.5 accent-[var(--hc-accent)]"
                          />
                          <span>同步加密存入操作系统钥匙串（重启自动恢复）</span>
                        </label>
                      )}
                    </div>

                    <div className="space-y-2 border-t border-[var(--hc-border)] pt-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[12px] font-medium text-[var(--hc-text)]">模型</span>
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={handleDiscoverProviderModels}
                          disabled={provDiscovering}
                        >
                          {provDiscovering ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          获取可用模型
                        </Button>
                      </div>

                      <div className="rounded-[9px] border border-dashed border-[var(--hc-border-strong)] bg-[var(--hc-surface)] p-2.5">
                        {provModels.length === 0 ? (
                          <div className="py-1 text-center text-[11px] text-[var(--hc-text-3)]">
                            正在使用内置目录的全部模型；挑选或添加模型后，将在 Subagent 下拉列表中优先展示
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {provModels.map((m) => (
                              <span
                                key={m}
                                className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] px-2 py-0.5 font-mono-code text-[10.5px] text-[var(--hc-accent-text)]"
                              >
                                <span>{m}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setProvModels((prev) => prev.filter((x) => x !== m))
                                  }
                                  className="text-[var(--hc-text-3)] hover:text-[var(--hc-text)] cursor-pointer"
                                  aria-label={`移除 ${m}`}
                                >
                                  <X className="h-2.5 w-2.5" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {provDiscovered.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10.5px] text-[var(--hc-text-3)]">
                            点击添加已获取的可用模型：
                          </div>
                          <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                            {provDiscovered.slice(0, 50).map((m) => {
                              const already = provModels.includes(m);
                              return (
                                <button
                                  key={m}
                                  type="button"
                                  onClick={() =>
                                    setProvModels((prev) =>
                                      already ? prev.filter((x) => x !== m) : [...prev, m],
                                    )
                                  }
                                  className={cn(
                                    "rounded-[6px] border px-2 py-0.5 font-mono-code text-[10px] transition-colors cursor-pointer",
                                    already
                                      ? "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]"
                                      : "border-[var(--hc-border)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] hover:border-[var(--hc-border-strong)] hover:text-[var(--hc-text)]",
                                  )}
                                >
                                  {already ? "✓ " : "+ "}
                                  {m}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {provDiscoverNote && (
                        <div className="text-[11px] text-[var(--hc-text-2)]">{provDiscoverNote}</div>
                      )}

                      {addingProvModel ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            value={newProvModelText}
                            onChange={(e) => setNewProvModelText(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && handleAddProvModel()}
                            placeholder="输入模型 ID 回车添加..."
                            className={inputCls}
                          />
                          <Button size="xs" variant="primary" onClick={handleAddProvModel}>
                            添加
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setAddingProvModel(false)}
                          >
                            取消
                          </Button>
                        </div>
                      ) : (
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => setAddingProvModel(true)}
                        >
                          <Plus className="h-3 w-3" />
                          添加模型
                        </Button>
                      )}
                    </div>

                    <div className="space-y-2.5 border-t border-[var(--hc-border)] pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-[12px] font-medium text-[var(--hc-text)]">
                            {L("API Key 并发上限与单独并发压测", "API Key Concurrency Limit & Dedicated Probe")}
                          </div>
                          <div className="text-[10.5px] text-[var(--hc-text-3)]">
                            {L(
                              "阶梯发出极轻量请求（1→N 并发），精准测出该 Key 触发 429 前的安全并发上限，并由运行时信号量自动限流排队。",
                              "Ladder-probes ultra-light requests (1→N) to measure this key's exact pre-429 ceiling, enforced automatically by the runtime semaphore.",
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                          <span>{L("该 Key 并发上限（0 = 不限）", "Key Max Concurrency (0 = off)")}</span>
                          <input
                            type="number"
                            min="0"
                            max="32"
                            value={provMaxConcurrency}
                            onChange={(e) => setProvMaxConcurrency(e.target.value)}
                            placeholder="例如 5（留空不限）"
                            className={inputCls}
                          />
                        </label>

                        <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                          <span>{L("压测模型 ID", "Probe Model ID")}</span>
                          <input
                            value={provProbeModel}
                            onChange={(e) => setProvProbeModel(e.target.value)}
                            placeholder={provModels[0] || currentProvBuiltin?.models?.[0] || "step-5"}
                            className={inputCls}
                          />
                        </label>

                        <div className="flex items-end gap-1.5">
                          <select
                            value={provProbeMax}
                            onChange={(e) => setProvProbeMax(Number(e.target.value))}
                            className="h-[30px] rounded-[7px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2 font-mono-code text-xs text-[var(--hc-text)] focus:border-[var(--hc-accent)] focus:outline-none"
                          >
                            {[4, 6, 8, 10, 12].map((n) => (
                              <option key={n} value={n}>
                                1→{n}
                              </option>
                            ))}
                          </select>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-[30px] flex-1"
                            disabled={provProbingConc || !provId.trim()}
                            onClick={handleProbeProviderConcurrency}
                          >
                            {provProbingConc ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Gauge className="h-3.5 w-3.5 text-[var(--hc-accent)]" />
                            )}
                            {provProbingConc ? L("阶梯压测中...", "Probing...") : L("测此 Key 并发", "Probe Key")}
                          </Button>
                        </div>
                      </div>

                      {provConcResult && (
                        <div
                          className={cn(
                            "space-y-2 rounded-[10px] border px-3 py-2.5 text-[11px]",
                            provConcResult.ok
                              ? "border-[var(--hc-accent-border)] bg-[var(--hc-surface)]"
                              : "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)]",
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono-code text-[11px] font-medium text-[var(--hc-text)]">
                              {provConcResult.provider}/{provConcResult.modelId} · Key {provConcResult.keyFingerprint}
                            </span>
                            <span className="font-mono-code text-[10px] text-[var(--hc-text-3)]">
                              {provConcResult.totalDurationMs}ms
                            </span>
                          </div>
                          {provConcResult.steps.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {provConcResult.steps.map((s) => {
                                const clean =
                                  s.succeeded === s.concurrency &&
                                  s.rateLimited === 0 &&
                                  s.failed === 0;
                                const rl = s.rateLimited > 0;
                                return (
                                  <div
                                    key={s.concurrency}
                                    title={s.sampleError || `${s.succeeded}/${s.concurrency} OK (${s.avgLatencyMs}ms)`}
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
                                    {s.succeeded}/{s.concurrency}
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
                          <div className={provConcResult.ok ? "text-[var(--hc-text-2)]" : "text-[var(--hc-fail-text)]"}>
                            {provConcResult.summary}
                          </div>
                          {provConcResult.ok && provConcResult.maxSafeConcurrency > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <Button
                                size="xs"
                                variant="secondary"
                                onClick={() => {
                                  setProvMaxConcurrency(String(provConcResult.maxSafeConcurrency));
                                  void onUpdateConcurrency({
                                    providerLimits: {
                                      [provConcResult.provider]: provConcResult.maxSafeConcurrency,
                                    },
                                  });
                                }}
                              >
                                {L(
                                  `一键应用 Key 并发上限 (${provConcResult.maxSafeConcurrency})`,
                                  `Apply Key Limit (${provConcResult.maxSafeConcurrency})`,
                                )}
                              </Button>
                              <Button
                                size="xs"
                                variant="primary"
                                onClick={() =>
                                  void onUpdateConcurrency({
                                    maxConcurrentDispatches:
                                      provConcResult.recommendedDispatchConcurrency,
                                  })
                                }
                              >
                                {L(
                                  `同步设为总控派活并发 (${provConcResult.recommendedDispatchConcurrency})`,
                                  `Set Director Pool (${provConcResult.recommendedDispatchConcurrency})`,
                                )}
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex justify-end gap-2 border-t border-[var(--hc-border)] pt-3">
                      <Button variant="ghost" onClick={() => onOpenChange(false)}>
                        取消
                      </Button>
                      <Button
                        variant="primary"
                        size="md"
                        onClick={handleSubmitProvider}
                        disabled={savingProvider || !provId.trim()}
                      >
                        {savingProvider ? "保存中..." : "保存"}
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* ================= SECTION 3: INITIAL DEFAULTS ONLY ================= */}
              {section === "defaults" && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-4 py-3">
                    <div>
                      <div className="text-xs font-semibold text-[var(--hc-text)]">
                        {L("总控导演并行派活并发上限", "Director Parallel Dispatch Concurrency")}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--hc-text-2)]">
                        {L(
                          "代码级信号量自动排队调度：超出上限的并行子 Agent 会自动排队等待空闲槽位，绝不触发 429 并发风暴。",
                          "Code-enforced semaphore queue: excess async sub-agents queue automatically until a slot frees up, preventing 429 storms.",
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono-code">
                      {[1, 2, 3, 4, 5, 6, 8].map((n) => {
                        const active = (config?.concurrency?.maxConcurrentDispatches ?? 3) === n;
                        return (
                          <button
                            key={n}
                            type="button"
                            onClick={() => void onUpdateConcurrency({ maxConcurrentDispatches: n })}
                            className={cn(
                              "h-7 min-w-[28px] rounded-[7px] border px-2 text-xs transition-all cursor-pointer",
                              active
                                ? "border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] font-semibold text-[var(--hc-accent-text)]"
                                : "border-[var(--hc-border-strong)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] hover:text-[var(--hc-text)]",
                            )}
                          >
                            {n}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--hc-accent-border)] bg-[var(--hc-accent-soft)] px-3.5 py-2.5 text-[11.5px] text-[var(--hc-accent-text)]">
                    <span>
                      此处双档位仅作为新建或重置 Subagent 时的初始默认值；如需立即修改某个角色，请切到左侧「Subagent 接入」。
                    </span>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void onApplyDefaultsToAll()}
                    >
                      批量应用到全部 Subagent
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono-code text-[10.5px] text-[var(--hc-text-3)]">Presets</span>
                    {DEFAULT_PRESETS.map((p) => (
                      <Button
                        key={p.label}
                        size="xs"
                        onClick={() => {
                          setHighProvider(p.high.provider);
                          setHighModel(p.high.modelId);
                          setHighUrl(p.high.baseUrl);
                          setFastProvider(p.fast.provider);
                          setFastModel(p.fast.modelId);
                          setFastUrl(p.fast.baseUrl);
                        }}
                      >
                        {p.label}
                      </Button>
                    ))}
                  </div>

                  <div className="rounded-[12px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-3.5">
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--hc-text)]">
                        强推理档初始默认（总控导演 / 灯光 / 声音 / 审片）
                      </span>
                      <Badge variant={config?.high.hasKey ? "ok" : "warn"}>
                        <KeyRound className="h-2.5 w-2.5" />
                        {config?.high.hasKey ? "密钥就绪" : "未配置密钥"}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>提供商（Provider）</span>
                        <input
                          value={highProvider}
                          onChange={(e) => setHighProvider(e.target.value)}
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>模型 ID</span>
                        <input
                          value={highModel}
                          onChange={(e) => setHighModel(e.target.value)}
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>接口地址（Base URL）</span>
                        <input
                          value={highUrl}
                          onChange={(e) => setHighUrl(e.target.value)}
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>API Key（填入将同步写入该提供商密钥池）</span>
                        <input
                          type="password"
                          value={highKey}
                          onChange={(e) => setHighKey(e.target.value)}
                          placeholder="留空沿用已有密钥或环境变量"
                          className={inputCls}
                        />
                      </label>
                    </div>
                  </div>

                  <div className="rounded-[12px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-3.5">
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--hc-text)]">
                        轻量降本档初始默认（并行建景小组与自定义建景 Bot）
                      </span>
                      <Badge variant={config?.fast.hasKey ? "ok" : "warn"}>
                        <KeyRound className="h-2.5 w-2.5" />
                        {config?.fast.hasKey ? "密钥就绪" : "未配置密钥"}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>提供商（Provider）</span>
                        <input
                          value={fastProvider}
                          onChange={(e) => setFastProvider(e.target.value)}
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>模型 ID</span>
                        <input
                          value={fastModel}
                          onChange={(e) => setFastModel(e.target.value)}
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>接口地址（Base URL）</span>
                        <input
                          value={fastUrl}
                          onChange={(e) => setFastUrl(e.target.value)}
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>API Key（填入将同步写入该提供商密钥池）</span>
                        <input
                          type="password"
                          value={fastKey}
                          onChange={(e) => setFastKey(e.target.value)}
                          placeholder="留空沿用已有密钥或环境变量"
                          className={inputCls}
                        />
                      </label>
                    </div>
                  </div>

                  <div className="rounded-[12px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-3.5">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-semibold text-[var(--hc-text)]">
                          451 备选视觉模型（可选 · 防 CRITIC 审片撞风控盲审）
                        </span>
                        <p className="mt-0.5 text-[10.5px] text-[var(--hc-text-3)]">
                          当主模型读取实拍参考照触发 HTTP 451 内容风控时，自动隔离上下文并切换此视觉模型完成审片。
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {fbProvider && fbModel && (
                          <button
                            type="button"
                            onClick={() => {
                              setFbProvider("");
                              setFbModel("");
                              setFbUrl("");
                              setFbKey("");
                            }}
                            className="rounded-[6px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] px-2 py-0.5 text-[10px] text-[var(--hc-text-2)] hover:text-[var(--hc-text)] cursor-pointer"
                          >
                            清空
                          </button>
                        )}
                        <Badge
                          variant={
                            config?.fallbackVision
                              ? config.fallbackVision.hasKey
                                ? "ok"
                                : "warn"
                              : "default"
                          }
                        >
                          <KeyRound className="h-2.5 w-2.5" />
                          {config?.fallbackVision
                            ? config.fallbackVision.hasKey
                              ? "已启用"
                              : "未配置密钥"
                            : "未启用"}
                        </Badge>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>备选提供商（如 google / openai / anthropic）</span>
                        <input
                          value={fbProvider}
                          onChange={(e) => setFbProvider(e.target.value)}
                          placeholder="例如 google 或 openai"
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>备选视觉模型 ID</span>
                        <input
                          value={fbModel}
                          onChange={(e) => setFbModel(e.target.value)}
                          placeholder="例如 gemini-2.5-pro 或 gpt-4.1"
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>接口地址（留空使用内置默认地址）</span>
                        <input
                          value={fbUrl}
                          onChange={(e) => setFbUrl(e.target.value)}
                          placeholder="https://..."
                          className={inputCls}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-[var(--hc-text-2)]">
                        <span>API Key（留空沿用该提供商密钥池或环境变量）</span>
                        <input
                          type="password"
                          value={fbKey}
                          onChange={(e) => setFbKey(e.target.value)}
                          placeholder="留空沿用已有密钥或环境变量"
                          className={inputCls}
                        />
                      </label>
                    </div>
                  </div>

                  {isTauriDesktop() && (
                    <label className="flex items-center gap-2 rounded-[9px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-3 py-2 text-xs text-[var(--hc-text-2)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={storeDefaultKeychain}
                        onChange={(e) => setStoreDefaultKeychain(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--hc-accent)]"
                      />
                      <span>同步加密存入操作系统钥匙串（Windows Credential Manager / Keychain）</span>
                    </label>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <Button variant="ghost" onClick={() => onOpenChange(false)}>
                      取消
                    </Button>
                    <Button
                      variant="primary"
                      size="md"
                      onClick={handleSubmitDefaults}
                      disabled={savingDefaults}
                    >
                      {savingDefaults ? "保存中..." : "保存初始默认值"}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
