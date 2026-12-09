import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { SectionTabs } from "../../../components/ui";
import { eventTimeLabel, type NovelTimelineEvent } from "./timelineScene";
import {
  calendarBins, calendarDateKey, calendarWindow, shiftCalendarDate, spansOverlap,
  storyDateSpan, type CalendarDate, type CalendarScale,
} from "./timelineCalendar";
import "./timelineCalendar.css";

const scales = [
  { id: "year", label: "年" }, { id: "month", label: "月" }, { id: "day", label: "日" },
] as const;
const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const periodNames = { year: "本年", month: "本月", day: "当日" };
const pageSize = 12;

function periodTitle(date: CalendarDate, scale: CalendarScale) {
  const year = `${date.year}年`;
  const month = `${year}${date.month}月`;
  return scale === "year" ? year : scale === "month" ? month : `${month}${date.day}日`;
}

interface EventRowsProps {
  events: NovelTimelineEvent[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  anchorTitle: (event: NovelTimelineEvent) => string | null;
}

function CalendarEventRows({ events, selectedId, onSelect, anchorTitle, label, locateId }: EventRowsProps & {
  label: string;
  locateId: string | null;
}) {
  const [page, setPage] = useState(() => Math.floor(Math.max(0, events.findIndex((e) => e.id === locateId)) / pageSize));
  const last = Math.max(0, Math.ceil(events.length / pageSize) - 1);
  const current = Math.min(page, last);
  return <>
    <ul className="novel-story-calendar-events" aria-label={label}>
      {events.slice(current * pageSize, (current + 1) * pageSize).map((event) => (
        <li key={event.id}>
          <button type="button" data-timeline-board-event-id={event.id}
            aria-pressed={selectedId === event.id} onClick={() => onSelect(event.id)}>
            <span className="novel-story-calendar-event-copy">
              <strong>{event.title}</strong>
              <span>{eventTimeLabel(event, anchorTitle(event))}{event.calendarRef.trim() && ` · ${event.calendarRef}`}</span>
            </span>
            <ChevronRight size={14} aria-hidden />
          </button>
        </li>
      ))}
    </ul>
    {last > 0 && <nav className="novel-story-calendar-pages" aria-label={`${label}分页`}>
      <button type="button" className="novel-btn-ghost" disabled={current === 0}
        onClick={() => setPage(current - 1)}>上一页</button>
      <span className="novel-meta" role="status">第 {current + 1} / {last + 1} 页</span>
      <button type="button" className="novel-btn-ghost" disabled={current === last}
        onClick={() => setPage(current + 1)}>下一页</button>
    </nav>}
  </>;
}

export function TimelineCalendarView({ events, selectedId, onSelect, anchorTitle, locateId }: EventRowsProps & {
  locateId: string | null;
}) {
  const { dated, undated } = useMemo(() => {
    const dated: { event: NovelTimelineEvent; span: NonNullable<ReturnType<typeof storyDateSpan>> }[] = [];
    const undated: NovelTimelineEvent[] = [];
    for (const event of events) {
      const span = storyDateSpan(event);
      if (span) dated.push({ event, span });
      else undated.push(event);
    }
    dated.sort((a, b) => calendarDateKey(a.span.start).localeCompare(calendarDateKey(b.span.start)));
    return { dated, undated };
  }, [events]);
  const initial = dated.find(({ event }) => event.id === (locateId ?? selectedId));
  const [cursor, setCursor] = useState<CalendarDate | null>(() => initial?.span.start ?? dated[0]?.span.start ?? null);
  const [scale, setScale] = useState<CalendarScale>(() => (locateId && initial?.span.precision) || "year");
  const [showUndated, setShowUndated] = useState<boolean | null>(() => undated.some((e) => e.id === locateId) ? true : null);
  const [yearInput, setYearInput] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterDrill = useRef(false);
  const date = dated.length ? cursor ?? dated[0].span.start : null;
  const undatedOpen = showUndated ?? !date;
  const period = date && calendarWindow(date, scale);
  const periodKey = period && `${scale}-${calendarDateKey(period.start)}`;
  useLayoutEffect(() => {
    if (!focusAfterDrill.current) return;
    focusAfterDrill.current = false;
    headingRef.current?.focus({ preventScroll: true });
  }, [periodKey]);

  const inWindow = period ? dated.filter(({ span }) => spansOverlap(span, period)) : [];
  // 年视图的格子精确到月；月视图的格子和日视图的事件清单均要求日精度。
  const isPrecise = (precision: CalendarScale) => precision === "day" || (scale === "year" && precision === "month");
  const plotted = inWindow.filter(({ span }) => isPrecise(span.precision));
  const coarse = inWindow.filter(({ span }) => !isPrecise(span.precision));
  const bins = date && scale !== "day" ? calendarBins(date, scale) : [];
  const nextScale = scale === "year" ? "month" : "day";
  const firstWeekday = scale === "month" && period
    ? (new Date(`${calendarDateKey(period.start)}T00:00:00Z`).getUTCDay() + 6) % 7 : 0;
  const unit = scales.find((item) => item.id === scale)!.label;
  const eventProps = { selectedId, onSelect, anchorTitle, locateId };

  return <div role="tabpanel" id="tlx-view-panel-calendar" aria-labelledby="tlx-view-tab-calendar"
    className="novel-story-calendar">
    {date ? <>
      <div className="novel-story-calendar-tools">
        <header className="novel-story-calendar-heading">
          <h3 ref={headingRef} tabIndex={-1} aria-live="polite">{periodTitle(date, scale)}</h3>
          <nav aria-label="浏览故事日期">
            {([-1, 1] as const).map((delta) => {
              const destination = shiftCalendarDate(date, scale, delta);
              const name = `${delta === -1 ? "上一" : "下一"}${unit}`;
              const Icon = delta === -1 ? ChevronLeft : ChevronRight;
              return <button key={delta} type="button" aria-label={name} data-tip={name} className="novel-btn-ghost"
                disabled={calendarDateKey(date) === calendarDateKey(destination)} onClick={() => setCursor(destination)}>
                <Icon size={16} aria-hidden />
              </button>;
            })}
          </nav>
        </header>
        <SectionTabs items={scales} activeId={scale} onChange={setScale}
          aria-label="故事日历刻度" idPrefix="tlx-calendar-scale" size="sm" data-tab-appearance="segmented" />
        <form className="novel-story-calendar-jump" onSubmit={(e) => {
          e.preventDefault();
          const year = Number(yearInput);
          if (!/^\d{1,4}$/.test(yearInput) || year < 1) return;
          setCursor(shiftCalendarDate(date, "year", year - date.year));
          setYearInput("");
        }}>
          <input className="novel-input" type="text" inputMode="numeric" aria-label="跳转年份"
            placeholder="跳至年份" pattern="0*[1-9][0-9]*" maxLength={4} required value={yearInput}
            onChange={(e) => setYearInput(e.target.value)} />
          <button className="novel-btn-ghost" type="submit" aria-label="跳转到输入年份" data-tip="跳转到输入年份">
            <ArrowRight size={15} aria-hidden />
          </button>
        </form>
      </div>
      <section className="novel-story-calendar-window" role="tabpanel" id={`tlx-calendar-scale-panel-${scale}`}
        aria-labelledby={`tlx-calendar-scale-tab-${scale}`}>
        {inWindow.length === 0 && <div className="novel-story-calendar-empty-period">
          <span className="novel-meta">{periodNames[scale]}没有匹配的事件。</span>
          <button type="button" className="novel-btn-ghost" onClick={() => {
            const first = dated[0].span;
            if (first.precision === "year" || (first.precision === "month" && scale === "day"))
              setScale(first.precision);
            setCursor(first.start);
          }}>
            查看首个匹配日期
          </button>
        </div>}
        {bins.length > 0 && <div className={`novel-story-calendar-bins is-${scale}`}
          role="group" aria-label={scale === "year" ? "各月事件分布" : "每日事件分布"}>
          {scale === "month" && weekdays.map((weekday) => <span key={weekday} className="novel-story-calendar-weekday">{weekday}</span>)}
          {Array.from({ length: firstWeekday }, (_, i) => <span key={`pad-${i}`} aria-hidden />)}
          {bins.map((bin) => {
            const matches = plotted.filter(({ span }) => spansOverlap(span, bin.span));
            return <button key={calendarDateKey(bin.date)} type="button" className="novel-story-calendar-bin"
              data-populated={matches.length > 0} aria-label={`${periodTitle(bin.date, nextScale)}，${matches.length} 个事件`}
              onClick={() => {
                focusAfterDrill.current = true;
                setCursor(bin.date);
                setScale(nextScale);
              }}>
              <strong>{scale === "year" ? bin.label : bin.date.day}</strong>
              {matches.length > 0 && <span>{matches.length}{scale === "year" ? " 个事件" : "件"}</span>}
            </button>;
          })}
        </div>}
        {inWindow.length > 0 && <div className="novel-story-calendar-section">
          <h4>{periodNames[scale]}事件 <span>{plotted.length}</span></h4>
          {plotted.length ? <CalendarEventRows key={periodKey} {...eventProps}
            label={`${periodNames[scale]}事件`} events={plotted.map(({ event }) => event)} /> :
            <p className="novel-meta">{periodNames[scale]}没有能定位到{scale === "year" ? "月份" : "具体日期"}的事件。</p>}
        </div>}
        {coarse.length > 0 && <div className="novel-story-calendar-section">
          <h4>具体日期未定 <span>{coarse.length}</span></h4>
          <p className="novel-meta">{scale === "year" ? "以下事件只确定到年。" : "以下事件只确定到年或月，无法确认具体发生日。"}</p>
          <CalendarEventRows key={periodKey} {...eventProps} label="具体日期未定" events={coarse.map(({ event }) => event)} />
        </div>}
      </section>
    </> : <p className="novel-meta">当前事件都没有可定位的公历日期。</p>}
    {undated.length > 0 && <div className="novel-story-calendar-unplaced">
      <button type="button" className="novel-story-calendar-disclosure" aria-expanded={undatedOpen}
        aria-controls="tlx-calendar-unplaced" onClick={() => setShowUndated(!undatedOpen)}>
        {undatedOpen ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
        未定位事件 <span>{undated.length}</span>
      </button>
      <div id="tlx-calendar-unplaced" hidden={!undatedOpen}>
        <p className="novel-meta">相对时间、模糊描述、未知精度和自定义历法保留原文。</p>
        {undatedOpen && <CalendarEventRows {...eventProps} label="未定位事件" events={undated} />}
      </div>
    </div>}
  </div>;
}
