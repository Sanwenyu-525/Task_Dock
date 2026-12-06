//! 文件浏览的展示基元：容器拥有列表、游标及切换保护，这里只显示位置并派发方向。

import { ChevronLeft, ChevronRight } from "lucide-react";
import type { FileBrowseStep } from "./fileBrowseKeyboard";
import "./file-browse-controls.css";

interface FileBrowseButtonProps {
  direction: FileBrowseStep;
  label: string;
  disabled?: boolean;
  busy?: boolean;
  onStep: (direction: FileBrowseStep) => void;
  variant?: "rail" | "toolbar";
  className?: string;
}

export function FileBrowseButton({
  direction,
  label,
  disabled = false,
  busy = false,
  onStep,
  variant = "toolbar",
  className,
}: FileBrowseButtonProps) {
  const Icon = direction === -1 ? ChevronLeft : ChevronRight;
  const arrow = direction === -1 ? "←" : "→";
  const buttonClass = variant === "rail" ? "fw-preview-nav-btn" : "fw-icon-btn fw-file-browse-button";
  return (
    <button
      type="button"
      className={className ? `${buttonClass} ${className}` : buttonClass}
      aria-label={label}
      aria-busy={busy || undefined}
      data-tip={`${label}（${arrow}）`}
      disabled={disabled || busy}
      onClick={() => onStep(direction)}
    >
      <Icon size={variant === "rail" ? 20 : 14} aria-hidden="true" />
    </button>
  );
}

export function FileBrowsePosition({ label, className }: { label: string; className?: string }) {
  return (
    <span className={className ?? "fw-file-browse-position"} aria-live="polite" aria-atomic="true">
      {label}
    </span>
  );
}
