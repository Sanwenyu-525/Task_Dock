//! 数值输入：原生 number 输入（去系统外观）+ 自绘步进按钮。
//!
//! 保留 `<input type="number">` 本身，因此上下键、滚轮、表单校验与
//! 既有自动化测试的取值方式都不变；只把系统箭头与焦点样式换成本主题的。
//!
//! 外观（docs/ui-themes/26 §11 选型）：
//! - `default`：沿用既有 `.ui-number` 表面，不改变存量调用；
//! - `pill`（B 柔底胶囊）：44px 全圆角胶囊、柔底无描边、圆形描边步进键；
//! - `island`（C 浮岛计数）：68px 浮岛卡、可选顶部小标题 `caption` + 大号数值、40px 磁贴按钮。

import { useEffect, useState, type ReactNode } from "react";
import { Minus, Plus } from "lucide-react";

export type NumberInputAppearance = "default" | "pill" | "island";

export interface NumberInputProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  id?: string;
  className?: string;
  inputClassName?: string;
  ariaLabel?: string;
  size?: "sm" | "md";
  suffix?: ReactNode;
  /** 显示步进按钮 */
  showSteppers?: boolean;
  appearance?: NumberInputAppearance;
  /** 仅 island：数值上方的小标题（如「并发上限」）。 */
  caption?: ReactNode;
}

export default function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled = false,
  id,
  className,
  inputClassName,
  ariaLabel,
  size = "md",
  suffix,
  showSteppers = true,
  appearance = "default",
  caption,
}: NumberInputProps) {
  const [text, setText] = useState(String(value));

  useEffect(() => {
    setText(String(value));
  }, [value]);

  function clamp(n: number) {
    let out = n;
    if (min !== undefined && out < min) out = min;
    if (max !== undefined && out > max) out = max;
    return out;
  }

  function bump(delta: number) {
    if (disabled) return;
    onChange(clamp(value + delta * step));
  }

  const appearanceClass =
    appearance === "pill" ? " ui-number--pill" : appearance === "island" ? " ui-number--island" : "";
  const rootClass = `ui-number size-${size}${appearanceClass} ${disabled ? "is-disabled" : ""} ${className ?? ""}`;
  const stepIconSize = appearance === "island" ? 16 : 11;

  const inputEl = (
    <input
      type="number"
      id={id}
      className={`ui-number-input ${inputClassName ?? ""}`}
      value={text}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        if (raw === "") return;
        const n = Number(raw);
        if (Number.isNaN(n)) return;
        onChange(n);
      }}
      onBlur={() => setText(String(clamp(value)))}
    />
  );

  /* ── C 浮岛计数：小标题 + 大号数值 + 40px 磁贴按钮 ── */
  if (appearance === "island") {
    return (
      <div className={rootClass}>
        <span className="ui-number-main">
          {caption ? <span className="ui-number-caption">{caption}</span> : null}
          <span className="ui-number-value">
            {inputEl}
            {suffix ? <span className="ui-number-suffix">{suffix}</span> : null}
          </span>
        </span>
        {showSteppers && (
          <span className="ui-number-buttons">
            <button
              type="button"
              className="ui-number-step is-minus"
              aria-label="减少"
              tabIndex={-1}
              disabled={disabled || (min !== undefined && value <= min)}
              onClick={() => bump(-1)}
            >
              <Minus size={stepIconSize} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ui-number-step is-plus"
              aria-label="增加"
              tabIndex={-1}
              disabled={disabled || (max !== undefined && value >= max)}
              onClick={() => bump(1)}
            >
              <Plus size={stepIconSize} aria-hidden="true" />
            </button>
          </span>
        )}
      </div>
    );
  }

  return (
    <div className={rootClass}>
      {showSteppers && (
        <button
          type="button"
          className="ui-number-step"
          aria-label="减少"
          tabIndex={-1}
          disabled={disabled || (min !== undefined && value <= min)}
          onClick={() => bump(-1)}
        >
          <Minus size={stepIconSize} aria-hidden="true" />
        </button>
      )}
      {inputEl}
      {showSteppers && (
        <button
          type="button"
          className="ui-number-step"
          aria-label="增加"
          tabIndex={-1}
          disabled={disabled || (max !== undefined && value >= max)}
          onClick={() => bump(1)}
        >
          <Plus size={stepIconSize} aria-hidden="true" />
        </button>
      )}
      {suffix ? <span className="ui-number-suffix">{suffix}</span> : null}
    </div>
  );
}