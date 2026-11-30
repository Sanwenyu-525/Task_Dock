import { describe, expect, it } from "vitest";

import {
  DEFAULT_COL_WIDTHS,
  DEFAULT_TRAIL_GHOST,
  GRID_CHROME,
  MAX_COL_WIDTHS,
  MAX_TRAIL_GHOST,
  MIN_COL_WIDTHS,
  MIN_TRAIL_GHOST,
  applyBoundaryDrag,
  applyTrailDrag,
  effectiveColWidth,
  normalizeColWidths,
  trailPadFor,
} from "./columnWidths";

describe("applyBoundaryDrag：time-size 边界", () => {
  it("光标右移：左列（日期）变宽、右列（大小）变窄，总宽恒定", () => {
    const { widths, applied } = applyBoundaryDrag(1300, {}, "time-size", 20);
    expect(applied).toBe(20);
    expect(widths).toEqual({ time: 138, size: 56 });
    expect(widths.time! + widths.size!).toBe(DEFAULT_COL_WIDTHS.time + DEFAULT_COL_WIDTHS.size);
  });

  it("光标左移：左列变窄、右列变宽", () => {
    const { widths } = applyBoundaryDrag(1300, {}, "time-size", -30);
    expect(widths).toEqual({ time: 88, size: 106 });
  });

  it("两侧列各自钳制上下限；位移停在钳制点", () => {
    // 日期列已在上限：向右拖位移为 0，返回原宽（调用方以 applied===0 免提交）。
    const atMax = { time: MAX_COL_WIDTHS.time, size: 100 };
    const { widths, applied } = applyBoundaryDrag(1300, atMax, "time-size", 50);
    expect(applied).toBe(0);
    expect(widths).toEqual({ time: MAX_COL_WIDTHS.time, size: 100 });
    // 大小列已在下限：向左拖时大小列回升、日期列变窄，位移被日期列下限钳制。
    const atMin = { size: MIN_COL_WIDTHS.size };
    const left = applyBoundaryDrag(1300, atMin, "time-size", -50);
    expect(left.applied).toBe(-(DEFAULT_COL_WIDTHS.time - MIN_COL_WIDTHS.time));
    expect(left.widths).toEqual({ time: MIN_COL_WIDTHS.time, size: MIN_COL_WIDTHS.size + 46 });
    // 大小列钳到下限时位移被截断：向右拖到大小列最小宽，日期列随之变宽。
    const mid = applyBoundaryDrag(1300, {}, "time-size", 100);
    expect(mid.applied).toBe(DEFAULT_COL_WIDTHS.size - MIN_COL_WIDTHS.size);
    expect(mid.widths).toEqual({ time: DEFAULT_COL_WIDTHS.time + 28, size: MIN_COL_WIDTHS.size });
  });

  it("位移按整数取整", () => {
    const { widths } = applyBoundaryDrag(1300, {}, "time-size", 12.6);
    expect(widths).toEqual({ time: 131, size: 63 });
  });
});

describe("applyBoundaryDrag：size-type 边界", () => {
  it("大小列变宽、类型列变窄（类型列很快撞下限 40）", () => {
    // 类型列默认 56，右移 20 只剩 36 < 下限 40 → 位移钳到 16。
    const { widths, applied } = applyBoundaryDrag(1300, {}, "size-type", 20);
    expect(applied).toBe(DEFAULT_COL_WIDTHS.type - MIN_COL_WIDTHS.type);
    expect(widths).toEqual({ size: 92, type: 40 });
  });
});

describe("applyTrailDrag / trailPadFor：行尾留白竖线（不是列边界）", () => {
  it("线随光标走：右拖 → 留白变窄、左拖 → 留白变宽", () => {
    const right = applyTrailDrag(DEFAULT_TRAIL_GHOST, 6);
    expect(right.applied).toBe(6);
    expect(right.ghost).toBe(DEFAULT_TRAIL_GHOST - 6);
    const left = applyTrailDrag(DEFAULT_TRAIL_GHOST, -10);
    expect(left.applied).toBe(-10);
    expect(left.ghost).toBe(DEFAULT_TRAIL_GHOST + 10);
  });

  it("钳制在 4-120，位移停在钳制点", () => {
    expect(applyTrailDrag(DEFAULT_TRAIL_GHOST, 999).ghost).toBe(MIN_TRAIL_GHOST);
    expect(applyTrailDrag(100, -999).ghost).toBe(MAX_TRAIL_GHOST);
    // 无位移时 applied 0（调用方据此免写盘）。
    expect(applyTrailDrag(MIN_TRAIL_GHOST, 12).applied).toBe(0);
  });

  it("预留带随留白外扩（左隙恒定），默认版式仍是 44", () => {
    expect(trailPadFor(DEFAULT_TRAIL_GHOST)).toBe(44);
    expect(trailPadFor(40)).toBe(68);
    // 留白调小于默认：预留带不减（左隙变宽，按钮不越界）。
    expect(trailPadFor(MIN_TRAIL_GHOST)).toBe(44);
  });
});

describe("applyBoundaryDrag：name-time 边界（名称列弹性）", () => {
  it("右列（日期）随位移反向变化，名称列不落存储", () => {
    const { widths } = applyBoundaryDrag(1300, {}, "name-time", -40);
    expect(widths).toEqual({ time: DEFAULT_COL_WIDTHS.time + 40 });
    expect("name" in widths).toBe(false);
  });

  it("名称保底约束：容器富余时日期列变宽受名称保底钳制", () => {
    // 日期列自身下限 72 先钳住位移（hi = 118-72 = 46），名称保底有余量不构成约束。
    const wide = applyBoundaryDrag(1300, {}, "name-time", 800);
    expect(wide.applied).toBe(46);
    expect(wide.widths).toEqual({ time: MIN_COL_WIDTHS.time });
    // 容器紧张（名称 51 < 保底 96）：右拖被抬到把名称补回保底的位移。
    // nameNow = 400-99-250 = 51 → lo = 96-51 = 45 > delta 30 → applied = 45。
    const tight = applyBoundaryDrag(400, {}, "name-time", 30);
    expect(tight.applied).toBe(45);
    expect(tight.widths).toEqual({ time: DEFAULT_COL_WIDTHS.time - 45 });
    // 容器 0（极端）：名称保底不可能满足，位移钳到日期列自身下限。
    const zero = applyBoundaryDrag(0, {}, "name-time", 8);
    expect(zero.applied).toBe(DEFAULT_COL_WIDTHS.time - MIN_COL_WIDTHS.time);
    expect(zero.widths).toEqual({ time: MIN_COL_WIDTHS.time });
  });
});

describe("normalizeColWidths / effectiveColWidth", () => {
  it("保留合法列宽并取整", () => {
    expect(normalizeColWidths({ time: 150.4, size: 90 })).toEqual({ time: 150, size: 90 });
  });

  it("非法/越界列丢弃，全非法返回 undefined", () => {
    expect(normalizeColWidths({ time: 10, size: "big", type: Number.NaN })).toBeUndefined();
    expect(normalizeColWidths({ time: 9999 })).toBeUndefined();
    expect(normalizeColWidths("x")).toBeUndefined();
    expect(normalizeColWidths(null)).toBeUndefined();
    expect(normalizeColWidths([150])).toBeUndefined();
  });

  it("未定制列回默认，定制列用用户值", () => {
    expect(effectiveColWidth({}, "time")).toBe(DEFAULT_COL_WIDTHS.time);
    expect(effectiveColWidth({ time: 200 }, "time")).toBe(200);
  });
});

describe("常量与 files.css 对齐", () => {
  it("chrome = 左内边距 8 + 行尾预留带 44 + 图标 15 + 4×8 列距", () => {
    expect(GRID_CHROME).toBe(99);
  });

  it("类型列默认宽只够放扩展名与「文件夹」（56）", () => {
    expect(DEFAULT_COL_WIDTHS.type).toBe(56);
    expect(DEFAULT_COL_WIDTHS.type).toBeGreaterThan(MIN_COL_WIDTHS.type);
  });
});
