//! 日期时间选择器 · 双月规划（方案 C）：双月并排 + 快捷预设与时分步进边栏。
//!
//! 适合排期 / 截止时间这类需要连续对照两个月的场景：左右两个月同步翻页，
//! 边栏一键落到今天 / 明天 / 下周一 / 周五，或用 ± 步进微调时分。
//! 值契约与 DateTimePicker 一致（`YYYY-MM-DDTHH:mm` 本地值）。

import { useRef } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import Popover from "./Popover";
import CalendarGrid from "./CalendarGrid";
import { DateTimeTrigger, useDateTimeVariantState, usePanelInitialFocus } from "./dateTimeVariantShared";
import { pad, shiftDay, shiftMonth, todayIsoDate, type LocalDateParts } from "../../lib/datetime";
import type { LocaleCode } from "../../i18n";
import { useLocale } from "../../hooks/useLocale";
import "./dateTimePlannerPicker.css";

export interface DateTimePlannerPickerProps {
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

type PresetKey = "today" | "tomorrow" | "nextMonday" | "friday" | "now";

/** 最近的周几（含今天）；`skipToday` 为真时今天正好是目标周几则顺延到下周。 */
function upcomingWeekdayIso(weekday: number, skipToday: boolean): string {
  const today = todayIsoDate();
  const [year, month, day] = today.split("-").map(Number) as [number, number, number];
  const dow = new Date(year, month - 1, day).getDay();
  let diff = (weekday - dow + 7) % 7;
  if (diff === 0 && skipToday) diff = 7;
  return shiftDay(today, diff);
}

function formatSelection(locale: LocaleCode, parts: LocalDateParts): string {
  let dateText = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  try {
    dateText = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      weekday: "short",
    }).format(new Date(parts.year, parts.month - 1, parts.day));
  } catch {
    // Intl 不可用时保留数字日期兜底。
  }
  return `${dateText} ${pad(parts.hour)}:${pad(parts.minute)}`;
}

export default function DateTimePlannerPicker({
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
}: DateTimePlannerPickerProps) {
  const { t, locale } = useLocale();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const state = useDateTimeVariantState({ value, onChange, onClear });
  const { open, setOpen, parts, viewYM, focusIso, setFocusIso } = state;
  usePanelInitialFocus(open, panelRef, focusIso);
  const [firstYear, firstMonth] = viewYM.split("-").map(Number) as [number, number];
  const secondYM = shiftMonth(viewYM, 1);
  const [secondYear, secondMonth] = secondYM.split("-").map(Number) as [number, number];

  function applyView(next: string) {
    state.setViewYM(next);
    const focusMonth = focusIso.slice(0, 7);
    if (focusMonth !== next && focusMonth !== shiftMonth(next, 1)) state.setFocusIso(`${next}-01`);
  }

  function onSecondGridViewChange(next: string) {
    if (next === viewYM) return; // PageUp 的目标月已显示在左栏，窗口不动
    applyView(shiftMonth(next, -1)); // PageDown：整个双月窗口同步后移一月
  }

  function applyPreset(key: PresetKey) {
    if (key === "now") {
      state.setNow();
      return;
    }
    const iso =
      key === "today"
        ? todayIsoDate()
        : key === "tomorrow"
          ? shiftDay(todayIsoDate(), 1)
          : key === "nextMonday"
            ? upcomingWeekdayIso(1, true)
            : upcomingWeekdayIso(5, false);
    const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
    state.pickDateTime(year, month, day, key === "friday" ? 18 : 9, 0);
  }

  const presets: Array<{ key: PresetKey; label: string; hint: string }> = [
    { key: "today", label: t("format.today"), hint: "09:00" },
    { key: "tomorrow", label: t("format.tomorrow"), hint: "09:00" },
    { key: "nextMonday", label: t("dateTime.nextMonday"), hint: "09:00" },
    { key: "friday", label: t("dateTime.friday"), hint: "18:00" },
    { key: "now", label: t("dateTime.now"), hint: t("dateTime.now") },
  ];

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
        maxWidth={680}
        className="ui-dtp-popover ui-dtplan-popover"
        role="dialog"
        ariaLabel={ariaLabel ?? t("dateTime.pickerAria")}
      >
        <div className="ui-dtplan" ref={panelRef}>
          <div className="ui-dtplan-grid">
            <div className="ui-dtplan-main">
              <div className="ui-dtplan-head">
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label={t("dateTime.prevMonth")}
                  onClick={() => applyView(shiftMonth(viewYM, -1))}
                >
                  <ChevronLeft size={13} aria-hidden="true" />
                </button>
                <div className="ui-dtplan-titles">
                  <span className="ui-dtplan-title" aria-live="polite">
                    {t("dateTime.yearMonth", { year: firstYear, month: firstMonth })}
                  </span>
                  <span className="ui-dtplan-title" aria-live="polite">
                    {t("dateTime.yearMonth", { year: secondYear, month: secondMonth })}
                  </span>
                </div>
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label={t("dateTime.nextMonth")}
                  onClick={() => applyView(shiftMonth(viewYM, 1))}
                >
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
              </div>

              <div className="ui-dtplan-months">
                <div className="ui-dtplan-month">
                  <CalendarGrid
                    hideHeader
                    viewYM={viewYM}
                    onViewYMChange={(next) => applyView(next)}
                    focusIso={focusIso}
                    onFocusIsoChange={setFocusIso}
                    selectedIso={value.slice(0, 10)}
                    onSelect={state.pickDay}
                    ariaLabel={t("dateTime.yearMonth", { year: firstYear, month: firstMonth })}
                  />
                </div>
                <div className="ui-dtplan-month">
                  <CalendarGrid
                    hideHeader
                    viewYM={secondYM}
                    onViewYMChange={onSecondGridViewChange}
                    focusIso={focusIso}
                    onFocusIsoChange={setFocusIso}
                    selectedIso={value.slice(0, 10)}
                    onSelect={state.pickDay}
                    ariaLabel={t("dateTime.yearMonth", { year: secondYear, month: secondMonth })}
                  />
                </div>
              </div>

              <div className="ui-dtplan-foot">
                <span className="ui-dtplan-summary" aria-live="polite">
                  {parts ? formatSelection(locale, parts) : t("dateTime.placeholder")}
                </span>
                <div className="ui-dtplan-foot-actions">
                  {clearable ? (
                    <button type="button" className="ui-date-link" onClick={state.clear}>
                      {t("datePicker.clear")}
                    </button>
                  ) : null}
                  <button type="button" className="ui-date-link is-accent" onClick={state.setToday}>
                    {t("datePicker.today")}
                  </button>
                </div>
              </div>
            </div>

            <div className="ui-dtplan-rail">
              <div className="ui-dtplan-rail-title">{t("dateTime.quickPick")}</div>
              <div className="ui-dtplan-presets">
                {presets.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    className="ui-dtplan-preset"
                    onClick={() => applyPreset(preset.key)}
                  >
                    <span>{preset.label}</span>
                    <span>{preset.hint}</span>
                  </button>
                ))}
              </div>
              <div className="ui-dtplan-rail-divider" />
              <div className="ui-dtplan-rail-title">{t("dateTime.timeLabel")}</div>
              <div className="ui-dtplan-steppers">
                <div className="ui-dtplan-stepper">
                  <span className="ui-dtplan-stepper-label">{t("dateTime.hour")}</span>
                  <button
                    type="button"
                    className="ui-dtplan-step-btn"
                    aria-label={t("dateTime.hourDecrease")}
                    onClick={() => state.stepTime("hour", -1)}
                  >
                    <Minus size={12} aria-hidden="true" />
                  </button>
                  <span className="ui-dtplan-step-val">{parts ? pad(parts.hour) : "--"}</span>
                  <button
                    type="button"
                    className="ui-dtplan-step-btn"
                    aria-label={t("dateTime.hourIncrease")}
                    onClick={() => state.stepTime("hour", 1)}
                  >
                    <Plus size={12} aria-hidden="true" />
                  </button>
                </div>
                <div className="ui-dtplan-stepper">
                  <span className="ui-dtplan-stepper-label">{t("dateTime.minute")}</span>
                  <button
                    type="button"
                    className="ui-dtplan-step-btn"
                    aria-label={t("dateTime.minuteDecrease")}
                    onClick={() => state.stepTime("minute", -1)}
                  >
                    <Minus size={12} aria-hidden="true" />
                  </button>
                  <span className="ui-dtplan-step-val">{parts ? pad(parts.minute) : "--"}</span>
                  <button
                    type="button"
                    className="ui-dtplan-step-btn"
                    aria-label={t("dateTime.minuteIncrease")}
                    onClick={() => state.stepTime("minute", 1)}
                  >
                    <Plus size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Popover>
    </>
  );
}