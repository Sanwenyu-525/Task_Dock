//! 桌面层纯函数：分钟对齐节奏、时钟格式、工作区留白。

import { describe, expect, it } from "vitest";
import { formatClock, msUntilNextMinute, workAreaInsets } from "./layerModel";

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
    });
  });

  it("divides by the device pixel ratio", () => {
    // 2560×1440 的逻辑屏、125% 缩放：任务栏占 100 物理像素，折合 80 CSS 像素。
    expect(
      workAreaInsets([0, 0, 3200, 1700], { width: 2560, height: 1440, dpr: 1.25 }),
    ).toEqual({ right: 0, bottom: 80 });
  });

  it("falls back to no inset when the work area is unknown", () => {
    expect(workAreaInsets(null, { width: 1920, height: 1080, dpr: 1 })).toEqual({ right: 0, bottom: 0 });
  });

  it("never produces negative or oversized insets", () => {
    expect(workAreaInsets([0, 0, 4000, 4000], { width: 1920, height: 1080, dpr: 1 })).toEqual({
      right: 0,
      bottom: 0,
    });
    expect(workAreaInsets([0, 0, 0, 0], { width: 1920, height: 1080, dpr: 1 })).toEqual({
      right: 1920,
      bottom: 1080,
    });
  });
});
