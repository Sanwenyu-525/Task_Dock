//! 日期时间选择器变体共用逻辑：触发器外观与取值状态机。
//!
//! 取值契约与 DateTimePicker 一致（`YYYY-MM-DDTHH:mm` 本地值）：
//! - 只有用户真的改了才回调 onChange（值未变不回调）；
//! - 换日期保留时分，改时间保留日期；清空提交空串并触发 onClear；
//! - 切月、开关浮层不产生数据变更。

import { useEffect, useRef, useState, type RefObject } from "react";
import { CalendarDays, X } from "lucide-react";
import {
  formatLocalDisplay,
  formatLocalInput,
  nowLocal,
  pad,
  parseLocalInput,
  shiftMonth,
  todayLocal,
  type LocalDateParts,
} from "../../lib/datetime";
import { clearTip, syncTruncatedTip } from "../../lib/nameTip";
import { useLocale } from "../../hooks/useLocale";

export interface DateTimeVariantStateOptions {
  value: string;
  onChange: (value: string) => void;
  onClear?: () => void;
}

function monthOf(parts: LocalDateParts): string {
  return `${pad(parts.year, 4)}-${pad(parts.month)}`;
}

function isoOf(parts: LocalDateParts): string {
  return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}`;
}

export function useDateTimeVariantState({ value, onChange, onClear }: DateTimeVariantStateOptions) {
  const parsed = parseLocalInput(value);
  const today = todayLocal();
  const [open, setOpen] = useState(false);
  const [viewYM, setViewYM] = useState(() => monthOf(parsed ?? today));
  const [focusIso, setFocusIso] = useState(() => isoOf(parsed ?? today));

  function commit(next: string) {
    if (next === value) return; // 值没变不回调：避免把原本的秒截断、避免误标「已修改」
    onChange(next);
  }

  function openPanel() {
    const base = parseLocalInput(value) ?? todayLocal();
    setViewYM(monthOf(base));
    setFocusIso(isoOf(base));
    setOpen(true);
  }

  function toggle() {
    if (open) setOpen(false);
    else openPanel();
  }

  function pickDay(iso: string) {
    const base = parseLocalInput(value) ?? { ...todayLocal(), hour: 9, minute: 0 };
    commit(
      formatLocalInput({
        ...base,
        year: Number(iso.slice(0, 4)),
        month: Number(iso.slice(5, 7)),
        day: Number(iso.slice(8, 10)),
      }),
    );
    setViewYM(iso.slice(0, 7));
    setFocusIso(iso);
  }

  function pickDateTime(year: number, month: number, day: number, hour: number, minute: number) {
    const next = { year, month, day, hour, minute };
    commit(formatLocalInput(next));
    setViewYM(monthOf(next));
    setFocusIso(isoOf(next));
  }

  function setTime(hour: number, minute: number) {
    const base = parseLocalInput(value) ?? todayLocal();
    commit(formatLocalInput({ ...base, hour, minute }));
  }

  function stepTime(kind: "hour" | "minute", delta: number) {
    const base = parseLocalInput(value) ?? todayLocal();
    const hour = kind === "hour" ? (base.hour + delta + 24) % 24 : base.hour;
    const minute = kind === "minute" ? (base.minute + delta + 60) % 60 : base.minute;
    commit(formatLocalInput({ ...base, hour, minute }));
  }

  /** 供 CalendarGrid 的 onViewYMChange 使用：切换月份时把焦点收进新月份。 */
  function changeView(next: string) {
    setViewYM(next);
    if (!focusIso.startsWith(next)) setFocusIso(`${next}-01`);
  }

  function shiftView(delta: number) {
    changeView(shiftMonth(viewYM, delta));
  }

  function clear() {
    commit("");
    onClear?.();
  }

  function setToday() {
    const t = todayLocal();
    const base = parseLocalInput(value) ?? { ...t, hour: 9, minute: 0 };
    const next = { ...base, year: t.year, month: t.month, day: t.day };
    commit(formatLocalInput(next));
    setViewYM(monthOf(next));
    setFocusIso(isoOf(next));
  }

  function setNow() {
    const next = nowLocal();
    commit(formatLocalInput(next));
    setViewYM(monthOf(next));
    setFocusIso(isoOf(next));
  }

  return {
    open,
    setOpen,
    toggle,
    parts: parsed,
    viewYM,
    setViewYM,
    focusIso,
    setFocusIso,
    pickDay,
    pickDateTime,
    setTime,
    stepTime,
    changeView,
    shiftView,
    clear,
    setToday,
    setNow,
  };
}

/**
 * 浮层刚展开时把焦点移入面板：优先当前选中 / 焦点日，其次首个可操作控件。
 *
 * 触发器是普通按钮，Popover 通过 portal 挂到 body；展开后若焦点仍停在触发器上，
 * Tab 会按原 DOM 顺序跳过整个面板，方向键也作用不到日历日格，键盘用户无法到达
 * 日格、时间胶囊与步进按钮（DatePicker 的日历图标按钮已有同样的聚焦处理）。
 * 只在 false→true 时执行一次，展开期间由面板自身的键盘导航接管焦点。
 */
export function usePanelInitialFocus(
  open: boolean,
  panelRef: RefObject<HTMLElement | null>,
  focusIso: string,
) {
  const focusRef = useRef(focusIso);
  focusRef.current = focusIso;
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const day = panel.querySelector<HTMLElement>(`[data-iso="${focusRef.current}"]`);
      const fallback = panel.querySelector<HTMLElement>(
        'button:not(:disabled):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])',
      );
      (day ?? fallback)?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, panelRef]);
}

export interface DateTimeTriggerProps {
  buttonRef: RefObject<HTMLButtonElement | null>;
  value: string;
  open: boolean;
  placeholder: string;
  ariaLabel?: string;
  id?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  clearable?: boolean;
  className?: string;
  onToggle: () => void;
  onClear: () => void;
}

/** 与 DateTimePicker 同款的触发按钮：日历图标 + 本地时间文本 + 清空按钮。 */
export function DateTimeTrigger({
  buttonRef,
  value,
  open,
  placeholder,
  ariaLabel,
  id,
  disabled = false,
  size = "md",
  clearable = true,
  className,
  onToggle,
  onClear,
}: DateTimeTriggerProps) {
  const { t } = useLocale();
  const display = formatLocalDisplay(value);
  const triggerClass = [
    "ui-date-trigger",
    "ui-dtp-trigger",
    `size-${size}`,
    open ? "is-open" : "",
    value ? "" : "is-placeholder",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      ref={buttonRef}
      type="button"
      id={id}
      className={triggerClass}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      onClick={onToggle}
      onMouseEnter={(e) => {
        // 窄窗只显示截断值时，悬停给出完整日期时间；未截断不制造重复提示。
        if (value) syncTruncatedTip(e.currentTarget, ".ui-dtp-text", display);
      }}
      onMouseLeave={(e) => clearTip(e.currentTarget)}
      onFocus={(e) => {
        if (value) syncTruncatedTip(e.currentTarget, ".ui-dtp-text", display);
      }}
      onBlur={(e) => clearTip(e.currentTarget)}
    >
      <CalendarDays size={13} className="ui-dtp-icon" aria-hidden="true" />
      <span className="ui-dtp-text">{value ? display : placeholder}</span>
      {clearable && value && !disabled ? (
        <span
          className="ui-dtp-clear"
          role="button"
          tabIndex={-1}
          aria-label={t("dateTime.clearAria")}
          data-tip={t("dateTime.clearAria")}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            onClear();
          }}
        >
          <X size={11} aria-hidden="true" />
        </span>
      ) : null}
    </button>
  );
}