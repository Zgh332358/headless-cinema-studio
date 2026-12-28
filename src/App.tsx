import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AddBuilderBotDialog, type AddBuilderPayload } from "./components/AddBuilderBotDialog";
import { BotConfigDialog, type BotConfigSavePayload } from "./components/BotConfigDialog";
import { BotConsolePane } from "./components/BotConsolePane";
import { BotRosterSidebar } from "./components/BotRosterSidebar";
import { CommandPalette } from "./components/CommandPalette";
import { NewProjectDialog, type NewProjectPayload } from "./components/NewProjectDialog";
import { SettingsDialog, type ProviderSavePayload } from "./components/SettingsDialog";
import { StageCanvasPane } from "./components/StageCanvasPane";
import { StatusFooter } from "./components/StatusFooter";
import { TopBar } from "./components/TopBar";
import {
  apiJson,
  createHostEventSource,
  initHostClient,
  isTauriDesktop,
  loadKeychainSecret,
  resetHostClient,
} from "./lib/api";
import type {
  ConsoleEvent,
  CrewPresetId,
  HostInfo,
  ModelCatalogResponse,
  PipelineJobSnapshot,
  PipelineTaskCatalogItem,
  PipelineTaskId,
  ProjectSnapshot,
  PromptImageInput,
  RosterSummary,
  SafeModelConfig,
  StudioStateResponse,
  ThinkingLevel,
  WorkflowGraphSnapshot,
} from "./types";

const DEFAULT_SIDEBAR_PX = 252;
const DEFAULT_STAGE_PCT = 52;

function loadNumPref(key: string, fallback: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [project, setProject] = useState<ProjectSnapshot | null>(null);
  const [roster, setRoster] = useState<RosterSummary | null>(null);
  const [workflow, setWorkflow] = useState<WorkflowGraphSnapshot | null>(null);
  const [config, setConfig] = useState<SafeModelConfig | null>(null);
  const [catalog, setCatalog] = useState<ModelCatalogResponse | null>(null);
  const [hostInfo, setHostInfo] = useState<HostInfo | null>(null);
  const [hostOnline, setHostOnline] = useState(true);
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [pipelineJobs, setPipelineJobs] = useState<PipelineJobSnapshot[]>([]);
  const [pipelineCatalog, setPipelineCatalog] = useState<PipelineTaskCatalogItem[]>([]);
  const [activeBotId, setActiveBotId] = useState("DIRECTOR");
  const [activeStageTab, setActiveStageTab] = useState("flow");
  const [eventsByBot, setEventsByBot] = useState<Record<string, ConsoleEvent[]>>({});

  // Modals & Layout State
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [addBuilderOpen, setAddBuilderOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [configBotId, setConfigBotId] = useState<string | null>(null);
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [focusStage, setFocusStage] = useState(false);

  // Flush Resizable Split Views
  const [sidebarWidth, setSidebarWidth] = useState(() => loadNumPref("hc.ui.sidebarPx", DEFAULT_SIDEBAR_PX));
  const [stagePct, setStagePct] = useState(() => loadNumPref("hc.ui.stagePct", DEFAULT_STAGE_PCT));
  const bodyRef = useRef<HTMLDivElement>(null);
  const keychainHydratedRef = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hydrateKeychainKeys = useCallback(
    async (
      cfg: SafeModelConfig,
      nextRoster: RosterSummary | null,
      nextCatalog?: ModelCatalogResponse,
    ) => {
      if (!isTauriDesktop() || keychainHydratedRef.current) return;
      keychainHydratedRef.current = true;
      try {
        const providerIds = new Set<string>();
        if (cfg.high?.provider) providerIds.add(cfg.high.provider);
        if (cfg.fast?.provider) providerIds.add(cfg.fast.provider);
        if (cfg.fallbackVision?.provider) providerIds.add(cfg.fallbackVision.provider);
        for (const p of nextCatalog?.profiles || cfg.providers || []) {
          if (p.id && !p.hasKey) providerIds.add(p.id);
        }
        for (const b of nextRoster?.bots || []) {
          if (b.botConfig?.provider && !b.botConfig.hasKey) {
            providerIds.add(b.botConfig.provider);
          }
        }

        const providerEntries = await Promise.all(
          Array.from(providerIds).map(async (pid) => {
            const secret = await loadKeychainSecret(`provider:${pid}`);
            return [pid, secret] as const;
          }),
        );
        const providersMap: Record<string, string> = {};
        for (const [pid, secret] of providerEntries) {
          if (secret && secret.trim()) providersMap[pid] = secret.trim();
        }

        const botEntries = await Promise.all(
          (nextRoster?.bots || []).map(async (b) => {
            const secret = await loadKeychainSecret(`bot:${b.role.id}`);
            return [b.role.id, secret] as const;
          }),
        );
        const botsMap: Record<string, string> = {};
        for (const [bid, secret] of botEntries) {
          if (secret && secret.trim()) botsMap[bid] = secret.trim();
        }

        if (Object.keys(providersMap).length === 0 && Object.keys(botsMap).length === 0) return;

        const res = await apiJson<{
          ok: boolean;
          config?: SafeModelConfig;
          roster?: RosterSummary;
          catalog?: ModelCatalogResponse;
        }>("/api/keys/hydrate", {
          method: "POST",
          body: JSON.stringify({ providers: providersMap, bots: botsMap }),
        });
        if (res.ok) {
          if (res.config) setConfig(res.config);
          if (res.roster) setRoster(res.roster);
          if (res.catalog) setCatalog(res.catalog);
        }
      } catch {
        // ignore keychain restore failure
      }
    },
    [],
  );

  const refreshState = useCallback(async () => {
    try {
      const data = await apiJson<StudioStateResponse>("/api/state");
      if (!data || !data.project) return;
      setHostOnline(true);
      setProject(data.project);
      setRoster(data.roster);
      if (data.workflow) setWorkflow(data.workflow);
      setConfig(data.config);
      if (data.catalog) setCatalog(data.catalog);
      if (data.config) {
        void hydrateKeychainKeys(data.config, data.roster, data.catalog);
      }
      if (data.host) setHostInfo(data.host);
      if (data.prefs?.recentProjects) setRecentProjects(data.prefs.recentProjects);
      if (data.pipeline) {
        setPipelineJobs(data.pipeline.jobs || []);
        setPipelineCatalog(data.pipeline.catalog || []);
      }
    } catch {
      setHostOnline(false);
    }
  }, [hydrateKeychainKeys]);

  const scheduleRefreshState = useCallback(() => {
    if (refreshTimerRef.current) return;
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      void refreshState();
    }, 180);
  }, [refreshState]);

  const fetchBotEvents = useCallback(async (botId: string) => {
    try {
      const data = await apiJson<{ events: ConsoleEvent[] }>(
        `/api/bots/${encodeURIComponent(botId)}/events`,
      );
      setEventsByBot((prev) => ({ ...prev, [botId]: data.events || [] }));
    } catch {
      // ignore transient error
    }
  }, []);

  const handleSelectBot = useCallback(
    (botId: string) => {
      setActiveBotId(botId);
      fetchBotEvents(botId);
    },
    [fetchBotEvents],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((o) => !o);
      } else if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
        e.preventDefault();
        setFocusStage((f) => !f);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarVisible((s) => !s);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    initHostClient().then(() => {
      if (cancelled) return;
      refreshState();
      fetchBotEvents("DIRECTOR");
      timer = setInterval(refreshState, 10000);

      es = createHostEventSource();
      es.addEventListener("console_event", (e) => {
        const ev: ConsoleEvent = JSON.parse((e as MessageEvent).data);
        setEventsByBot((prev) => {
          const list = prev[ev.botId] || [];
          if (list.some((x) => x.id === ev.id)) return prev;
          return { ...prev, [ev.botId]: [...list, ev] };
        });
      });
      es.addEventListener("roster_updated", (e) => {
        setRoster(JSON.parse((e as MessageEvent).data));
        scheduleRefreshState();
      });
      es.addEventListener("a2a_task", () => {
        scheduleRefreshState();
      });
      es.addEventListener("config_updated", (e) => {
        setConfig(JSON.parse((e as MessageEvent).data));
      });
      es.addEventListener("state_dirty", () => {
        scheduleRefreshState();
      });
      es.addEventListener("project_changed", () => {
        void refreshState();
      });
      es.addEventListener("pipeline_job", (e) => {
        const job: PipelineJobSnapshot = JSON.parse((e as MessageEvent).data);
        setPipelineJobs((prev) => {
          const exists = prev.some((j) => j.id === job.id);
          if (exists) return prev.map((j) => (j.id === job.id ? job : j));
          return [job, ...prev].slice(0, 24);
        });
      });
      es.addEventListener("pipeline_log", (e) => {
        const payload = JSON.parse((e as MessageEvent).data) as { jobId: string; line: string };
        setPipelineJobs((prev) =>
          prev.map((j) =>
            j.id === payload.jobId
              ? { ...j, logLines: [...j.logLines.slice(-499), payload.line] }
              : j,
          ),
        );
      });
    });

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      es?.close();
    };
  }, [refreshState, scheduleRefreshState, fetchBotEvents]);

  const startResizeSidebar = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (mv: MouseEvent) => {
      const next = Math.max(216, Math.min(328, startW + (mv.clientX - startX)));
      setSidebarWidth(next);
      try {
        localStorage.setItem("hc.ui.sidebarPx", String(Math.round(next)));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startResizeStage = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (mv: MouseEvent) => {
      const rect = bodyRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 420) return;
      const distFromRight = rect.right - mv.clientX;
      const nextPct = Math.max(34, Math.min(72, (distFromRight / rect.width) * 100));
      setStagePct(nextPct);
      try {
        localStorage.setItem("hc.ui.stagePct", String(Math.round(nextPct)));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleReconnectHost = async () => {
    resetHostClient();
    await initHostClient();
    await refreshState();
    await fetchBotEvents(activeBotId);
  };

  const activeBot = roster?.bots.find((b) => b.role.id === activeBotId) || null;
  const configTargetBot = roster?.bots.find((b) => b.role.id === configBotId) || null;
  const activeEvents = eventsByBot[activeBotId] || [];

  const handleLoadProject = async (projectRoot: string) => {
    const res = await apiJson<{ ok: boolean; error?: string; project?: ProjectSnapshot; roster?: RosterSummary }>(
      "/api/project",
      { method: "POST", body: JSON.stringify({ projectRoot }) },
    );
    if (!res.ok) {
      toast.error(res.error || "切换项目目录失败");
      return;
    }
    if (res.project) setProject(res.project);
    if (res.roster) setRoster(res.roster);
    await refreshState();
    await fetchBotEvents(activeBotId);
    toast.success(`已打开工程：${projectRoot}`);
  };

  const handleCreateProject = async (payload: NewProjectPayload): Promise<boolean> => {
    const res = await apiJson<{
      ok: boolean;
      error?: string;
      copiedFiles?: number;
      venv?: { ok: boolean; method: string };
      project?: ProjectSnapshot;
      roster?: RosterSummary;
    }>("/api/project/init", { method: "POST", body: JSON.stringify(payload) });
    if (!res.ok) {
      toast.error(res.error || "新建项目失败");
      return false;
    }
    if (res.project) setProject(res.project);
    if (res.roster) setRoster(res.roster);
    await refreshState();
    await fetchBotEvents(activeBotId);
    const venvMsg = res.venv ? `（venv: ${res.venv.method} ${res.venv.ok ? "就绪" : "失败"}）` : "";
    toast.success(`已创建新项目并拷贝 ${res.copiedFiles || 0} 个模板文件${venvMsg}`);
    return true;
  };

  const handleAddBuilderBot = async (payload: AddBuilderPayload): Promise<boolean> => {
    const res = await apiJson<{ ok: boolean; error?: string; roster?: RosterSummary }>("/api/bots", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      toast.error(res.error || "新增建景 Bot 失败");
      return false;
    }
    if (res.roster) setRoster(res.roster);
    setActiveBotId(payload.id);
    await fetchBotEvents(payload.id);
    toast.success(`已新增自定义建景 Bot：${payload.name} (${payload.id})`);
    return true;
  };

  const handleDeleteBot = async (botId: string) => {
    const res = await apiJson<{ ok: boolean; error?: string; roster?: RosterSummary }>(
      `/api/bots/${encodeURIComponent(botId)}`,
      { method: "DELETE" },
    );
    if (!res.ok) {
      toast.error(res.error || "删除 Bot 失败");
      return;
    }
    if (res.roster) setRoster(res.roster);
    if (activeBotId === botId) {
      setActiveBotId("DIRECTOR");
      await fetchBotEvents("DIRECTOR");
    }
    toast.info(`已删除自定义建景 Bot：${botId}`);
  };

  const handleSendPrompt = async (text: string, images?: PromptImageInput[]) => {
    const res = await apiJson<{ ok: boolean; queued?: "steer"; error?: string }>(
      `/api/bots/${encodeURIComponent(activeBotId)}/prompt`,
      {
        method: "POST",
        body: JSON.stringify({
          text,
          ...(images && images.length > 0 ? { images } : {}),
        }),
      },
    );
    if (!res.ok && res.error) {
      toast.warning(res.error);
    } else if (res.queued === "steer") {
      toast.info("当前角色运行中，已通过 Pi steer() 插入指令队列");
    }
  };

  const handleQuickUpdateBotModel = async (
    botId: string,
    patch: {
      provider?: string;
      modelId?: string;
      baseUrl?: string;
      mode?: "builtin" | "custom";
      api?: "openai-completions" | "anthropic-messages";
      thinkingLevel?: ThinkingLevel;
    },
  ): Promise<boolean> => {
    try {
      const res = await apiJson<{
        ok: boolean;
        error?: string;
        roster?: RosterSummary;
        config?: SafeModelConfig;
        catalog?: ModelCatalogResponse;
      }>(`/api/bots/${encodeURIComponent(botId)}/config`, {
        method: "POST",
        body: JSON.stringify({ hasCustomModel: true, ...patch }),
      });
      if (!res.ok) {
        toast.error(res.error || "切换模型失败");
        return false;
      }
      if (res.roster) setRoster(res.roster);
      if (res.config) setConfig(res.config);
      if (res.catalog) setCatalog(res.catalog);
      const label = patch.modelId
        ? `${patch.provider ? `${patch.provider}/` : ""}${patch.modelId}`
        : `思考强度：${patch.thinkingLevel}`;
      toast.success(`已为 ${botId} 切换 ${label}`);
      return true;
    } catch (err) {
      toast.error(`切换失败：${err instanceof Error ? err.message : "服务不可用"}`);
      return false;
    }
  };

  const handleAbortBot = useCallback(
    async (botId: string) => {
      try {
        const res = await apiJson<{ ok: boolean; aborted?: boolean }>(
          `/api/bots/${encodeURIComponent(botId)}/abort`,
          { method: "POST" },
        );
        if (res.aborted) {
          toast.info(`已中止 ${botId} 当前执行`);
        } else {
          toast.info(`${botId} 当前未在运行`);
        }
        await refreshState();
      } catch {
        toast.error(`中止 ${botId} 失败`);
      }
    },
    [refreshState],
  );

  const handleAbort = async () => {
    await handleAbortBot(activeBotId);
  };

  const handleFork = async () => {
    const res = await apiJson<{ ok: boolean; branch?: { label: string } }>(
      `/api/bots/${encodeURIComponent(activeBotId)}/fork`,
      { method: "POST", body: JSON.stringify({}) },
    );
    if (res.ok) {
      await fetchBotEvents(activeBotId);
      toast.success(`已创建 Pi 会话分支：${res.branch?.label}`);
    }
  };

  const handleSwitchBranch = async (branchId: string) => {
    await apiJson(`/api/bots/${encodeURIComponent(activeBotId)}/branch`, {
      method: "POST",
      body: JSON.stringify({ branchId }),
    });
    await fetchBotEvents(activeBotId);
    toast.info(`已切换到分支：${branchId}`);
  };

  const handleTestGuardrail = async (
    testType: "path_violation" | "bare_blender" | "completion_gate",
  ) => {
    const res = await apiJson<{ ok: boolean; result: { ok: boolean; code: string; reason: string } }>(
      `/api/bots/${encodeURIComponent(activeBotId)}/test-guardrail`,
      { method: "POST", body: JSON.stringify({ testType }) },
    );
    if (res.result) {
      if (testType === "completion_gate") {
        if (res.result.ok) toast.success(`完工门禁通过：${res.result.code}`);
        else toast.error(`完工门禁打回：${res.result.code}`);
      } else {
        toast.error(`硬拦截生效：${res.result.code}`);
      }
    }
  };

  const handleGateAction = async (
    action: "approve_greybox" | "revoke_greybox" | "approve_render" | "revoke_render" | "stop_render" | "clear_stop",
  ) => {
    const res = await apiJson<{ ok: boolean; project?: ProjectSnapshot; workflow?: WorkflowGraphSnapshot }>("/api/gate", {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    if (res.ok && res.project) {
      setProject(res.project);
      if (res.workflow) setWorkflow(res.workflow);
      const labelMap = {
        approve_greybox: "已写入 board/GREYBOX_APPROVED，Phase 3 建景已放行",
        revoke_greybox: "已撤销灰盒放行（board/GREYBOX_APPROVED 已移除）",
        approve_render: "已写入 render/APPROVED，批渲已放行",
        revoke_render: "已撤销批渲放行（render/APPROVED 已移除）",
        stop_render: "已写入 render/STOP，批渲将在本批次后安全停止",
        clear_stop: "已解除 render/STOP 急停信号",
      };
      toast.info(labelMap[action]);
    }
  };

  const handleRunAreaCheck = async (area: string) => {
    toast.info(`正在通过 q.py 运行 ${area} 零 GPU 体检...`);
    const res = await apiJson<{ ok: boolean; output: string }>("/api/run-check", {
      method: "POST",
      body: JSON.stringify({ area }),
    });
    await refreshState();
    if (res.ok) toast.success(`${area} 体检完成（0 FAIL）`);
    else toast.error(`${area} 体检发现问题，请查看报告`);
    return res;
  };

  const handleRunPipeline = async (
    taskId: PipelineTaskId,
    extra?: Record<string, unknown>,
  ): Promise<PipelineJobSnapshot | null> => {
    const res = await apiJson<{ ok: boolean; error?: string; job?: PipelineJobSnapshot }>(
      "/api/pipeline/run",
      { method: "POST", body: JSON.stringify({ taskId, ...extra }) },
    );
    if (!res.ok || !res.job) {
      toast.error(res.error || `启动管线任务 ${taskId} 失败`);
      return null;
    }
    setPipelineJobs((prev) => [res.job!, ...prev.filter((j) => j.id !== res.job!.id)].slice(0, 24));
    toast.info(`已启动管线任务：${res.job.label}`);
    return res.job;
  };

  const handleKillPipelineJob = async (jobId: string) => {
    const res = await apiJson<{ ok: boolean }>(`/api/pipeline/jobs/${encodeURIComponent(jobId)}/kill`, {
      method: "POST",
    });
    if (res.ok) toast.warning("已发送中止信号给当前管线任务");
  };

  const handleSaveConfig = async (payload: {
    high: { provider: string; modelId: string; baseUrl: string; apiKey?: string };
    fast: { provider: string; modelId: string; baseUrl: string; apiKey?: string };
    fallbackVision?: { provider: string; modelId: string; baseUrl: string; apiKey?: string } | null;
    applyToBots?: boolean;
  }): Promise<boolean> => {
    try {
      const res = await apiJson<{
        ok: boolean;
        error?: string;
        config?: SafeModelConfig;
        roster?: RosterSummary;
        catalog?: ModelCatalogResponse;
      }>("/api/config", { method: "POST", body: JSON.stringify(payload) });
      if (!res.ok) {
        toast.error(res.error || "保存初始默认值失败，请检查 hc-host 连接状态");
        return false;
      }
      if (res.config) setConfig(res.config);
      if (res.roster) setRoster(res.roster);
      if (res.catalog) setCatalog(res.catalog);
      toast.success("初始默认档位已保存（已填写密钥同步对同提供商 Subagent 生效）");
      return true;
    } catch (err) {
      toast.error(`保存初始默认值失败：${err instanceof Error ? err.message : "网络或服务不可用"}`);
      return false;
    }
  };

  const handleApplyDefaultsToAll = async (): Promise<boolean> => {
    try {
      const res = await apiJson<{
        ok: boolean;
        error?: string;
        config?: SafeModelConfig;
        roster?: RosterSummary;
        catalog?: ModelCatalogResponse;
      }>("/api/config/apply-defaults", { method: "POST", body: JSON.stringify({}) });
      if (!res.ok) {
        toast.error(res.error || "批量应用初始默认值失败");
        return false;
      }
      if (res.config) setConfig(res.config);
      if (res.roster) setRoster(res.roster);
      if (res.catalog) setCatalog(res.catalog);
      toast.success("已将初始默认档位批量应用到全部 Subagent");
      return true;
    } catch (err) {
      toast.error(`批量应用失败：${err instanceof Error ? err.message : "网络或服务不可用"}`);
      return false;
    }
  };

  const handleSaveProvider = async (payload: ProviderSavePayload): Promise<boolean> => {
    try {
      const res = await apiJson<{
        ok: boolean;
        error?: string;
        config?: SafeModelConfig;
        roster?: RosterSummary;
        catalog?: ModelCatalogResponse;
      }>("/api/providers", { method: "POST", body: JSON.stringify(payload) });
      if (!res.ok) {
        toast.error(res.error || "保存提供商配置失败");
        return false;
      }
      if (res.config) setConfig(res.config);
      if (res.roster) setRoster(res.roster);
      if (res.catalog) setCatalog(res.catalog);
      toast.success(`已保存提供商「${payload.label || payload.id}」配置`);
      return true;
    } catch (err) {
      toast.error(`保存提供商失败：${err instanceof Error ? err.message : "网络或服务不可用"}`);
      return false;
    }
  };

  const handleUpdateConcurrency = async (patch: {
    maxConcurrentDispatches?: number;
    providerLimits?: Record<string, number | null>;
  }): Promise<boolean> => {
    try {
      const res = await apiJson<{
        ok: boolean;
        error?: string;
        config?: SafeModelConfig;
        catalog?: ModelCatalogResponse;
        workflow?: WorkflowGraphSnapshot;
      }>("/api/concurrency", {
        method: "POST",
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        toast.error(res.error || "更新并发配置失败");
        return false;
      }
      if (res.config) setConfig(res.config);
      if (res.catalog) setCatalog(res.catalog);
      if (res.workflow) setWorkflow(res.workflow);
      if (typeof patch.maxConcurrentDispatches === "number") {
        toast.success(`总控并行派活并发上限已调整为 ${patch.maxConcurrentDispatches}`);
      } else if (patch.providerLimits) {
        const summary = Object.entries(patch.providerLimits)
          .map(([k, v]) => `${k}=${v || "不限"}`)
          .join(", ");
        toast.success(`已更新提供商 API Key 并发上限（${summary}）`);
      }
      return true;
    } catch (err) {
      toast.error(`更新并发配置失败：${err instanceof Error ? err.message : "服务不可用"}`);
      return false;
    }
  };

  const handleDeleteProvider = async (providerId: string): Promise<boolean> => {
    try {
      const res = await apiJson<{
        ok: boolean;
        error?: string;
        config?: SafeModelConfig;
        roster?: RosterSummary;
        catalog?: ModelCatalogResponse;
      }>(`/api/providers/${encodeURIComponent(providerId)}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error(res.error || "删除提供商失败");
        return false;
      }
      if (res.config) setConfig(res.config);
      if (res.roster) setRoster(res.roster);
      if (res.catalog) setCatalog(res.catalog);
      toast.info(`已删除自定义提供商「${providerId}」`);
      return true;
    } catch (err) {
      toast.error(`删除提供商失败：${err instanceof Error ? err.message : "网络或服务不可用"}`);
      return false;
    }
  };

  const handleSaveBotConfig = async (botId: string, payload: BotConfigSavePayload): Promise<boolean> => {
    try {
      const res = await apiJson<{
        ok: boolean;
        error?: string;
        roster?: RosterSummary;
        config?: SafeModelConfig;
        catalog?: ModelCatalogResponse;
      }>(`/api/bots/${encodeURIComponent(botId)}/config`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        toast.error(res.error || "保存独立配置失败");
        return false;
      }
      if (res.roster) setRoster(res.roster);
      if (res.config) setConfig(res.config);
      if (res.catalog) setCatalog(res.catalog);
      await fetchBotEvents(botId);
      toast.success(`已保存 ${botId} 独立接入配置并重建 Pi 内核`);
      return true;
    } catch (err) {
      toast.error(`保存独立配置失败：${err instanceof Error ? err.message : "网络或服务不可用"}`);
      return false;
    }
  };

  const handleResetBotConfig = async (botId: string): Promise<boolean> => {
    try {
      const res = await apiJson<{
        ok: boolean;
        error?: string;
        roster?: RosterSummary;
        config?: SafeModelConfig;
        catalog?: ModelCatalogResponse;
      }>(`/api/bots/${encodeURIComponent(botId)}/config/reset`, { method: "POST" });
      if (!res.ok) {
        toast.error(res.error || "恢复默认配置失败");
        return false;
      }
      if (res.roster) setRoster(res.roster);
      if (res.config) setConfig(res.config);
      if (res.catalog) setCatalog(res.catalog);
      await fetchBotEvents(botId);
      toast.info(`已恢复 ${botId} 的初始默认配置`);
      return true;
    } catch (err) {
      toast.error(`恢复默认配置失败：${err instanceof Error ? err.message : "网络或服务不可用"}`);
      return false;
    }
  };

  const handleSwitchPreset = async (preset: CrewPresetId) => {
    try {
      const res = await apiJson<{
        ok: boolean;
        preset: CrewPresetId;
        count: number;
        roster?: RosterSummary;
        workflow?: WorkflowGraphSnapshot;
      }>("/api/roster/preset", {
        method: "POST",
        body: JSON.stringify({ preset }),
      });
      if (res.ok) {
        if (res.roster) setRoster(res.roster);
        if (res.workflow) setWorkflow(res.workflow);
        if (res.roster && !res.roster.bots.some((b) => b.role.id === activeBotId)) {
          setActiveBotId("DIRECTOR");
          await fetchBotEvents("DIRECTOR");
        }
        toast.success(
          preset === "cinema-22"
            ? `已切换为「电影工业 22 人全组」（共 ${res.count} 个 Agent）`
            : `已切换为「7 人精简快跑组」（共 ${res.count} 个 Agent）`,
        );
      }
    } catch {
      toast.error("切换剧组编制失败");
    }
  };

  const handleSyncRosterAreas = async () => {
    try {
      const res = await apiJson<{
        ok: boolean;
        areas?: string[];
        count?: number;
        added?: string[];
        pruned?: string[];
        roster?: RosterSummary;
        workflow?: WorkflowGraphSnapshot;
        error?: string;
      }>("/api/roster/sync-areas", {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (res.ok) {
        if (res.roster) setRoster(res.roster);
        if (res.workflow) setWorkflow(res.workflow);
        if (res.roster && !res.roster.bots.some((b) => b.role.id === activeBotId)) {
          setActiveBotId("DIRECTOR");
          await fetchBotEvents("DIRECTOR");
        }
        toast.success(
          `已按项目 config.json 同步剧组（${res.areas?.length ?? 0} 个区域，共 ${res.count ?? 0} 个 Agent，清理 ${res.pruned?.length ?? 0} 个闲置模板角色）`,
        );
      } else {
        toast.warning(res.error || "当前项目 config.json 未配置 scene_areas");
      }
    } catch {
      toast.error("按项目区域同步剧组失败");
    }
  };

  const handleOpenBotConfig = useCallback(
    (botId: string) => {
      if (!roster?.bots.some((b) => b.role.id === botId)) {
        toast.warning("剧组状态尚未就绪，正在尝试重连 hc-host...");
        void refreshState();
        return;
      }
      setConfigBotId(botId);
    },
    [roster, refreshState],
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--hc-bg)] text-[var(--hc-text)]">
      {/* Full-Height Video-Style Left Navigation Sidebar */}
      {!focusStage && sidebarVisible && (
        <>
          <div style={{ width: sidebarWidth }} className="h-full shrink-0">
            <BotRosterSidebar
              roster={roster}
              project={project}
              workflow={workflow}
              pipelineJobs={pipelineJobs}
              activeBotId={activeBotId}
              activeStageTab={activeStageTab}
              onSelectBot={handleSelectBot}
              onSelectStageTab={setActiveStageTab}
              onConfigureBot={handleOpenBotConfig}
              onDeleteBot={handleDeleteBot}
              onOpenAddBuilder={() => setAddBuilderOpen(true)}
              onSwitchPreset={handleSwitchPreset}
              onCollapseSidebar={() => setSidebarVisible(false)}
            />
          </div>

          <div
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整侧栏宽度（双击复位）"
            onMouseDown={startResizeSidebar}
            onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_PX)}
            className="group relative w-[1px] shrink-0 cursor-col-resize bg-[var(--hc-border)] transition-colors hover:bg-[var(--hc-accent)]"
          >
            <div className="absolute -left-1 -right-1 inset-y-0" />
          </div>
        </>
      )}

      {/* Right Main Workspace Column (Aligned 52px Breadcrumb Bar + Split Panes + Status Footer) */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--hc-bg)]">
        <TopBar
          project={project}
          workflow={workflow}
          activeBot={activeBot}
          recentProjects={recentProjects}
          sidebarVisible={sidebarVisible}
          focusStage={focusStage}
          activeStageTab={activeStageTab}
          onToggleSidebar={() => {
            if (focusStage) {
              setFocusStage(false);
              setSidebarVisible(true);
            } else {
              setSidebarVisible((s) => !s);
            }
          }}
          onToggleFocusStage={() => setFocusStage((f) => !f)}
          onLoadProject={handleLoadProject}
          onOpenNewProject={() => setNewProjectOpen(true)}
          onOpenCommandPalette={() => setCommandOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        <div ref={bodyRef} className="relative flex min-h-0 flex-1 overflow-hidden">
          {!focusStage && (
            <>
              <div style={{ width: `${100 - stagePct}%` }} className="h-full min-w-[330px]">
                <BotConsolePane
                  activeBot={activeBot}
                  catalog={catalog}
                  events={activeEvents}
                  onConfigureActiveBot={() => handleOpenBotConfig(activeBotId)}
                  onQuickUpdateBotModel={handleQuickUpdateBotModel}
                  onSendPrompt={handleSendPrompt}
                  onAbort={handleAbort}
                  onFork={handleFork}
                  onSwitchBranch={handleSwitchBranch}
                  onTestGuardrail={handleTestGuardrail}
                />
              </div>

              <div
                role="separator"
                aria-orientation="vertical"
                title="拖拽调整画布宽度（双击复位）"
                onMouseDown={startResizeStage}
                onDoubleClick={() => setStagePct(DEFAULT_STAGE_PCT)}
                className="group relative w-[1px] shrink-0 cursor-col-resize bg-[var(--hc-border)] transition-colors hover:bg-[var(--hc-accent)]"
              >
                <div className="absolute -left-1 -right-1 inset-y-0" />
              </div>
            </>
          )}

          <div style={{ width: focusStage ? "100%" : `${stagePct}%` }} className="h-full min-w-[360px]">
            <StageCanvasPane
              project={project}
              workflow={workflow}
              activeBotId={activeBotId}
              recentProjects={recentProjects}
              activeTab={activeStageTab}
              focusStage={focusStage}
              pipelineJobs={pipelineJobs}
              pipelineCatalog={pipelineCatalog}
              onSelectBot={handleSelectBot}
              onConfigureBot={handleOpenBotConfig}
              onAbortBot={handleAbortBot}
              onUpdateConcurrency={handleUpdateConcurrency}
              onSwitchPreset={handleSwitchPreset}
              onSyncRosterAreas={handleSyncRosterAreas}
              onSelectStageTab={setActiveStageTab}
              onRefreshState={refreshState}
              onLoadProject={handleLoadProject}
              onOpenNewProject={() => setNewProjectOpen(true)}
              onRunAreaCheck={handleRunAreaCheck}
              onRunPipeline={handleRunPipeline}
              onKillPipelineJob={handleKillPipelineJob}
            />
          </div>
        </div>

        <StatusFooter
          project={project}
          roster={roster}
          hostInfo={hostInfo}
          hostOnline={hostOnline}
          onGateAction={handleGateAction}
          onReconnectHost={handleReconnectHost}
        />
      </div>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        bots={roster?.bots || []}
        recentProjects={recentProjects}
        pipelineCatalog={pipelineCatalog}
        projectExists={Boolean(project?.exists)}
        focusStage={focusStage}
        onSelectBot={handleSelectBot}
        onSelectStageTab={setActiveStageTab}
        onRunPipeline={(taskId) => {
          void handleRunPipeline(taskId);
        }}
        onLoadProject={(dir) => {
          void handleLoadProject(dir);
        }}
        onOpenNewProject={() => setNewProjectOpen(true)}
        onOpenAddBuilder={() => setAddBuilderOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onConfigureActiveBot={() => handleOpenBotConfig(activeBotId)}
        onForkActiveBot={() => {
          void handleFork();
        }}
        onToggleFocusStage={() => setFocusStage((f) => !f)}
        onTestGuardrail={(kind) => {
          void handleTestGuardrail(kind);
        }}
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        config={config}
        roster={roster}
        catalog={catalog}
        onSaveDefaults={handleSaveConfig}
        onApplyDefaultsToAll={handleApplyDefaultsToAll}
        onSaveProvider={handleSaveProvider}
        onDeleteProvider={handleDeleteProvider}
        onSaveBotConfig={handleSaveBotConfig}
        onResetBotConfig={handleResetBotConfig}
        onUpdateConcurrency={handleUpdateConcurrency}
      />

      <NewProjectDialog
        open={newProjectOpen}
        onOpenChange={setNewProjectOpen}
        onCreate={handleCreateProject}
      />

      <AddBuilderBotDialog
        open={addBuilderOpen}
        onOpenChange={setAddBuilderOpen}
        onAdd={handleAddBuilderBot}
      />

      <BotConfigDialog
        bot={configTargetBot}
        catalog={catalog}
        open={Boolean(configBotId)}
        onOpenChange={(open) => !open && setConfigBotId(null)}
        onSave={handleSaveBotConfig}
        onReset={handleResetBotConfig}
      />
    </div>
  );
}
