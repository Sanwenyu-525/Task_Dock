import { describe, expect, it } from "vitest";
import { emptyEventDraft, type NovelTimelineEvent } from "./timelineScene";
import { calendarBins, calendarDateKey, calendarWindow, shiftCalendarDate, spansOverlap, storyDateSpan } from "./timelineCalendar";

function event(startValue: string, overrides: Partial<NovelTimelineEvent> = {}): NovelTimelineEvent {
  return { ...emptyEventDraft(), id: "event", projectId: "book", createdAt: "", updatedAt: "",
    timeKind: "absolute", timePrecision: "day", startValue, ...overrides };
}
const leapDay = { year: 2024, month: 2, day: 29 };

describe("故事公历的只读投影", () => {
  it.each(["2024-02-29", "2024/2/29", "2024年2月29日", "2024-02-29T23:30:00.500-08:00"])(
    "按作者写出的日期定位 %s", raw => {
      expect(storyDateSpan(event(raw))).toEqual({ start: leapDay, end: leapDay, precision: "day" });
    },
  );
  it.each(["2023-02-29", "1900-02-29", "2024-04-31", "0000", "02/03/04", "2024/02-29",
    "2024-02-29正文", "2024-02-29T25:30", "2024-02-29T10:99Z", "2024年春", "2024-02 09:30"])(
    "不把非法或含糊的时间放上刻度：%s", raw => expect(storyDateSpan(event(raw))).toBeNull(),
  );
  it.each(["公历", "阳历", "格里高利历", "Gregorian", " ISO 8601 "])("识别公历标记 %s", calendarRef => {
    expect(storyDateSpan(event("2000-02-29", { calendarRef }))?.start.day).toBe(29);
  });
  it("不从相对时间、其他历法、未知时间或叙事章节推算发生日", () => {
    for (const row of [event("2024-02-29", { timeKind: "relative", relativeOffset: "三天后" }),
      event("2024-02-29", { timeKind: "unknown" }), event("2024-02-29", { calendarRef: "霜降历" }),
      event("2024-02-29", { timePrecision: "unknown" }), event("2024-02-29", { timePrecision: "era" })]) {
      expect(storyDateSpan(row)).toBeNull();
    }
  });
  it("原文和声明精度取较粗者，保留诚实的年、月窗口", () => {
    expect(storyDateSpan(event("2024年"))).toEqual({ ...calendarWindow(leapDay, "year"), precision: "year" });
    for (const row of [event("2024年2月"), event("2024-02-29", { timePrecision: "month" })]) {
      expect(storyDateSpan(row)).toEqual({ ...calendarWindow(leapDay, "month"), precision: "month" });
    }
  });
  it("区间包含首尾，不把明确的结束日扩大成整月", () => {
    const span = storyDateSpan(event("2024年2月", { timeKind: "interval", endValue: "2024-03-02" }))!;
    expect(span.precision).toBe("month");
    expect(calendarDateKey(span.start)).toBe("2024-02-01");
    expect(calendarDateKey(span.end)).toBe("2024-03-02");
    expect(spansOverlap(span, calendarWindow({ year: 2024, month: 3, day: 2 }, "day"))).toBe(true);
    expect(spansOverlap(span, calendarWindow({ year: 2024, month: 3, day: 3 }, "day"))).toBe(false);
    for (const endValue of ["", "去年", "2024-02-25"]) {
      expect(storyDateSpan(event("2024-02-29", { timeKind: "interval", endValue, timePrecision: "year" }))).toBeNull();
    }
  });
});

describe("日历导航", () => {
  it("年有十二个月，月的天数符合公历闰年规则", () => {
    const months = calendarBins(leapDay, "year");
    expect(months).toHaveLength(12);
    expect(months[1].span.end).toEqual(leapDay);
    for (const [year, days] of [[4, 29], [100, 28], [400, 29], [1900, 28], [2000, 29]]) {
      expect(calendarBins({ year, month: 2, day: 1 }, "month")).toHaveLength(days);
    }
    expect(calendarBins(leapDay, "day")[0].span).toEqual({ start: leapDay, end: leapDay });
  });
  it("跨年、月底和闰年按真实日历移动，不受时区或早年偏移影响", () => {
    expect(shiftCalendarDate(leapDay,"day",1)).toEqual({year:2024,month:3,day:1});
    expect(shiftCalendarDate(leapDay,"year",1)).toEqual({year:2025,month:2,day:28});
    expect(shiftCalendarDate({year:2024,month:1,day:31},"month",1)).toEqual(leapDay);
    expect(calendarDateKey(shiftCalendarDate({year:100,month:1,day:1},"day",-1))).toBe("0099-12-31");
  });
  it("到达表示边界后停留在当前窗口", () => {
    for (const scale of ["year","month","day"] as const) {
      for (const [date, delta] of [[{year:1,month:1,day:1},-1],[{year:9999,month:12,day:31},1]] as const) {
        expect(shiftCalendarDate(date,scale,delta)).toEqual(date);
      }
    }
  });
});
