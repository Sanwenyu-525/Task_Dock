//! 桌面层纯函数：分钟对齐节奏、时钟格式、工作区留白、专注倒计时格式。

import { describe, expect, it } from "vitest";
import {
  LAYER_SCENES,
  formatClock,
  formatPercent,
  formatRemaining,
  isDueOnDay,
  monthKey,
  msUntilNextMinute,
  remainingMs,
  todayAgendaTasks,
  workAreaInsets,
  zoneCounts,
} from "./layerModel";

describe("msUntilNextMinute", () => {
  it("waits a full minute right on the boundary and never schedules 0ms", () => {
    expect(msUntilNextMinute(0)).toBe(60_000);
    expect(msUntilNextMinute(60_000)).toBe(60_000);
  });

  it("aligns to the next minute boundary", () => {
    expect(msUntilNextMinute(1_000)).toBe(59_000);
    expect(msUntilNextMinute(59_000)).toBe(1_000);
  });

  it("clamps the floor so a boundary hit cannot spin", () => {
    expect(msUntilNextMinute(59_999)).toBe(50);
  });

  it("handles negative clocks", () => {
    expect(msUntilNextMinute(-1_000)).toBe(1_000);
  });
});

describe("formatClock", () => {
  it("returns hour and minute plus a short date", () => {
    const label = formatClock(new Date(2026, 11, 19, 9, 5).getTime(), "zh-CN");
    expect(label.time).toBe("09:05");
    expect(label.date).toBe("12月19日周六");
    const english = formatClock(new Date(2026, 11, 19, 9, 5).getTime(), "en-US");
    expect(english.time).toMatch(/9:05/);
    expect(english.date).toBe("Sat, Dec 19");
  });
});

describe("workAreaInsets", () => {
  it("turns the physical work area into css insets for the covered taskbar strip", () => {
    expect(workAreaInsets([0, 0, 1920, 1040], { width: 1920, height: 1080, dpr: 1 })).toEqual({
      right: 0,
      bottom: 40,
      top: 0,
    });
  });

  it("divides by the device pixel ratio", () => {
    // 2560×1440 的逻辑屏、125% 缩放：任务栏占 100 物理像素，折合 80 CSS 像素。
    expect(
      workAreaInsets([0, 0, 3200, 1700], { width: 2560, height: 1440, dpr: 1.25 }),
    ).toEqual({ right: 0, bottom: 80, top: 0 });
  });

  it("keeps top inset when the work area starts below the screen top", () => {
    expect(workAreaInsets([0, 60, 1920, 1080], { width: 1920, height: 1080, dpr: 1 })).toEqual({
      right: 0,
      bottom: 0,
      top: 60,
    });
  });

  it("falls back to no inset when the work area is unknown", () => {
    expect(workAreaInsets(null, { width: 1920, height: 1080, dpr: 1 })).toEqual({ right: 0, bottom: 0, top: 0 });
  });

  it("never produces negative or oversized insets", () => {
    expect(workAreaInsets([0, 0, 4000, 4000], { width: 1920, height: 1080, dpr: 1 })).toEqual({
      right: 0,
      bottom: 0,
      top: 0,
    });
    expect(workAreaInsets([0, 0, 0, 0], { width: 1920, height: 1080, dpr: 1 })).toEqual({
      right: 1920,
      bottom: 1080,
      top: 0,
    });
  });
});

describe("remainingMs / formatRemaining", () => {
  it("only decrements while focusing or on break", () => {
    const running = { state: "focusing", remaining_ms: 60_000 };
    expect(remainingMs(running, 1_000, 11_000)).toBe(50_000);
    expect(remainingMs(running, 1_000, 100_000)).toBe(0);
    expect(remainingMs({ state: "paused", remaining_ms: 60_000 }, 0, 50_000)).toBe(60_000);
    expect(remainingMs(null, 0, 50_000)).toBeNull();
  });

  it("formats mm:ss and h:mm:ss", () => {
    expect(formatRemaining(65_000)).toBe("01:05");
    expect(formatRemaining(3_665_000)).toBe("1:01:05");
    expect(formatRemaining(null)).toBe("--:--");
  });

  it("keeps the agreed scene order", () => {
    expect([...LAYER_SCENES]).toEqual(["daily", "coding", "writing", "focus"]);
  });
});

describe("zoneCounts", () => {
  it("counts real desktop files by zone and ignores unknown zones", () => {
    const items = [
      { zone: "dev" },
      { zone: "docs" },
      { zone: "dev" },
      { zone: "apps" },
      { zone: "inbox" },
      { zone: "desktop" },
    ] as never[];
    expect(zoneCounts(items)).toEqual({ dev: 2, docs: 1, apps: 1, inbox: 1 });
  });
});

describe("todayAgendaTasks / isDueOnDay", () => {
  const now = new Date(2026, 11, 20, 12, 0);
  const iso = (h: number) => new Date(2026, 11, 20, h, 0).toISOString();

  it("matches the same local day and rejects invalid times", () => {
    expect(isDueOnDay(iso(9), now)).toBe(true);
    expect(isDueOnDay("not-a-date", now)).toBe(false);
  });

  it("puts pending tasks first and counts done across the whole today list", () => {
    const tasks = [
      { id: "a", title: "已完成", due_at: iso(9), status: "done", priority: 1, category: "" },
      { id: "b", title: "待办", due_at: iso(10), status: "pending", priority: 1, category: "" },
      { id: "c", title: "已取消", due_at: iso(11), status: "cancelled", priority: 1, category: "" },
      { id: "d", title: "明天", due_at: new Date(2026, 11, 21, 9).toISOString(), status: "pending", priority: 1, category: "" },
    ];
    const today = todayAgendaTasks(tasks, now);
    expect(today.total).toBe(3);
    expect(today.done).toBe(2);
    expect(today.items.map((task) => task.id)).toEqual(["b", "a", "c"]);
  });
});

describe("monthKey / formatPercent", () => {
  it("builds YYYY-MM", () => {
    expect(monthKey(new Date(2026, 0, 5))).toBe("2026-01");
    expect(monthKey(new Date(2026, 11, 20))).toBe("2026-12");
  });

  it("renders rounded percent and -- for missing samples", () => {
    expect(formatPercent(42.4)).toBe("42%");
    expect(formatPercent(null)).toBe("--");
    expect(formatPercent(undefined)).toBe("--");
  });
});