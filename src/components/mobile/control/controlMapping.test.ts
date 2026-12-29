//! 远程控制输入映射：点击/长按/滑动归类、抽稀、滚轮方向与协议边界。

import { describe, expect, it } from "vitest";

import {
  LONG_PRESS_MAX_MS,
  LONG_PRESS_MIN_MS,
  SWIPE_MAX_POINTS,
  clamp01,
  classifyPointerGesture,
  controlEndedReasonKind,
  normalizeClientPoint,
  wheelToSwipe,
  type PointerSample,
} from "./controlMapping";

describe("normalizeClientPoint", () => {
  it("按显示矩形换算为 0..1 并夹紧边界", () => {
    const rect = { left: 100, top: 50, width: 200, height: 400 };
    expect(normalizeClientPoint(200, 250, rect)).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizeClientPoint(0, 999, rect)).toEqual({ x: 0, y: 1 });
  });

  it("无效矩形返回 null", () => {
    expect(normalizeClientPoint(1, 1, { left: 0, top: 0, width: 0, height: 10 })).toBeNull();
  });

  it("clamp01 拒绝 NaN/Infinity", () => {
    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(-2)).toBe(0);
  });
});

describe("classifyPointerGesture", () => {
  it("空序列返回 null", () => {
    expect(classifyPointerGesture([])).toBeNull();
  });

  it("短按且未移动 → tap（坐标取起点）", () => {
    const input = classifyPointerGesture([
      { x: 0.25, y: 0.75, t: 1000 },
      { x: 0.253, y: 0.752, t: 1120 },
    ]);
    expect(input).toEqual({ t: "tap", x: 0.25, y: 0.75 });
  });

  it("按住 ≥600ms 且未移动 → long，ms 夹紧在 [600, 2000]", () => {
    const normal = classifyPointerGesture([
      { x: 0.4, y: 0.6, t: 1000 },
      { x: 0.401, y: 0.601, t: 1800 },
    ]);
    expect(normal).toEqual({ t: "long", x: 0.4, y: 0.6, ms: 800 });

    const tooLong = classifyPointerGesture([
      { x: 0.4, y: 0.6, t: 0 },
      { x: 0.4, y: 0.6, t: 9000 },
    ]);
    expect(tooLong).toEqual({ t: "long", x: 0.4, y: 0.6, ms: LONG_PRESS_MAX_MS });

    const justTriggered = classifyPointerGesture([
      { x: 0.4, y: 0.6, t: 0 },
      { x: 0.4, y: 0.6, t: LONG_PRESS_MIN_MS },
    ]);
    expect(justTriggered?.t).toBe("long");
  });

  it("移动超过阈值 → swipe，保留首尾并夹紧时长", () => {
    const input = classifyPointerGesture([
      { x: 0.5, y: 0.8, t: 1000 },
      { x: 0.5, y: 0.6, t: 1100 },
      { x: 0.5, y: 0.2, t: 1250 },
    ]);
    expect(input).toEqual({
      t: "swipe",
      pts: [
        [0.5, 0.8],
        [0.5, 0.6],
        [0.5, 0.2],
      ],
      ms: 250,
    });
  });

  it("瞬时拖动时长夹到最小 20ms，长拖动夹到最大 2000ms", () => {
    const fast = classifyPointerGesture([
      { x: 0.1, y: 0.1, t: 100 },
      { x: 0.9, y: 0.9, t: 100 },
    ]);
    expect(fast).toMatchObject({ t: "swipe", ms: 20 });

    const slow = classifyPointerGesture([
      { x: 0.1, y: 0.5, t: 0 },
      { x: 0.9, y: 0.5, t: 9000 },
    ]);
    expect(slow).toMatchObject({ t: "swipe", ms: 2000 });
  });

  it("超过 64 个采样时抽稀到 64 点且保留首尾", () => {
    const samples: PointerSample[] = [];
    for (let i = 0; i < 200; i += 1) {
      samples.push({ x: i / 199, y: 0.5, t: i * 5 });
    }
    const input = classifyPointerGesture(samples);
    expect(input?.t).toBe("swipe");
    if (input?.t !== "swipe") return;
    expect(input.pts.length).toBe(SWIPE_MAX_POINTS);
    expect(input.pts[0]).toEqual([0, 0.5]);
    expect(input.pts[input.pts.length - 1]).toEqual([1, 0.5]);
  });

  it("越界坐标被夹回 0..1", () => {
    const input = classifyPointerGesture([{ x: 1.5, y: -0.4, t: 0 }]);
    expect(input).toEqual({ t: "tap", x: 1, y: 0 });
  });
});

describe("wheelToSwipe", () => {
  it("过小或非法增量忽略", () => {
    expect(wheelToSwipe(0)).toBeNull();
    expect(wheelToSwipe(2)).toBeNull();
    expect(wheelToSwipe(Number.NaN)).toBeNull();
  });

  it("向下滚（deltaY>0）→ 手指从下往上滑", () => {
    const input = wheelToSwipe(120);
    expect(input?.t).toBe("swipe");
    if (input?.t !== "swipe") return;
    expect(input.pts[0][0]).toBe(0.5);
    expect(input.pts[1][0]).toBe(0.5);
    expect(input.pts[0][1]).toBeGreaterThan(input.pts[1][1]);
    expect(input.ms).toBeGreaterThanOrEqual(120);
    expect(input.ms).toBeLessThanOrEqual(600);
  });

  it("向上滚（deltaY<0）→ 手指从上往下滑，幅度有上限", () => {
    const input = wheelToSwipe(-5000);
    expect(input?.t).toBe("swipe");
    if (input?.t !== "swipe") return;
    expect(input.pts[0][1]).toBeLessThan(input.pts[1][1]);
    const distance = input.pts[1][1] - input.pts[0][1];
    expect(distance).toBeLessThanOrEqual(0.601);
    expect(distance).toBeGreaterThan(0.05);
  });
});

describe("controlEndedReasonKind", () => {
  it("已知结束原因原样返回，未知原因返回空串", () => {
    expect(controlEndedReasonKind("device_locked")).toBe("device_locked");
    expect(controlEndedReasonKind("auth_cancelled")).toBe("auth_cancelled");
    expect(controlEndedReasonKind("something_new")).toBe("");
    expect(controlEndedReasonKind(null)).toBe("");
  });
});