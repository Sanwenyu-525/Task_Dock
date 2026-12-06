//! 预览和文本编辑共用的 A-/字号/A+；字号状态仍由各自内容容器拥有。

import { useLocale } from "../../hooks/useLocale";
import { TEXT_FONT_MAX, TEXT_FONT_MIN, type TextFontStep } from "./textFontSize";
import "./text-font-size-control.css";

interface Props {
  value: number | null;
  onStep: (direction: TextFontStep) => void;
  disabled?: boolean;
  /** 鼠标调节时保留文本编辑焦点；不影响 Tab/Enter/Space 操作控件。 */
  preserveFocus?: boolean;
  className?: string;
}

export default function TextFontSizeControl({ value, onStep, disabled = false, preserveFocus = false, className }: Props) {
  const { t } = useLocale();
  const unavailable = disabled || value === null;
  return (
    <div className={`fw-text-font-size-control${className ? ` ${className}` : ""}`}>
      <button type="button" className="fw-icon-btn"
        aria-label={t("fw.preview.fontSmaller")} data-tip={t("fw.preview.fontSmaller")}
        disabled={unavailable || value <= TEXT_FONT_MIN}
        onMouseDown={preserveFocus ? (event) => event.preventDefault() : undefined}
        onClick={() => onStep(-1)}>
        <span className="fw-preview-font-btn fw-text-font-size-label" aria-hidden="true">A-</span>
      </button>
      <span className="fw-preview-font-value fw-text-font-size-value" aria-hidden="true">{value ?? "–"}</span>
      <button type="button" className="fw-icon-btn"
        aria-label={t("fw.preview.fontLarger")} data-tip={t("fw.preview.fontLarger")}
        disabled={unavailable || value >= TEXT_FONT_MAX}
        onMouseDown={preserveFocus ? (event) => event.preventDefault() : undefined}
        onClick={() => onStep(1)}>
        <span className="fw-preview-font-btn fw-text-font-size-label" aria-hidden="true">A+</span>
      </button>
    </div>
  );
}
