import { Plus } from "lucide-react";
import { useState } from "react";
import { Button, ModalDialog } from "./ui/primitives";

export interface AddBuilderPayload {
  id: string;
  name: string;
  areas: string[];
  budgetUsd: number;
  accent: string;
  description: string;
}

interface AddBuilderBotDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (payload: AddBuilderPayload) => Promise<boolean>;
}

const ACCENTS = ["#d89b60", "#63b97f", "#8a9ab5", "#b88ec4", "#d66560", "#a69f95"];

export function AddBuilderBotDialog({ open, onOpenChange, onAdd }: AddBuilderBotDialogProps) {
  const [id, setId] = useState("BUILDER-D");
  const [name, setName] = useState("建景 D 组");
  const [areasText, setAreasText] = useState("ROOF, SKYLINE");
  const [budgetUsd, setBudgetUsd] = useState("0.35");
  const [accent, setAccent] = useState(ACCENTS[0]);
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);

  const inputCls =
    "w-full rounded-[8px] border border-[var(--hc-border-strong)] bg-[var(--hc-input-bg)] px-2.5 py-1.5 font-mono-code text-xs text-[var(--hc-text)] placeholder:text-[var(--hc-text-3)] focus:border-[var(--hc-accent)] focus:outline-none";

  const handleSubmit = async () => {
    const areas = areasText
      .split(/[,，\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (!id.trim() || areas.length === 0) return;
    setSaving(true);
    try {
      const ok = await onAdd({
        id: id.trim().toUpperCase(),
        name: name.trim() || id.trim().toUpperCase(),
        areas,
        budgetUsd: Math.max(0.05, Number.parseFloat(budgetUsd) || 0.35),
        accent,
        description: description.trim(),
      });
      if (ok) {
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
      title="新增自定义建景 Bot"
      description="自动绑定 hc-zone-builder 角色约束、对应区域的写路径白名单与零 GPU 体检门禁，并持久化到 SQLite。"
    >
      <div className="space-y-3.5">
        <div className="grid grid-cols-2 gap-2.5">
          <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
            <span className="font-medium text-[var(--hc-text)]">Bot ID（唯一标识）</span>
            <input
              value={id}
              onChange={(e) => setId(e.target.value.toUpperCase())}
              placeholder="BUILDER-D"
              spellCheck={false}
              className={inputCls}
            />
          </label>
          <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
            <span className="font-medium text-[var(--hc-text)]">显示名称</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="建景 D 组"
              className={inputCls}
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
            <span className="font-medium text-[var(--hc-text)]">负责场景区域（逗号分隔）</span>
            <input
              value={areasText}
              onChange={(e) => setAreasText(e.target.value)}
              placeholder="ROOF, SKYLINE"
              spellCheck={false}
              className={inputCls}
            />
          </label>
          <label className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
            <span className="font-medium text-[var(--hc-text)]">预算熔断上限（USD）</span>
            <input
              type="number"
              step="0.05"
              min="0.05"
              value={budgetUsd}
              onChange={(e) => setBudgetUsd(e.target.value)}
              className={inputCls}
            />
          </label>
        </div>

        <div className="space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
          <span className="font-medium text-[var(--hc-text)]">标记色</span>
          <div className="flex items-center gap-2 pt-0.5">
            {ACCENTS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setAccent(c)}
                className="h-5 w-5 rounded-[6px] border-2 transition-transform cursor-pointer"
                style={{
                  backgroundColor: c,
                  borderColor: accent === c ? "var(--hc-text)" : "transparent",
                  transform: accent === c ? "scale(1.1)" : "scale(1)",
                }}
                aria-label={`选择颜色 ${c}`}
              />
            ))}
          </div>
        </div>

        <label className="block space-y-1 text-[11.5px] text-[var(--hc-text-2)]">
          <span className="font-medium text-[var(--hc-text)]">职责简介（可选）</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="例如：天台空调外机、栏杆护栏与远景天际线剪影"
            className={inputCls}
          />
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" size="md" disabled={saving || !id.trim() || !areasText.trim()} onClick={handleSubmit}>
            <Plus className="h-3.5 w-3.5" />
            {saving ? "添加中..." : "创建建景 Bot"}
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}
