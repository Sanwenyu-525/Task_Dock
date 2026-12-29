//! 日期时间选择器 · 极简胶囊（方案 D）：大字号结果 + 圆形日格 + 时间胶囊 + 步进器。
//!
//! 先展示「几月几日 + 几点几分」的结果，再给操作入口：圆形日格、常用时间胶囊、
//! 时分步进与轻量底部操作。值契约与 DateTimePicker 一致（`YYYY-MM-DDTHH:mm` 本地值）。

import { useRef } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import Popover from "./Popover";
import CalendarGrid from "./CalendarGrid";
import { DateTimeTrigger, useDateTimeVariantState, usePanelInitialFocus } from "./dateTimeVariantShared";
import { pad, type LocalDateParts } from "../../lib/datetime";
import type { LocaleCode } from "../../i18n";
import { useLocale } from "../../hooks/useLocale";
import "./dateTimeCapsulePicker.css";

const TIME_CHIPS: ReadonlyArray<{ hour: number; minute: number }> = [
  { hour: 9, minute: 0 },
  { hour: 12, minute: 0 },
  { hour: 14, minute: 0 },
  { hour: 18, minute: 0 },
  { hour: 22, minute: 0 },
];

export interface DateTimeCapsulePickerProps {
  /** `YYYY-MM-DDTHH:mm`；空串表示未设置 */
  value: string;
  onChange: (value: string) => void;
  onClear?: () => void;
  placeholder?: string;
  ariaLabel?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  size?: "sm" | "md";
  clearable?: boolean;
}

function formatMonthDay(locale: LocaleCode, parts: LocalDateParts): string {
  try {
    return new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" }).format(
      new Date(parts.year, parts.month - 1, parts.day),
    );
  } catch {
    return `${pad(parts.month)}-${pad(parts.day)}`;
  }
}

function formatWeekday(locale: LocaleCode, parts: LocalDateParts): string {
  try {
    return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(
      new Date(parts.year, parts.month - 1, parts.day),
    );
  } catch {
    return "";
  }
}

export default function DateTimeCapsulePicker({
  value,
  onChange,
  onClear,
  placeholder,
  ariaLabel,
  id,
  disabled = false,
  className,
  size = "md",
  clearable = true,
}: DateTimeCapsulePickerProps) {
  const { t, locale } = useLocale();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const state = useDateTimeVariantState({ value, onChange, onClear });
  const { open, setOpen, parts, viewYM, focusIso, setFocusIso } = state;
  const [viewYear, viewMonth] = viewYM.split("-").map(Number) as [number, number];
  usePanelInitialFocus(open, panelRef, focusIso);
  const dateBig = parts ? formatMonthDay(locale, parts) : placeholder ?? t("dateTime.placeholder");
  const sub = parts ? `${parts.year} · ${formatWeekday(locale, parts)}` : "";
  const timeBig = parts ? `${pad(parts.hour)}:${pad(parts.minute)}` : "--:--";

  return (
    <>
      <DateTimeTrigger
        buttonRef={triggerRef}
        value={value}
        open={open}
        disabled={disabled}
        placeholder={placeholder ?? t("dateTime.placeholder")}
        ariaLabel={ariaLabel}
        id={id}
        size={size}
        clearable={clearable}
        className={className}
        onToggle={state.toggle}
        onClear={state.clear}
      />
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        placement="bottom-start"
        matchWidth={false}
        className="ui-dtp-popover ui-dtcap-popover"
        role="dialog"
        ariaLabel={ariaLabel ?? t("dateTime.pickerAria")}
      >
        <div className="ui-dtcap" ref={panelRef}>
          <div className="ui-dtcap-head">
            <div>
              <div className="ui-dtcap-sub">{sub}</div>
              <div className="ui-dtcap-date" aria-live="polite">
                {dateBig}
              </div>
            </div>
            <div className="ui-dtcap-head-right">
              <div className="ui-dtcap-sub">{t("dateTime.timeLabel")}</div>
              <div className="ui-dtcap-time">{timeBig}</div>
            </div>
          </div>

          <div className="ui-dtcap-nav">
            <button
              type="button"
              className="icon-btn sm"
              aria-label={t("dateTime.prevMonth")}
              onClick={() => state.shiftView(-1)}
            >
              <ChevronLeft size={13} aria-hidden="true" />
            </button>
            <span className="ui-dtcap-month" aria-live="polite">
              {t("dateTime.yearMonth", { year: viewYear, month: viewMonth })}
            </span>
            <button
              type="button"
              className="icon-btn sm"
              aria-label={t("dateTime.nextMonth")}
              onClick={() => state.shiftView(1)}
            >
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </div>

          <div className="ui-dtcap-cal">
            <CalendarGrid
              hideHeader
              viewYM={viewYM}
              onViewYMChange={state.changeView}
              focusIso={focusIso}
              onFocusIsoChange={setFocusIso}
              selectedIso={value.slice(0, 10)}
              onSelect={state.pickDay}
              ariaLabel={t("dateTime.tableAria")}
            />
          </div>

          <div className="ui-dtcap-chips">
            {TIME_CHIPS.map((chip) => {
              const selected = parts?.hour === chip.hour && parts.minute === chip.minute;
              const text = `${pad(chip.hour)}:${pad(chip.minute)}`;
              return (
                <button
                  key={text}
                  type="button"
                  className={`ui-dtcap-chip ${selected ? "is-selected" : ""}`}
                  aria-pressed={selected}
                  onClick={() => state.setTime(chip.hour, chip.minute)}
                >
                  {text}
                </button>
              );
            })}
          </div>

          <div className="ui-dtcap-steppers">
            <div className="ui-dtcap-step-group">
              <span className="ui-dtcap-step-label">{t("dateTime.hour")}</span>
              <button
                type="button"
                className="ui-dtcap-step-btn"
                aria-label={t("dateTime.hourDecrease")}
                onClick={() => state.stepTime("hour", -1)}
              >
                <Minus size={12} aria-hidden="true" />
              </button>
              <span className="ui-dtcap-step-val">{parts ? pad(parts.hour) : "--"}</span>
              <button
                type="button"
                className="ui-dtcap-step-btn"
                aria-label={t("dateTime.hourIncrease")}
                onClick={() => state.stepTime("hour", 1)}
              >
                <Plus size={12} aria-hidden="true" />
              </button>
            </div>
            <div className="ui-dtcap-step-group">
              <span className="ui-dtcap-step-label">{t("dateTime.minute")}</span>
              <button
                type="button"
                className="ui-dtcap-step-btn"
                aria-label={t("dateTime.minuteDecrease")}
                onClick={() => state.stepTime("minute", -1)}
              >
                <Minus size={12} aria-hidden="true" />
              </button>
              <span className="ui-dtcap-step-val">{parts ? pad(parts.minute) : "--"}</span>
              <button
                type="button"
                className="ui-dtcap-step-btn"
                aria-label={t("dateTime.minuteIncrease")}
                onClick={() => state.stepTime("minute", 1)}
              >
                <Plus size={12} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="ui-dtcap-foot">
            {clearable ? (
              <button type="button" className="ui-dtcap-ghost" onClick={state.clear}>
                {t("dateTime.clear")}
              </button>
            ) : (
              <span />
            )}
            <button type="button" className="ui-dtcap-primary" onClick={state.setNow}>
              {t("dateTime.now")}
            </button>
          </div>
        </div>
      </Popover>
    </>
  );
}