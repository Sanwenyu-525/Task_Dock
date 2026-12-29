//! 日期时间选择器 · 双栏（方案 A「原生延续」）：左侧月历 + 右侧时/分滚轮列。
//!
//! 沿用系统原生选择器「月历 + 时/分两列」的布局，外观接入 Task Dock Token：
//! 点日期、时、分立即提交；底部保留「清除 / 今天」。值契约与 DateTimePicker 一致
//! （`YYYY-MM-DDTHH:mm` 本地值），可直接替换原生 datetime-local 输入。

import { useEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Popover from "./Popover";
import CalendarGrid from "./CalendarGrid";
import { DateTimeTrigger, useDateTimeVariantState, usePanelInitialFocus } from "./dateTimeVariantShared";
import { pad } from "../../lib/datetime";
import { useLocale } from "../../hooks/useLocale";
import "./dateTimeDualPicker.css";

const TIME_ITEM_HEIGHT = 30;

export interface DateTimeDualPickerProps {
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
  /** 分钟列步进（1–60） */
  minuteStep?: number;
}

function scrollColumnTo(col: HTMLDivElement | null, index: number) {
  if (!col) return;
  const top = index * TIME_ITEM_HEIGHT - (col.clientHeight - TIME_ITEM_HEIGHT) / 2;
  col.scrollTop = Math.max(0, top);
}

/** 滚轮列：上下键移动焦点（不提交），Enter / 空格由按钮原生触发提交。 */
function moveColumnFocus(e: ReactKeyboardEvent<HTMLDivElement>, col: RefObject<HTMLDivElement | null>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const buttons = Array.from(col.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (index < 0) return;
  e.preventDefault();
  let next = index;
  if (e.key === "ArrowDown") next = Math.min(buttons.length - 1, index + 1);
  else if (e.key === "ArrowUp") next = Math.max(0, index - 1);
  else if (e.key === "Home") next = 0;
  else next = buttons.length - 1;
  buttons[next]?.focus();
}

export default function DateTimeDualPicker({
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
  minuteStep = 1,
}: DateTimeDualPickerProps) {
  const { t } = useLocale();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const hourColRef = useRef<HTMLDivElement>(null);
  const minuteColRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const state = useDateTimeVariantState({ value, onChange, onClear });
  const { open, setOpen, parts, viewYM, focusIso, setFocusIso } = state;
  usePanelInitialFocus(open, panelRef, focusIso);
  const step = Math.max(1, Math.min(60, Math.round(Number.isFinite(minuteStep) ? minuteStep : 1) || 1));
  const hours = useMemo(() => Array.from({ length: 24 }, (_, index) => index), []);
  const minutes = useMemo(() => {
    const list: number[] = [];
    for (let minute = 0; minute < 60; minute += step) list.push(minute);
    return list;
  }, [step]);
  const [viewYear, viewMonth] = viewYM.split("-").map(Number) as [number, number];
  const focusableHour = parts ? parts.hour : 0;
  const focusableMinuteIndex = Math.max(0, Math.min(minutes.length - 1, Math.floor((parts ? parts.minute : 0) / step)));

  // 只在浮层刚打开时把选中项滚到可见区域中间；之后用户自己滚动不抢滚动位置。
  useEffect(() => {
    if (open && !wasOpen.current) {
      scrollColumnTo(hourColRef.current, focusableHour);
      scrollColumnTo(minuteColRef.current, focusableMinuteIndex);
    }
    wasOpen.current = open;
  }, [open, focusableHour, focusableMinuteIndex]);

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
        className="ui-dtp-popover ui-dtdual-popover"
        role="dialog"
        ariaLabel={ariaLabel ?? t("dateTime.pickerAria")}
      >
        <div className="ui-dtdual" ref={panelRef}>
          <div className="ui-dtdual-head">
            <span className="ui-dtdual-title" aria-live="polite">
              {t("dateTime.yearMonth", { year: viewYear, month: viewMonth })}
            </span>
            <div className="ui-dtdual-nav">
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t("dateTime.prevMonth")}
                onClick={() => state.shiftView(-1)}
              >
                <ChevronLeft size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t("dateTime.nextMonth")}
                onClick={() => state.shiftView(1)}
              >
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="ui-dtdual-body">
            <div className="ui-dtdual-cal">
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

            <div className="ui-dtdual-times">
              <div className="ui-dtdual-col-wrap">
                <div className="ui-dtdual-col-title">{t("dateTime.hour")}</div>
                <div
                  ref={hourColRef}
                  className="ui-dtdual-col"
                  role="listbox"
                  aria-label={t("dateTime.hourAria")}
                  onKeyDown={(e) => moveColumnFocus(e, hourColRef)}
                >
                  {hours.map((hour) => {
                    const selected = parts?.hour === hour;
                    return (
                      <button
                        key={hour}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        tabIndex={hour === focusableHour ? 0 : -1}
                        className={`ui-dtdual-time ${selected ? "is-selected" : ""}`}
                        onClick={() => state.setTime(hour, parts ? parts.minute : 0)}
                      >
                        {pad(hour)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="ui-dtdual-col-wrap">
                <div className="ui-dtdual-col-title">{t("dateTime.minute")}</div>
                <div
                  ref={minuteColRef}
                  className="ui-dtdual-col"
                  role="listbox"
                  aria-label={t("dateTime.minuteAria")}
                  onKeyDown={(e) => moveColumnFocus(e, minuteColRef)}
                >
                  {minutes.map((minute, index) => {
                    const selected = parts?.minute === minute;
                    return (
                      <button
                        key={minute}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        tabIndex={index === focusableMinuteIndex ? 0 : -1}
                        className={`ui-dtdual-time ${selected ? "is-selected" : ""}`}
                        onClick={() => state.setTime(parts ? parts.hour : 0, minute)}
                      >
                        {pad(minute)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          <div className="ui-dtdual-foot">
            {clearable ? (
              <button type="button" className="ui-date-link" onClick={state.clear}>
                {t("datePicker.clear")}
              </button>
            ) : (
              <span />
            )}
            <button type="button" className="ui-date-link is-accent" onClick={state.setToday}>
              {t("datePicker.today")}
            </button>
          </div>
        </div>
      </Popover>
    </>
  );
}