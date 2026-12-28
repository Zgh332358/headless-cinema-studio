import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";

type ButtonVariant = "primary" | "accent" | "secondary" | "ghost" | "danger" | "success";
type ButtonSize = "xs" | "sm" | "md" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

/**
 * Calibrated Concentric Studio Button:
 * - Harmonized 8px/7px radii, crisp 1px hairline borders, whisper optical elevation.
 * - High-contrast ink primary CTA (#111113 in Light / #f3f3f5 in Dark).
 */
export function Button({
  className,
  variant = "secondary",
  size = "sm",
  type = "button",
  ...props
}: ButtonProps) {
  const variants: Record<ButtonVariant, string> = {
    primary:
      "bg-[var(--hc-text)] text-[var(--hc-ink-inv)] hover:opacity-90 font-medium border border-transparent shadow-[0_1px_2px_rgba(17,17,19,0.12)]",
    accent:
      "bg-[var(--hc-accent-soft)] text-[var(--hc-accent-text)] hover:bg-[var(--hc-accent)]/18 font-medium border border-[var(--hc-accent-border)]",
    secondary:
      "bg-[var(--hc-surface)] text-[var(--hc-text)] hover:bg-[var(--hc-hover)] border border-[var(--hc-border-strong)] shadow-[0_1px_2px_rgba(17,17,19,0.03)]",
    ghost:
      "bg-transparent text-[var(--hc-text-2)] hover:text-[var(--hc-text)] hover:bg-[var(--hc-hover)] border border-transparent",
    danger:
      "bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)] hover:opacity-90 border border-[var(--hc-fail-border)]",
    success:
      "bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)] hover:opacity-90 border border-[var(--hc-ok-border)]",
  };
  const sizes: Record<ButtonSize, string> = {
    xs: "h-6 px-2.5 text-[11px] rounded-[7px] gap-1",
    sm: "h-7 px-3 text-[12px] rounded-[8px] gap-1.5",
    md: "h-8 px-3.5 text-[12.5px] rounded-[8px] gap-1.5",
    icon: "h-7 w-7 rounded-[7px] p-0 justify-center",
  };
  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center whitespace-nowrap transition-all duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--hc-accent)]/35 disabled:opacity-35 disabled:cursor-not-allowed",
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    />
  );
}

type BadgeVariant = "default" | "ok" | "warn" | "fail" | "info" | "accent";

export function Badge({
  className,
  variant = "default",
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { variant?: BadgeVariant }) {
  const styles: Record<BadgeVariant, string> = {
    default: "bg-[var(--hc-tray)] text-[var(--hc-text-2)] border-[var(--hc-border)]",
    ok: "bg-[var(--hc-ok-soft)] text-[var(--hc-ok-text)] border-[var(--hc-ok-border)]",
    warn: "bg-[var(--hc-warn-soft)] text-[var(--hc-warn-text)] border-[var(--hc-warn-border)]",
    fail: "bg-[var(--hc-fail-soft)] text-[var(--hc-fail-text)] border-[var(--hc-fail-border)]",
    info: "bg-[var(--hc-info-soft)] text-[var(--hc-info)] border-[var(--hc-info)]/20",
    accent: "bg-[var(--hc-accent-soft)] text-[var(--hc-accent-text)] border-[var(--hc-accent-border)]",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-[6px] border px-2 py-[3px] text-[10.5px] font-medium leading-none tracking-tight",
        styles[variant],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border border-[var(--hc-border-strong)] bg-[var(--hc-tray)] px-1.5 font-mono-code text-[10px] leading-none text-[var(--hc-text-2)]",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function ModalDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  maxWidth = "max-w-xl",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  maxWidth?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[2px]" />
        <Dialog.Content
          className={cn(
            "fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[92vw] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[16px] border border-[var(--hc-border-strong)] bg-[var(--hc-surface)] p-5 shadow-[var(--hc-popover-shadow)] focus:outline-none",
            maxWidth,
          )}
        >
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--hc-border)] pb-3.5">
            <div>
              <Dialog.Title className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--hc-text)]">
                {title}
              </Dialog.Title>
              {description && (
                <Dialog.Description className="mt-1 text-[12px] leading-relaxed text-[var(--hc-text-2)]">
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="关闭" className="h-7 w-7">
                <X className="h-3.5 w-3.5" />
              </Button>
            </Dialog.Close>
          </div>
          <div className="mt-4 min-h-0 flex-1 overflow-y-auto pr-1">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
