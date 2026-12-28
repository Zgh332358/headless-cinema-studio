import { FolderOpen, FolderPlus } from "lucide-react";
import { useState } from "react";
import { isTauriDesktop, pickLocalDirectory } from "../lib/api";
import { Button, ModalDialog } from "./ui/primitives";

export interface NewProjectPayload {
  targetDir: string;
  frames: number;
  fps: number;
  sceneAreas: string[];
  initVenv: boolean;
}

interface NewProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (payload: NewProjectPayload) => Promise<boolean>;
}

const AREA_PRESETS = [
  {
    label: "默认庭院 7 区",
    areas: "LIGHT, SHELL, EXTERIOR, DOOR, LIVING, LAWN, TREES_YARD",
  },
  {
    label: "天台城市 4 区",
    areas: "LIGHT, STAIRWELL, ROOF, SKYLINE",
  },
  {
    label: "极简室内 3 区",
    areas: "LIGHT, ROOM, PROPS",
  },
];

export function NewProjectDialog({ open, onOpenChange, onCreate }: NewProjectDialogProps) {
  const [targetDir, setTargetDir] = useState("");
  const [frames, setFrames] = useState("450");
  const [fps, setFps] = useState("30");
  const [areasText, setAreasText] = useState(AREA_PRESETS[0].areas);
  const [initVenv, setInitVenv] = useState(false);
  const [creating, setCreating] = useState(false);

  const inputCls =
    "w-full rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2.5 py-1.5 font-mono-code text-xs text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:border-[var(--hc-accent)] focus:outline-none";

  const handleBrowse = async () => {
    const picked = await pickLocalDirectory("选择新项目空目录");
    if (picked) setTargetDir(picked);
  };

  const handleSubmit = async () => {
    if (!targetDir.trim()) return;
    setCreating(true);
    try {
      const parsedFrames = Math.max(1, Number.parseInt(frames, 10) || 450);
      const parsedFps = Math.max(1, Number.parseInt(fps, 10) || 30);
      const sceneAreas = areasText
        .split(/[,，\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const ok = await onCreate({
        targetDir: targetDir.trim(),
        frames: parsedFrames,
        fps: parsedFps,
        sceneAreas,
        initVenv,
      });
      if (ok) {
        setTargetDir("");
        onOpenChange(false);
      }
    } finally {
      setCreating(false);
    }
  };

  const durationSec = (
    (Math.max(1, Number.parseInt(frames, 10) || 450) / Math.max(1, Number.parseInt(fps, 10) || 30))
  ).toFixed(1);

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title="从内置开源模板新建项目"
      description="从自包含 resources/packs/blender-pov/template 一键生成全套脚本、契约与工作目录并自动切换。"
    >
      <div className="space-y-3.5">
        <label className="block space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
          <span className="font-medium text-[var(--hc-text)]">新项目目录路径（必须为空目录或不存在的新路径）</span>
          <div className="flex gap-1.5">
            <input
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
              placeholder="例如 D:\films\rooftop-sunset-01"
              spellCheck={false}
              className={inputCls}
            />
            {isTauriDesktop() && (
              <Button size="sm" onClick={handleBrowse}>
                <FolderOpen className="h-3.5 w-3.5" />
                浏览
              </Button>
            )}
          </div>
        </label>

        <div className="grid grid-cols-3 gap-2.5">
          <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
            <span className="font-medium text-[var(--hc-text)]">总帧数（frames）</span>
            <input
              type="number"
              min="1"
              value={frames}
              onChange={(e) => setFrames(e.target.value)}
              className={inputCls}
            />
          </label>
          <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
            <span className="font-medium text-[var(--hc-text)]">帧率（FPS）</span>
            <input
              type="number"
              min="1"
              value={fps}
              onChange={(e) => setFps(e.target.value)}
              className={inputCls}
            />
          </label>
          <div className="flex flex-col justify-end rounded-[8px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-2.5 py-1.5">
            <span className="font-mono-code text-[10px] text-[var(--hc-text-3)]">Duration</span>
            <span className="font-mono-code text-xs font-semibold text-[var(--hc-ok-text)]">{durationSec}s</span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11.5px] font-medium text-[var(--hc-text)]">场景分区列表（逗号分隔）</span>
            <div className="flex flex-wrap gap-1">
              {AREA_PRESETS.map((p) => (
                <Button key={p.label} size="xs" onClick={() => setAreasText(p.areas)}>
                  {p.label}
                </Button>
              ))}
            </div>
          </div>
          <input
            value={areasText}
            onChange={(e) => setAreasText(e.target.value)}
            placeholder="STAIRWELL, ROOF, SKYLINE"
            spellCheck={false}
            className={inputCls}
          />
        </div>

        <label className="flex items-center gap-2 rounded-[9px] border border-[var(--hc-border)] bg-[var(--hc-tray)] px-3 py-2 text-xs text-[var(--hc-text-2)] cursor-pointer">
          <input
            type="checkbox"
            checked={initVenv}
            onChange={(e) => setInitVenv(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--hc-accent)]"
          />
          <span>同时初始化 Python 虚拟环境并安装依赖（优先使用 uv，无 uv 自动回退 python -m venv）</span>
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={creating || !targetDir.trim()}
            onClick={handleSubmit}
          >
            <FolderPlus className="h-3.5 w-3.5" />
            {creating ? "生成中..." : "创建并打开"}
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}
