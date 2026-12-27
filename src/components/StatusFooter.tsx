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
 * Pi / OpenCode / tmux-style 26px Full-Width Monospace Status Bar:
 * Consolidates Phase progress, film spec, RTX GPU telemetry, q.py lock, HITL gates, cost, and hc-host health
 * cleanly along the bottom edge without cluttering the header or sidebar.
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
    <footer className="z-20 flex h-[26px] shrink-0 items-center justify-between gap-3 border-t border-[#232120] bg-[#121111] px-3 font-mono-code text-[10.5px] text-[#8a867f] select-none">
      {/* Left: Phase + Film Spec + GPU + q.py lock */}
      <div className="flex min-w-0 items-center gap-3 overflow-hidden">
        {/* Phase ticks + label */}
        <div className="flex shrink-0 items-center gap-1.5" title={L(`当前阶段：${currentPhaseLabel}`, `Current Phase: ${currentPhaseLabel}`)}>
          <div className="flex items-center gap-[3px]">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <span
                key={i}
                className={cn(
                  "h-[3px] w-2 rounded-[1px]",
                  i < phaseIdx
                    ? "bg-[#63b97f]"
                    : i === phaseIdx
                      ? "bg-[#d89b60]"
                      : "bg-[#2a2725]",
                )}
              />
            ))}
          </div>
          <span className="text-[#d6d3cd]">{currentPhaseLabel}</span>
        </div>

        {project?.exists && (
          <>
            <span className="hidden text-[#353230] md:inline">|</span>
            <span className="hidden shrink-0 text-[#9c9891] md:inline">
              {project.film.width}×{project.film.height} · {project.film.fps}fps · {project.film.frames}f
            </span>
          </>
        )}

        <span className="hidden text-[#353230] lg:inline">|</span>

        {/* GPU telemetry + micro bar */}
        <div className="hidden shrink-0 items-center gap-2 lg:flex">
          {gpu?.available ? (
            <>
              <span className="text-[#b8b4ad]">
                {gpu.name.replace("NVIDIA GeForce ", "")} {gpu.utilizationPct}% {gpu.tempC}°C
              </span>
              <span className="text-[#78746e]">
                {(gpu.vramUsedMb / 1024).toFixed(1)}/{(gpu.vramTotalMb / 1024).toFixed(0)}GB
              </span>
              <span className="h-[4px] w-9 overflow-hidden rounded-[1px] bg-[#242221]">
                <span
                  className="block h-full bg-[#d89b60] transition-all duration-500"
                  style={{ width: `${Math.max(3, vramPct)}%` }}
                />
              </span>
            </>
          ) : (
            <span className="text-[#6d6a65]">CPU fallback</span>
          )}
        </div>

        <span className="hidden text-[#353230] xl:inline">|</span>

        <span
          className={cn(
            "hidden shrink-0 xl:inline",
            project?.queue.gpuLocked
              ? "text-[#d49e54]"
              : project?.queue.cpuLocked
                ? "text-[#d89b60]"
                : "text-[#63b97f]",
          )}
        >
          {project?.queue.gpuLocked ? "q.py:GPU-LOCK" : project?.queue.cpuLocked ? "q.py:CPU-LOCK" : "q.py:idle"}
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
                  ? L("点击撤销 Phase 2 灰盒放行（删除 board/GREYBOX_APPROVED）", "Click to revoke Phase 2 greybox approval (remove board/GREYBOX_APPROVED)")
                  : L("审看动态灰盒预演后点击放行 Phase 3 建景（写入 board/GREYBOX_APPROVED）", "Approve Phase 2 greybox previs to unlock Phase 3 builders (write board/GREYBOX_APPROVED)")
              }
              className={cn(
                "rounded-[3px] border px-1.5 py-[1px] text-[10px] transition-colors cursor-pointer",
                greyboxApproved
                  ? "border-[#63b97f]/35 bg-[#63b97f]/10 text-[#77c991] hover:bg-[#63b97f]/20"
                  : "border-[#d89b60]/30 bg-[#d89b60]/[0.07] text-[#dfb16f] hover:border-[#d89b60]/60 hover:text-[#f2cfa0]",
              )}
            >
              {greyboxApproved ? "GREYBOX ✓" : "GREYBOX OK"}
            </button>

            <button
              type="button"
              onClick={() => onGateAction(approved ? "revoke_render" : "approve_render")}
              title={
                approved
                  ? L("点击撤销批渲放行（删除 render/APPROVED）", "Click to revoke render approval (remove render/APPROVED)")
                  : L("点击批准批渲放行（写入 render/APPROVED）", "Click to approve batch render (write render/APPROVED)")
              }
              className={cn(
                "rounded-[3px] border px-1.5 py-[1px] text-[10px] transition-colors cursor-pointer",
                approved
                  ? "border-[#63b97f]/35 bg-[#63b97f]/10 text-[#77c991] hover:bg-[#63b97f]/20"
                  : "border-[#2a2725] bg-[#161514] text-[#9c9891] hover:border-[#3d3936] hover:text-[#eceae6]",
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
                "rounded-[3px] border px-1.5 py-[1px] text-[10px] transition-colors cursor-pointer",
                stopped
                  ? "border-[#d66560]/50 bg-[#d66560]/20 text-[#ee908b] hover:bg-[#d66560]/30"
                  : "border-[#d66560]/25 bg-transparent text-[#c8726d] hover:bg-[#d66560]/12 hover:text-[#ee908b]",
              )}
            >
              {stopped ? "STOPPED" : "STOP"}
            </button>
          </div>
        )}

        <span className="text-[#353230]">|</span>

        <span title={L("本次会话累计 API 费用", "Session API Cost")} className="text-[#b8b4ad]">
          ${(roster?.totalCostUsd ?? 0).toFixed(4)}
        </span>

        <span className="text-[#353230]">|</span>

        {hostOnline && hostInfo ? (
          <span
            className="inline-flex items-center gap-1.5 text-[#8a867f]"
            title={`hc-host PID ${hostInfo.pid} · 127.0.0.1:${hostInfo.port}`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[#63b97f]" />
            <span>hc-host:{hostInfo.port}</span>
          </span>
        ) : (
          <button
            type="button"
            onClick={onReconnectHost}
            className="inline-flex items-center gap-1 text-[#e07d78] hover:underline cursor-pointer"
          >
            <RefreshCw className="h-2.5 w-2.5" />
            <span>offline</span>
          </button>
        )}
      </div>
    </footer>
  );
}
