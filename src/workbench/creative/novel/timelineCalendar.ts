import type { NovelTimelineEvent } from "./timelineScene";

export type CalendarScale = "year" | "month" | "day";
export type CalendarDate = { year: number; month: number; day: number };
export type CalendarSpan = { start: CalendarDate; end: CalendarDate; precision?: CalendarScale };

const gregorianCalendars = new Set(["", "公历", "阳历", "格里高利历", "gregorian", "iso", "iso8601", "iso 8601"]);
const scales: CalendarScale[] = ["year", "month", "day"];
const chineseDate = /^(\d{4})年(?:(\d{1,2})月(?:(\d{1,2})日)?)?$/;
const numericDate = /^(\d{4})(?:([-\/])(\d{1,2})(?:\2(\d{1,2}))?)?$/;
// 时刻可以带偏移。故事日采用作者写出的日期，不随本机时区移动。
const timeSuffix = /^[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/i;

function monthLength(year: number, month: number) {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function calendarDateKey({ year, month, day }: CalendarDate): string {
  return [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

function dateNumber({ year, month, day }: CalendarDate) {
  return year * 10000 + month * 100 + day;
}

function parseStoryDate(value: string): { date: CalendarDate; precision: CalendarScale } | null {
  const text = value.trim();
  const split = text.search(/[T ]/i);
  const bare = split === -1 ? text : text.slice(0, split);
  const chinese = chineseDate.exec(bare);
  const numeric = numericDate.exec(bare);
  if (!chinese && !numeric) return null;
  const year = Number(chinese?.[1] ?? numeric?.[1]);
  const monthText = chinese?.[2] ?? numeric?.[3];
  const dayText = chinese?.[3] ?? numeric?.[4];
  const month = Number(monthText ?? 1);
  const day = Number(dayText ?? 1);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > monthLength(year, month)) return null;
  if (split !== -1 && (!dayText || !timeSuffix.test(text.slice(split)))) return null;
  return { date: { year, month, day }, precision: dayText ? "day" : monthText ? "month" : "year" };
}

export function calendarWindow(date: CalendarDate, scale: CalendarScale): CalendarSpan {
  const { year, month } = date;
  if (scale === "year") return { start: { year, month: 1, day: 1 }, end: { year, month: 12, day: 31 } };
  if (scale === "month") return { start: { year, month, day: 1 }, end: { year, month, day: monthLength(year, month) } };
  return { start: date, end: date };
}

function coarser(first: CalendarScale, second: CalendarScale): CalendarScale {
  return scales[Math.min(scales.indexOf(first), scales.indexOf(second))];
}

/** 将能确定的故事时间投影到只读公历窗口。首尾包含，未知的精度和历法保留原文。 */
export function storyDateSpan(event: NovelTimelineEvent): (CalendarSpan & { precision: CalendarScale }) | null {
  if (event.timeKind !== "absolute" && event.timeKind !== "interval") return null;
  if (!gregorianCalendars.has(event.calendarRef.trim().toLowerCase())) return null;
  const declared = event.timePrecision;
  if (declared === "era" || declared === "unknown") return null;
  const scale = declared === "year" || declared === "month" ? declared : "day";
  const first = parseStoryDate(event.startValue);
  if (!first) return null;
  const firstPrecision = coarser(scale, first.precision);
  const firstWindow = calendarWindow(first.date, firstPrecision);
  if (event.timeKind === "absolute") return { ...firstWindow, precision: firstPrecision };

  const last = parseStoryDate(event.endValue);
  if (!last || dateNumber(first.date) > dateNumber(calendarWindow(last.date, last.precision).end)) return null;
  const lastPrecision = coarser(scale, last.precision);
  return { start: firstWindow.start, end: calendarWindow(last.date, lastPrecision).end, precision: coarser(firstPrecision, lastPrecision) };
}

export function spansOverlap(first: CalendarSpan, second: CalendarSpan): boolean {
  return dateNumber(first.start) <= dateNumber(second.end) && dateNumber(second.start) <= dateNumber(first.end);
}

export function calendarBins(date: CalendarDate, scale: CalendarScale) {
  if (scale === "day") return [{ date, label: `${date.day}日`, span: calendarWindow(date, "day") }];
  const byMonth = scale === "year";
  const count = byMonth ? 12 : monthLength(date.year, date.month);
  return Array.from({ length: count }, (_, index) => {
    const n = index + 1;
    const start = { year: date.year, month: byMonth ? n : date.month, day: byMonth ? 1 : n };
    return { date: start, label: byMonth ? `${n}月` : `${n}日`, span: calendarWindow(start, byMonth ? "month" : "day") };
  });
}

export function shiftCalendarDate(date: CalendarDate, scale: CalendarScale, delta: number): CalendarDate {
  const target = new Date(0);
  // UTCFullYear 也能表示 0001–0099 年，Date.UTC 会将这段年份解释为 1900–1999 年。
  target.setUTCFullYear(date.year + (scale === "year" ? delta : 0),
    date.month - 1 + (scale === "month" ? delta : 0), scale === "day" ? date.day + delta : 1);
  const year = target.getUTCFullYear();
  if (year < 1 || year > 9999) return date;
  const month = target.getUTCMonth() + 1;
  const day = scale === "day" ? target.getUTCDate() : Math.min(date.day, monthLength(year, month));
  return { year, month, day };
}
