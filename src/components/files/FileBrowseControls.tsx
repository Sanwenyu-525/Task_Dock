//! 文件浏览的展示基元：容器拥有列表、游标及切换保护，这里只显示位置并派发方向。

import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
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
  const buttonClass = variant === "rail"
    ? "fw-file-browse-nav-btn fw-preview-nav-btn"
    : "fw-icon-btn fw-file-browse-button";
  return (
    <button
      type="button"
      className={className ? `${buttonClass} ${className}` : buttonClass}
      aria-label={label}
      aria-busy={busy || undefined}
      data-tip={`${label}（${arrow}）`}
      data-tip-skip={disabled || busy ? "1" : undefined}
      disabled={disabled || busy}
      onClick={() => onStep(direction)}
    >
      <Icon size={variant === "rail" ? 20 : 14} aria-hidden="true" />
    </button>
  );
}

interface FileBrowseStageProps {
  children: ReactNode;
  navigable: boolean;
  previousLabel: string;
  nextLabel: string;
  previousDisabled?: boolean;
  nextDisabled?: boolean;
  busy?: boolean;
  onStep: (direction: FileBrowseStep) => void;
  className?: string;
  railClassName?: string;
}

/** 两侧轨道独立占位，正文的滚动、工具栏与键盘归属继续由调用方负责。 */
export function FileBrowseStage({
  children,
  navigable,
  previousLabel,
  nextLabel,
  previousDisabled,
  nextDisabled,
  busy,
  onStep,
  className,
  railClassName,
}: FileBrowseStageProps) {
  const shellClass = `fw-file-browse-stage${navigable ? " is-navigable" : ""}${className ? ` ${className}` : ""}`;
  const railClass = `fw-file-browse-rail${railClassName ? ` ${railClassName}` : ""}`;
  return (
    <div className={shellClass}>
      {navigable ? (
        <div className={`${railClass} is-left`}>
          <FileBrowseButton direction={-1} label={previousLabel} variant="rail"
            disabled={previousDisabled} busy={busy} onStep={onStep} />
        </div>
      ) : null}
      {children}
      {navigable ? (
        <div className={`${railClass} is-right`}>
          <FileBrowseButton direction={1} label={nextLabel} variant="rail"
            disabled={nextDisabled} busy={busy} onStep={onStep} />
        </div>
      ) : null}
    </div>
  );
}

export function FileBrowsePosition({ label, fileName, className }: { label: string; fileName?: string; className?: string }) {
  return (
    <span className={className ?? "fw-file-browse-position"} aria-live="polite" aria-atomic="true">
      {fileName && <span className="sr-only">{fileName} · </span>}{label}
    </span>
  );
}
