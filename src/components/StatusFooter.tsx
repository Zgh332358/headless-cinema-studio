import { RefreshCw } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";
import type { HostInfo, ProjectSnapshot, RosterSummary } from "../types";

interface StatusFooterProps {
  project: ProjectSnapshot | null;
  roster: RosterSummary | null;
  hostInfo: HostInfo | null;
  hostOnline: boolean;
  onGateAction: (
    action: "approve_greybox" | "revoke_greybox" | "approve_render" | "revoke_render" | "stop_render" | "clear_stop",
  ) => Promise<void>;
  onReconnectHost: () => Promise<void>;
}

/**
 * Calm 28px Studio Telemetry & HITL Gate Footer:
 * Harmonized with the video's clean neutral surface and crisp 1px hairlines.
 */
export function StatusFooter({
  project,
  roster,
  hostInfo,
  hostOnline,
  onGateAction,
  onReconnectHost,
}: StatusFooterProps) {
  const { L, phaseLabel } = useI18n();
  const phaseIdx = project?.phase.current ?? 0;
  const currentPhaseLabel = phaseLabel(phaseIdx, project?.phase.labels[phaseIdx]);
  const gpu = project?.gpu;
  const vramPct =
    gpu && gpu.vramTotalMb > 0 ? Math.min(100, Math.round((gpu.vramUsedMb / gpu.vramTotalMb) * 100)) : 0;
  const greyboxApproved = Boolean(project?.phase.greyboxApproved);
  const approved = Boolean(project?.render.approved);
  const stopped = Boolean(project?.render.stopped);

  return (
    <footer className="z-20 flex h-[28px] shrink-0 items-center justify-between gap-3 border-t border-[var(--hc-border)] bg-[var(--hc-sidebar)] px-4 font-mono-code text-[10.5px] text-[var(--hc-text-3)] select-none">
      {/* Left: Phase + Film Spec + GPU + q.py lock */}
      <div className="flex min-w-0 items-center gap-3 overflow-hidden">
        <div
          className="flex shrink-0 items-center gap-1.5"
          title={L(`当前阶段：${currentPhaseLabel}`, `Current Phase: ${currentPhaseLabel}`)}
        >
          <div className="flex items-center gap-[3px]">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <span
                key={i}
                className={cn(
                  "h-[4px] w-2 rounded-full",
                  i < phaseIdx
                    ? "bg-[var(--hc-ok)]"
                    : i === phaseIdx
                      ? "bg-[var(--hc-text-2)]"
                      : "bg-[var(--hc-dot-idle)]",
                )}
              />
            ))}
          </div>
          <span className="font-medium text-[var(--hc-text-2)]">{currentPhaseLabel}</span>
        </div>

        {project?.exists && (
          <>
            <span className="hidden text-[var(--hc-border-strong)] md:inline">|</span>
            <span className="hidden shrink-0 text-[var(--hc-text-2)] md:inline">
              {project.film.width}×{project.film.height} · {project.film.fps}fps · {project.film.frames}f
            </span>
          </>
        )}

        <span className="hidden text-[var(--hc-border-strong)] lg:inline">|</span>

        <div className="hidden shrink-0 items-center gap-2 lg:flex">
          {gpu?.available ? (
            <>
              <span className="text-[var(--hc-text-2)]">
                {gpu.name.replace("NVIDIA GeForce ", "")} {gpu.utilizationPct}% {gpu.tempC}°C
              </span>
              <span>
                {(gpu.vramUsedMb / 1024).toFixed(1)}/{(gpu.vramTotalMb / 1024).toFixed(0)}GB
              </span>
              <span className="h-[4px] w-10 overflow-hidden rounded-full bg-[var(--hc-dot-idle)]">
                <span
                  className="block h-full rounded-full bg-[var(--hc-accent)] transition-all duration-500"
                  style={{ width: `${Math.max(4, vramPct)}%` }}
                />
              </span>
            </>
          ) : (
            <span>CPU fallback</span>
          )}
        </div>

        <span className="hidden text-[var(--hc-border-strong)] xl:inline">|</span>

        <span
          className={cn(
            "hidden shrink-0 xl:inline",
            project?.queue.gpuLocked
              ? "text-[var(--hc-warn-text)]"
              : project?.queue.cpuLocked
                ? "text-[var(--hc-accent-text)]"
                : "text-[var(--hc-ok-text)]",
          )}
        >
          {project?.queue.gpuLocked
            ? "q.py:GPU-LOCK"
            : project?.queue.cpuLocked
              ? "q.py:CPU-LOCK"
              : "q.py:idle"}
        </span>
      </div>

      {/* Right: HITL render gates + total cost + hc-host status */}
      <div className="flex shrink-0 items-center gap-3">
        {project?.exists && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onGateAction(greyboxApproved ? "revoke_greybox" : "approve_greybox")}
              title={
                greyboxApproved
                  ? L("点击撤销 Phase 2 灰盒放行（删除 board/GREYBOX_APPROVED）", "Click to revoke Phase 2 greybox approval")
                  : L("审看动态灰盒预演后点击放行 Phase 3 建景（写入 board/GREYBOX_APPROVED）", "Approve Phase 2 greybox previs")
              }
              className={cn(
                "rounded-[5px] border px-1.5 py-[1px] text-[10px] font-medium transition-colors cursor-pointer",
                greyboxApproved
                  ? "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]"
                  : "border-[var(--hc-border-strong)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] hover:text-[var(--hc-text)]",
              )}
            >
              {greyboxApproved ? "GREYBOX ✓" : "GREYBOX OK"}
            </button>

            <button
              type="button"
              onClick={() => onGateAction(approved ? "revoke_render" : "approve_render")}
              title={
                approved
                  ? L("点击撤销批渲放行（删除 render/APPROVED）", "Click to revoke render approval")
                  : L("点击批准批渲放行（写入 render/APPROVED）", "Click to approve batch render")
              }
              className={cn(
                "rounded-[5px] border px-1.5 py-[1px] text-[10px] font-medium transition-colors cursor-pointer",
                approved
                  ? "border-[var(--hc-ok-border)] bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)]"
                  : "border-[var(--hc-border-strong)] bg-[var(--hc-surface)] text-[var(--hc-text-2)] hover:text-[var(--hc-text)]",
              )}
            >
              {approved ? "APPROVED ✓" : "APPROVE"}
            </button>

            <button
              type="button"
              onClick={() => onGateAction(stopped ? "clear_stop" : "stop_render")}
              title={
                stopped
                  ? L("点击解除 render/STOP 急停信号", "Click to clear render/STOP signal")
                  : L("点击写入 render/STOP 安全急停", "Click to write render/STOP graceful halt")
              }
              className={cn(
                "rounded-[5px] border px-1.5 py-[1px] text-[10px] font-medium transition-colors cursor-pointer",
                stopped
                  ? "border-[var(--hc-fail-border)] bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)]"
                  : "border-[var(--hc-fail-border)] bg-transparent text-[var(--hc-fail-text)] hover:bg-[var(--hc-fail-soft)]",
              )}
            >
              {stopped ? "STOPPED" : "STOP"}
            </button>
          </div>
        )}

        <span className="text-[var(--hc-border-strong)]">|</span>

        <span title={L("本次会话累计 API 费用", "Session API Cost")} className="tabular-nums text-[var(--hc-text-2)]">
          ${(roster?.totalCostUsd ?? 0).toFixed(4)}
        </span>

        <span className="text-[var(--hc-border-strong)]">|</span>

        {hostOnline && hostInfo ? (
          <span
            className="inline-flex items-center gap-1.5 text-[var(--hc-text-2)]"
            title={`hc-host PID ${hostInfo.pid} · 127.0.0.1:${hostInfo.port}`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--hc-ok)]" />
            <span>hc-host:{hostInfo.port}</span>
          </span>
        ) : (
          <button
            type="button"
            onClick={onReconnectHost}
            className="inline-flex items-center gap-1 text-[var(--hc-fail-text)] hover:underline cursor-pointer"
          >
            <RefreshCw className="h-2.5 w-2.5" />
            <span>offline</span>
          </button>
        )}
      </div>
    </footer>
  );
}
