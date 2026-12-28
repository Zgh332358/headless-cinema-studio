import * as Tabs from "@radix-ui/react-tabs";
import { Brain, FileCode2, RotateCcw, Shield } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { deleteKeychainSecret, isTauriDesktop, saveKeychainSecret } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type {
  BotRosterItem,
  CustomApiProtocol,
  GateType,
  ModelCatalogResponse,
  ModelEndpointMode,
  ThinkingLevel,
} from "../types";
import { type EndpointDraft, SubagentEndpointEditor } from "./SubagentEndpointEditor";
import { Badge, Button, ModalDialog } from "./ui/primitives";

export interface BotConfigSavePayload {
  hasCustomModel?: boolean;
  mode?: ModelEndpointMode;
  api?: CustomApiProtocol;
  provider?: string;
  modelId?: string;
  baseUrl?: string;
  apiKey?: string;
  syncProviderKey?: boolean;
  clearApiKey?: boolean;
  thinkingLevel: ThinkingLevel;
  budgetUsd: number;
  areas: string[];
  allowedWritePrefixes: string[];
  requiredGate: GateType;
  extraSystemPrompt: string;
}

interface BotConfigDialogProps {
  bot: BotRosterItem | null;
  catalog: ModelCatalogResponse | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (botId: string, payload: BotConfigSavePayload) => Promise<boolean>;
  onReset: (botId: string) => Promise<boolean>;
}

const GATE_OPTIONS: { value: GateType; label: string }[] = [
  { value: "none", label: "无强制完工门禁（适用于总控导演）" },
  { value: "script_gate", label: "前期剧本门禁（script/SCREENPLAY.md）" },
  { value: "breakdown_gate", label: "导演拆解门禁（CONTRACT.md + SHOTLIST / layout）" },
  { value: "asm_gate", label: "总装样片门禁（stills/greybox/ 或 stills/ASM/）" },
  { value: "blender_check", label: "零 GPU 体检门禁（publish/<AREA>.blend + core/check.py 0 FAIL）" },
  { value: "audio_check", label: "实录音频门禁（audio/mix.wav + audio/mix_spec.png 频谱盲审）" },
  { value: "critic_verdict", label: "对抗审片门禁（review/SCOREBOARD.md + review/NOTES.md）" },
];

export function BotConfigDialog({
  bot,
  catalog,
  open,
  onOpenChange,
  onSave,
  onReset,
}: BotConfigDialogProps) {
  const { L, botDisplayName } = useI18n();
  const [endpointDraft, setEndpointDraft] = useState<EndpointDraft>({
    mode: "builtin",
    provider: "stepfun",
    modelId: "step-5",
    baseUrl: "https://api.stepfun.com/v1",
    apiKey: "",
    syncProviderKey: true,
    clearApiKey: false,
    storeInKeychain: true,
    thinkingLevel: "medium",
  });
  const [budgetUsd, setBudgetUsd] = useState("0.50");
  const [areasText, setAreasText] = useState("");
  const [prefixesText, setPrefixesText] = useState("");
  const [requiredGate, setRequiredGate] = useState<GateType>("none");
  const [extraSystemPrompt, setExtraSystemPrompt] = useState("");
  const [saving, setSaving] = useState(false);
  const hydratedBotIdRef = useRef<string | null>(null);

  // Only hydrate when the dialog opens or switches to a different bot (never reset edits on 10s polls/SSE updates)
  useEffect(() => {
    if (!open) {
      hydratedBotIdRef.current = null;
      return;
    }
    if (bot && hydratedBotIdRef.current !== bot.role.id) {
      hydratedBotIdRef.current = bot.role.id;
      const cfg = bot.botConfig;
      setEndpointDraft({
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
      });
      setBudgetUsd(cfg.budgetUsd.toFixed(2));
      setAreasText(cfg.areas.join(", "));
      setPrefixesText(cfg.allowedWritePrefixes.join("\n"));
      setRequiredGate(cfg.requiredGate);
      setExtraSystemPrompt(cfg.extraSystemPrompt);
    }
  }, [open, bot]);

  if (!bot) return null;

  const inputCls =
    "w-full rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2.5 py-1.5 font-mono-code text-xs text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:border-[var(--hc-accent)] focus:outline-none disabled:opacity-45";

  const tabCls =
    "inline-flex items-center gap-1.5 rounded-[7px] px-3 py-1.5 text-xs font-medium text-[var(--hc-text-2)] hover:text-[var(--hc-text)] data-[state=active]:bg-[var(--hc-surface)] data-[state=active]:text-[var(--hc-text)] data-[state=active]:shadow-[var(--hc-pill-shadow)] transition-all cursor-pointer";

  const handleSave = async () => {
    setSaving(true);
    try {
      const parsedBudget = Math.max(0.05, Number.parseFloat(budgetUsd) || bot.role.budgetUsd);
      const areas = areasText
        .split(/[,，\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const allowedWritePrefixes = prefixesText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

      const cleanProvider = endpointDraft.provider.trim();
      const cleanKey = endpointDraft.apiKey.trim();

      const ok = await onSave(bot.role.id, {
        hasCustomModel: true,
        mode: endpointDraft.mode,
        api: endpointDraft.api,
        provider: cleanProvider,
        modelId: endpointDraft.modelId.trim(),
        baseUrl: endpointDraft.baseUrl.trim(),
        ...(cleanKey ? { apiKey: cleanKey, syncProviderKey: endpointDraft.syncProviderKey } : {}),
        ...(endpointDraft.clearApiKey ? { clearApiKey: true } : {}),
        thinkingLevel: endpointDraft.thinkingLevel,
        budgetUsd: parsedBudget,
        areas,
        allowedWritePrefixes,
        requiredGate,
        extraSystemPrompt,
      });
      if (!ok) return;

      if (isTauriDesktop()) {
        if (endpointDraft.clearApiKey) {
          await deleteKeychainSecret(`bot:${bot.role.id}`);
        } else if (cleanKey && endpointDraft.storeInKeychain) {
          if (endpointDraft.syncProviderKey && cleanProvider) {
            await saveKeychainSecret(`provider:${cleanProvider}`, cleanKey);
          } else {
            await saveKeychainSecret(`bot:${bot.role.id}`, cleanKey);
          }
        }
      }
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      const ok = await onReset(bot.role.id);
      if (ok) {
        if (isTauriDesktop()) {
          await deleteKeychainSecret(`bot:${bot.role.id}`);
        }
        onOpenChange(false);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title={L(
        `独立 Subagent 接入与配置 · ${bot.role.name} (${bot.role.id})`,
        `Subagent Endpoint & Guardrails · ${botDisplayName(bot.role.id, bot.role.name)} (${bot.role.id})`,
      )}
      description={L(
        `初始默认档位：${bot.role.modelTier === "high" ? "强推理档" : "轻量降本档"} ｜ Skill：${bot.role.skillName} ｜ 除 API 密钥外所有配置自动持久化，随时可改。`,
        `Initial Default: ${bot.role.modelTier === "high" ? "High Tier" : "Fast Tier"} · Skill: ${bot.role.skillName} · All non-secret fields persist automatically.`,
      )}
      maxWidth="max-w-2xl"
    >
      <Tabs.Root defaultValue="model" className="space-y-4">
        <Tabs.List className="inline-flex rounded-[9px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-1 gap-0.5">
          <Tabs.Trigger value="model" className={tabCls}>
            <Brain className="h-3.5 w-3.5" />
            {L("独立模型接入", "Model Endpoint")}
          </Tabs.Trigger>
          <Tabs.Trigger value="guardrails" className={tabCls}>
            <Shield className="h-3.5 w-3.5" />
            {L("预算与安全围栏", "Budget & Guardrails")}
          </Tabs.Trigger>
          <Tabs.Trigger value="prompt" className={tabCls}>
            <FileCode2 className="h-3.5 w-3.5" />
            {L("附加约束", "Extra Prompt")}
          </Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="model" className="space-y-3 focus:outline-none">
          <SubagentEndpointEditor
            botId={bot.role.id}
            catalog={catalog}
            draft={endpointDraft}
            onChange={(patch) => setEndpointDraft((prev) => ({ ...prev, ...patch }))}
            hasDedicatedKey={bot.botConfig.hasDedicatedKey}
            showThinkingLevel
            showSyncProviderToggle
          />
        </Tabs.Content>

        <Tabs.Content value="guardrails" className="space-y-3 focus:outline-none">
          <div className="grid grid-cols-2 gap-3 rounded-[11px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-3.5">
            <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
              <span className="font-medium text-[var(--hc-text)]">单角色费用熔断上限（USD）</span>
              <input
                type="number"
                step="0.05"
                min="0.05"
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(e.target.value)}
                className={inputCls}
              />
              <span className="block font-mono-code text-[10px] text-[var(--hc-text-3)]">
                spent: ${bot.costUsd.toFixed(4)}
              </span>
            </label>

            <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
              <span className="font-medium text-[var(--hc-text)]">负责场景区域（逗号分隔）</span>
              <input
                value={areasText}
                onChange={(e) => setAreasText(e.target.value)}
                placeholder="例如 SHELL, DOOR 或 STAIRWELL"
                className={inputCls}
              />
              <span className="block font-mono-code text-[10px] text-[var(--hc-text-3)]">
                publish/&lt;AREA&gt;.blend
              </span>
            </label>
          </div>

          <div className="rounded-[11px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-3.5">
            <label className="block space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
              <span className="font-medium text-[var(--hc-text)]">强制完工门禁类型（Completion Gate）</span>
              <select
                value={requiredGate}
                onChange={(e) => setRequiredGate(e.target.value as any)}
                className={inputCls}
              >
                {GATE_OPTIONS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="rounded-[11px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-3.5">
            <label className="block space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
              <span className="font-medium text-[var(--hc-text)]">
                写路径白名单（每行一条前缀，由 Pi beforeToolCall 代码级硬拦截）
              </span>
              <textarea
                rows={5}
                value={prefixesText}
                onChange={(e) => setPrefixesText(e.target.value)}
                spellCheck={false}
                className={`${inputCls} resize-y leading-relaxed`}
              />
            </label>
          </div>
        </Tabs.Content>

        <Tabs.Content value="prompt" className="space-y-3 focus:outline-none">
          <div className="rounded-[11px] border border-[var(--hc-border)] bg-[var(--hc-tray)] p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--hc-text)]">
                附加角色强约束指令（追加到 Skill 末尾）
              </span>
              <Badge variant="accent" className="font-mono-code">
                {bot.role.skillName}/SKILL.md
              </Badge>
            </div>
            <textarea
              rows={7}
              value={extraSystemPrompt}
              onChange={(e) => setExtraSystemPrompt(e.target.value)}
              placeholder="例如：本次镜头全程采用阴天冷色调光照，禁止使用暖黄夕阳..."
              className="w-full resize-y rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] p-2.5 text-xs leading-relaxed text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:border-[var(--hc-accent)] focus:outline-none"
            />
          </div>
        </Tabs.Content>
      </Tabs.Root>

      <div className="mt-5 flex items-center justify-between border-t border-[var(--hc-border)] pt-3.5">
        <Button variant="danger" size="sm" onClick={handleReset} disabled={saving}>
          <RotateCcw className="h-3.5 w-3.5" />
          {L("恢复初始默认", "Reset Default")}
        </Button>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {L("取消", "Cancel")}
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={handleSave}
            disabled={saving || !endpointDraft.provider.trim() || !endpointDraft.modelId.trim()}
          >
            {saving ? L("保存中...", "Saving...") : L("保存并生效", "Save & Apply")}
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}
