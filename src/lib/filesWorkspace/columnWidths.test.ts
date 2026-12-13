import { describe, expect, it } from "vitest";

import {
  DEFAULT_COL_WIDTHS,
  DEFAULT_TRAIL_GHOST,
  GRID_CHROME,
  MAX_COL_WIDTHS,
  MAX_TRAIL_GHOST,
  MIN_COL_WIDTHS,
  MIN_NAME_WIDTH,
  MIN_TRAIL_GHOST,
  applyBoundaryDrag,
  applyTrailResize,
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

describe("applyBoundaryDrag：窄窗格的名称与日期分隔线", () => {
  it("从 CSS 可见宽度 96px 开始拖动，不等默认宽度 118px 被消耗完", () => {
    expect(applyBoundaryDrag(360, {}, "name-time", 8)).toEqual({
      widths: { time: 88 },
      applied: 8,
    });
    expect(applyBoundaryDrag(360, { time: 152 }, "name-time", -8)).toEqual({
      widths: {},
      applied: 0,
    });
    expect(applyBoundaryDrag(360, { time: 88 }, "name-time", -20)).toEqual({
      widths: { time: 96 },
      applied: -8,
    });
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

describe("trailPadFor：行尾预留带", () => {
  it("预留带随留白外扩（左隙恒定），默认版式仍是 44", () => {
    expect(trailPadFor(DEFAULT_TRAIL_GHOST)).toBe(44);
    expect(trailPadFor(40)).toBe(68);
    // 留白调小于默认：预留带不减（左隙变宽，按钮不越界）。
    expect(trailPadFor(MIN_TRAIL_GHOST)).toBe(44);
  });
});

describe("applyTrailResize：行尾竖线按列最小宽度级联压缩（2026-11-30 用户口径）", () => {
  /** 表头内容盒宽 900：名称列 = 900-55-44-118-76-56 = 551。 */
  const HEAD = 900;
  const NAME = HEAD - 55 - 44 - DEFAULT_COL_WIDTHS.time - DEFAULT_COL_WIDTHS.size - DEFAULT_COL_WIDTHS.type;
  const nameOf = (widths: { time: number; size: number; type: number }, ghost: number) =>
    HEAD - 55 - trailPadFor(ghost) - widths.time - widths.size - widths.type;

  it.each([
    [560.25, { type: 48 }],
    [560, { size: 68 }],
    [440, { time: 110 }],
    [360, { time: 88 }],
  ])("表头宽 %dpx 时先缩最右可见列", (headWidth, widths) => {
    expect(applyTrailResize(headWidth, {}, DEFAULT_TRAIL_GHOST, -8)).toEqual({
      widths,
      ghost: 24,
      applied: -8,
    });
  });

  it("最窄栏从实际显示的 96px 压缩日期，回拖恢复压缩前的自定义宽度", () => {
    const base = { time: 150, size: 100, type: 80 };
    const shrunk = applyTrailResize(360, base, DEFAULT_TRAIL_GHOST, -24);
    expect(shrunk.widths).toEqual({ time: 72 });
    const restored = applyTrailResize(360, { ...base, ...shrunk.widths }, shrunk.ghost, 24, base);
    expect(restored.widths).toEqual({ time: 150 });
    expect(restored.ghost).toBe(DEFAULT_TRAIL_GHOST);
  });

  it("线向左：先压类型列，类型到下限才改压大小列；名称列不动", () => {
    // 位移 8 < 类型可压缩量 16：只有类型 56→48，其余列与名称原样。
    const step8 = applyTrailResize(HEAD, {}, DEFAULT_TRAIL_GHOST, -8);
    expect(step8.applied).toBe(-8);
    expect(step8.ghost).toBe(24);
    expect(step8.widths).toEqual({ type: 48 });
    expect(nameOf({ ...DEFAULT_COL_WIDTHS, type: 48 }, 24)).toBe(NAME);

    // 位移 20：类型先到下限 40（吃掉 16），剩余 4 转压大小列（76→72）。
    const step20 = applyTrailResize(HEAD, {}, DEFAULT_TRAIL_GHOST, -20);
    expect(step20.widths).toEqual({ type: 40, size: 72 });
    expect(step20.ghost).toBe(36);
    expect(nameOf({ ...DEFAULT_COL_WIDTHS, type: 40, size: 72 }, 36)).toBe(NAME);

    // 位移 90：类型 16 + 大小 28 + 日期 46 全部吃满，名称仍 551。
    const step90 = applyTrailResize(HEAD, {}, DEFAULT_TRAIL_GHOST, -90);
    expect(step90.widths).toEqual({ type: 40, size: 48, time: 72 });
    expect(step90.ghost).toBe(106);
    expect(nameOf({ ...step90.widths } as typeof DEFAULT_COL_WIDTHS, 106)).toBe(NAME);
  });

  it("三列都到下限后剩余位移由名称列吸收（名称保底不被压穿）", () => {
    const full = applyTrailResize(HEAD, {}, DEFAULT_TRAIL_GHOST, -104);
    expect(full.widths).toEqual({ type: 40, size: 48, time: 72 });
    expect(full.ghost).toBe(MAX_TRAIL_GHOST);
    // 名称 = 551 - 14；不低于 MIN_NAME_WIDTH。
    expect(nameOf({ ...full.widths } as typeof DEFAULT_COL_WIDTHS, full.ghost)).toBe(NAME - 14);
    expect(nameOf({ ...full.widths } as typeof DEFAULT_COL_WIDTHS, full.ghost)).toBeGreaterThanOrEqual(
      MIN_NAME_WIDTH,
    );
  });

  it("列区没有可压缩空间时线停在容量点，继续拖不再移动", () => {
    // 只显示日期和名称，名称正好 251-39-44-72 = 96。
    const atFloor = applyTrailResize(
      251,
      { type: MIN_COL_WIDTHS.type, size: MIN_COL_WIDTHS.size, time: MIN_COL_WIDTHS.time },
      DEFAULT_TRAIL_GHOST,
      -40,
    );
    expect(atFloor.applied).toBe(0);
    expect(atFloor.ghost).toBe(DEFAULT_TRAIL_GHOST);
    expect(atFloor.widths).toEqual({});
  });

  it("线向右：按压缩前基线回涨（先类型、再大小、最后日期），不把最右列涨过原宽", () => {
    const shrunk = { type: 40, size: 48, time: 72 };
    const ghost = MAX_TRAIL_GHOST;
    const base = DEFAULT_COL_WIDTHS;
    const grown = applyTrailResize(HEAD, shrunk, ghost, 20, base);
    // 类型列先回到它压缩前的 56（+16），剩余 4 给大小列（48→52）。
    expect(grown.widths).toEqual({ type: 56, size: 52 });
    expect(grown.ghost).toBe(100);

    // 回拖 104（116→16）：三列都回到基线，不再继续涨到 MAX（旧实现会得到 type 144）。
    const full = applyTrailResize(HEAD, shrunk, ghost, MAX_TRAIL_GHOST - DEFAULT_TRAIL_GHOST, base);
    expect(full.widths).toEqual({ type: 56, size: 76, time: 118 });
    expect(full.ghost).toBe(DEFAULT_TRAIL_GHOST);
    expect(nameOf(full.widths as typeof DEFAULT_COL_WIDTHS, full.ghost)).toBe(NAME);
  });

  it("线向右但没有压缩基线：固定列不回涨，只让名称列吸收预留带收缩", () => {
    const shrunk = { type: 40, size: 48, time: 72 };
    const grown = applyTrailResize(HEAD, shrunk, MAX_TRAIL_GHOST, 104, null);
    expect(grown.widths).toEqual({});
    expect(grown.ghost).toBe(DEFAULT_TRAIL_GHOST);
  });

  it("从窄栏回到默认留白时也恢复先前压缩的隐藏列", () => {
    const shrunk = { time: 110, size: 48, type: 40 };
    const restored = applyTrailResize(420, shrunk, 68, 52, DEFAULT_COL_WIDTHS);
    expect(restored.widths).toEqual(DEFAULT_COL_WIDTHS);
    expect(restored.ghost).toBe(DEFAULT_TRAIL_GHOST);
  });

  it("4–16px 死区内线跟手但列宽不变（预留带仍为 44）", () => {
    const inDeadZone = applyTrailResize(HEAD, {}, 10, -4);
    expect(inDeadZone.ghost).toBe(14);
    expect(inDeadZone.widths).toEqual({});
    expect(inDeadZone.applied).toBe(-4);
    const right = applyTrailResize(HEAD, {}, 10, 6);
    expect(right.ghost).toBe(MIN_TRAIL_GHOST);
    expect(right.widths).toEqual({});
  });

  it("超过行尾留白上下限时，分隔线停在钳制点", () => {
    expect(applyTrailResize(HEAD, {}, DEFAULT_TRAIL_GHOST, 999).ghost).toBe(MIN_TRAIL_GHOST);
    expect(applyTrailResize(HEAD, {}, 100, -999).ghost).toBe(MAX_TRAIL_GHOST);
    expect(applyTrailResize(HEAD, {}, MIN_TRAIL_GHOST, 12).applied).toBe(0);
  });

  it("非法/零宽几何：不产生位移", () => {
    expect(applyTrailResize(0, {}, DEFAULT_TRAIL_GHOST, -40).applied).toBe(0);
    expect(applyTrailResize(HEAD, {}, DEFAULT_TRAIL_GHOST, Number.NaN).applied).toBe(0);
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
