import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { BotRuntimeStatus } from "../types";
import { buildFileUrl } from "./api";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function fileUrl(relPath: string): string {
  return buildFileUrl(relPath);
}

export function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("zh-CN", { hour12: false });
}

export function fmtSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00.0";
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

export const STATUS_LABEL_ZH: Record<BotRuntimeStatus, string> = {
  idle: "待命",
  working: "运行中",
  needs_input: "待确认",
  blocked: "已拦截",
  done: "已验收",
  error: "异常",
};

export const STATUS_DOT_CLASS: Record<BotRuntimeStatus, string> = {
  idle: "bg-[var(--hc-dot-subtle)]",
  working: "bg-[var(--hc-accent)] shadow-[0_0_0_3px_var(--hc-accent-soft)] animate-pulse",
  needs_input: "bg-[var(--hc-warn)]",
  blocked: "bg-[var(--hc-fail)]",
  done: "bg-[var(--hc-ok)]",
  error: "bg-[var(--hc-fail)]",
};

export const CHECK_STATUS_ZH: Record<"PASS" | "WARN" | "FAIL" | "MISSING", string> = {
  PASS: "PASS",
  WARN: "WARN",
  FAIL: "FAIL",
  MISSING: "N/A",
};
