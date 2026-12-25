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
 * OpenCode / Pi Architectural Button:
 * - Tight 4px corners, matte tactile surfaces, zero glass gradients or neon glow.
 * - High-contrast warm ivory primary CTA (#eceae6 on #111010) for clear visual anchor.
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
      "bg-[#eceae6] text-[#111010] hover:bg-[#ffffff] font-medium border border-[#eceae6]",
    accent:
      "bg-[#d89b60]/12 text-[#e4b584] hover:bg-[#d89b60]/20 font-medium border border-[#d89b60]/35",
    secondary:
      "bg-[#171615] text-[#d6d3cd] hover:bg-[#211f1e] hover:text-[#eceae6] border border-[#2a2725]",
    ghost:
      "bg-transparent text-[#9c9891] hover:text-[#eceae6] hover:bg-[#1a1918] border border-transparent",
    danger:
      "bg-[#d66560]/10 text-[#e07d78] hover:bg-[#d66560]/18 border border-[#d66560]/30",
    success:
      "bg-[#63b97f]/10 text-[#77c991] hover:bg-[#63b97f]/18 border border-[#63b97f]/30",
  };
  const sizes: Record<ButtonSize, string> = {
    xs: "h-6 px-2 text-[11px] rounded-[4px] gap-1",
    sm: "h-7 px-2.5 text-[12px] rounded-[4px] gap-1.5",
    md: "h-8 px-3.5 text-[12px] rounded-[5px] gap-1.5",
    icon: "h-7 w-7 rounded-[4px] p-0 justify-center",
  };
  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center whitespace-nowrap transition-colors duration-100 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d89b60]/60 disabled:opacity-35 disabled:cursor-not-allowed",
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
    default: "bg-[#181716] text-[#9c9891] border-[#292625]",
    ok: "bg-[#63b97f]/10 text-[#77c991] border-[#63b97f]/25",
    warn: "bg-[#d49e54]/10 text-[#dfb16f] border-[#d49e54]/25",
    fail: "bg-[#d66560]/10 text-[#e07d78] border-[#d66560]/25",
    info: "bg-[#1c1b1a] text-[#dcd9d3] border-[#33302d]",
    accent: "bg-[#d89b60]/12 text-[#e4b584] border-[#d89b60]/28",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium leading-none tracking-tight",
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
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[3px] border border-[#2d2a28] bg-[#161514] px-1 font-mono-code text-[10px] leading-none text-[#8a867f]",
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
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content
          className={cn(
            "fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[92vw] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[8px] border border-[#2d2a28] bg-[#141312] p-5 shadow-[0_24px_64px_rgba(0,0,0,0.75)] focus:outline-none",
            maxWidth,
          )}
        >
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[#232120] pb-3">
            <div>
              <Dialog.Title className="text-[14px] font-semibold tracking-tight text-[#eceae6]">
                {title}
              </Dialog.Title>
              {description && (
                <Dialog.Description className="mt-1 text-[11.5px] leading-relaxed text-[#8b8780]">
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="关闭" className="h-6 w-6">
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
