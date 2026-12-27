import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { BotDepartment, BotRuntimeStatus, PipelineTaskId } from "../types";

export type Locale = "zh" | "en";

const STORAGE_KEY = "hc.ui.lang";

const BOT_NAME_EN: Record<string, string> = {
  WRITER: "Screenwriter",
  DIRECTOR: "Director",
  ASM: "Assembly / DIT",
  LIGHT: "Lighting TD",
  CAMERA: "Cinematographer",
  SOUND: "Sound Designer",
  CRITIC: "Adversarial Critic",
  SHELL: "House Shell",
  EXTERIOR: "Facade & Roof",
  DOOR: "Doors & Windows",
  LAWN: "Lawn & Terrain",
  YARD: "Courtyard",
  HORIZON: "Horizon",
  BODY: "POV Body",
  LIVING: "Living Room",
  KITCHEN: "Kitchen",
  PROPS: "Set Props",
  TREES: "Trees",
  PLANTS: "Foliage",
  LIFE: "Ambient Life",
  BODYANIM: "Body Animation",
  VISION: "Optics & Eye",
  "BUILDER-A": "Builder A",
  "BUILDER-B": "Builder B",
  "BUILDER-C": "Builder C",
  "BUILDER-D": "Builder D",
};

const STATUS_LABEL: Record<BotRuntimeStatus, { zh: string; en: string }> = {
  idle: { zh: "待命", en: "Idle" },
  working: { zh: "运行中", en: "Working" },
  needs_input: { zh: "待确认", en: "Needs Input" },
  blocked: { zh: "已拦截", en: "Blocked" },
  done: { zh: "已验收", en: "Done" },
  error: { zh: "异常", en: "Error" },
};

const DEPT_LABEL: Record<BotDepartment, { zh: string; en: string }> = {
  development: { zh: "剧本开发", en: "Development" },
  direction: { zh: "导演 / 总装", en: "Direction & ASM" },
  house: { zh: "房屋与室内", en: "House & Interior" },
  garden: { zh: "花园与远景", en: "Garden & Vista" },
  character: { zh: "人物与视效", en: "Character & Optics" },
  post_qa: { zh: "声光与审片", en: "Post & Critic QA" },
};

const WAVE_LABEL_EN: Record<number, string> = {
  0: "Screenplay",
  1: "Direction & Layout",
  2: "Core Architecture",
  3: "Set Dressing & Audio",
  4: "Assembly & Critic QA",
  5: "HITL & Final Cut",
};

const PHASE_LABEL_EN: Record<number, string> = {
  0: "0 Env Doctor",
  1: "1 Greybox",
  2: "2 Zero-GPU QA",
  3: "3 Asset Freeze",
  4: "4 Batch Render",
  5: "5 Final Cut",
};

const PIPELINE_LABEL_EN: Record<PipelineTaskId, string> = {
  doctor: "Env Doctor",
  check_area: "Area QA Check",
  greybox: "Greybox Stills",
  greybox_previs: "Greybox Previs MP4",
  clash: "BVH Clash Check",
  audio_check: "Audio STFT QA",
  freeze: "Freeze Snapshot",
  batch_test: "Batch Smoke Test",
  batch_run: "Full EXR Render",
  develop: "Optical Develop",
  encode: "FFmpeg Final Cut",
};

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    // ignore
  }
  if (typeof navigator !== "undefined" && navigator.language) {
    return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
  }
  return "zh";
}

interface I18nContextValue {
  lang: Locale;
  setLang: (next: Locale) => void;
  toggleLang: () => void;
  L: (zh: string, en: string) => string;
  botDisplayName: (botId: string, zhName: string) => string;
  statusLabel: (status: BotRuntimeStatus) => string;
  deptLabel: (dept: BotDepartment) => string;
  waveLabel: (waveNum: number, zhLabel: string) => string;
  phaseLabel: (phaseIdx: number, zhLabel?: string) => string;
  pipelineLabel: (taskId: PipelineTaskId, zhLabel: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Locale>(detectInitialLocale);

  const setLang = useCallback((next: Locale) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => {
      const next: Locale = prev === "zh" ? "en" : "zh";
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
      document.title =
        lang === "zh" ? "无头影棚 · Headless Cinema Studio" : "Headless Cinema Studio";
    }
  }, [lang]);

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang,
      toggleLang,
      L: (zh, en) => (lang === "zh" ? zh : en),
      botDisplayName: (botId, zhName) =>
        lang === "zh" ? zhName : BOT_NAME_EN[botId.toUpperCase()] || zhName,
      statusLabel: (status) => STATUS_LABEL[status]?.[lang] || status,
      deptLabel: (dept) => DEPT_LABEL[dept]?.[lang] || dept,
      waveLabel: (waveNum, zhLabel) => (lang === "zh" ? zhLabel : WAVE_LABEL_EN[waveNum] || zhLabel),
      phaseLabel: (phaseIdx, zhLabel) =>
        lang === "zh" ? zhLabel || "0 环境自检" : PHASE_LABEL_EN[phaseIdx] || zhLabel || "0 Env Doctor",
      pipelineLabel: (taskId, zhLabel) =>
        lang === "zh" ? zhLabel : PIPELINE_LABEL_EN[taskId] || zhLabel,
    }),
    [lang, setLang, toggleLang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used inside I18nProvider");
  }
  return ctx;
}
