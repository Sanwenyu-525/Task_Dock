// 选区几何纯函数单测：坐标→字符偏移、段首缩进换算、拖选夹紧与菜单定位。
import { describe, expect, it } from "vitest";

import {
  clampDragRange,
  displayOffsetToRaw,
  offsetAtPointInLayout,
  rawOffsetToDisplay,
  rawRangeToDisplay,
  selectionMenuBox,
  type TextLineBox,
} from "../novelSelection";

const lines: TextLineBox[] = [
  { text: "　　第一行文字", x: 0, y: 0, width: 140, height: 24 },
  { text: "第二行文字", x: 0, y: 24, width: 100, height: 24 },
];

describe("offsetAtPointInLayout", () => {
  it("按行与行内比例换算字符偏移；上下越界夹到段首 / 段尾", () => {
    expect(offsetAtPointInLayout(lines, 0, -10, 15)).toBe(0);
    expect(offsetAtPointInLayout(lines, 0, 10, 15)).toBe(0);
    expect(offsetAtPointInLayout(lines, 70, 10, 15)).toBe(4);
    expect(offsetAtPointInLayout(lines, 999, 10, 15)).toBe(7);
    expect(offsetAtPointInLayout(lines, 50, 30, 15)).toBe(10);
    expect(offsetAtPointInLayout(lines, 999, 30, 15)).toBe(12);
    expect(offsetAtPointInLayout(lines, 0, 99, 15)).toBe(15);
    expect(offsetAtPointInLayout([], 10, 10, 15)).toBe(0);
    expect(offsetAtPointInLayout(lines, 10, 10, 0)).toBe(0);
  });

  it("宽度为 0 的行按行首处理", () => {
    const zero: TextLineBox[] = [{ text: "甲", x: 5, y: 0, width: 0, height: 20 }];
    expect(offsetAtPointInLayout(zero, 99, 10, 1)).toBe(0);
  });
});

describe("缩进与原文范围换算", () => {
  it("显示偏移扣缩进 / 加缩进并夹紧", () => {
    expect(displayOffsetToRaw(2, 5)).toBe(0);
    expect(displayOffsetToRaw(5, 5)).toBe(3);
    expect(displayOffsetToRaw(99, 5)).toBe(5);
    expect(displayOffsetToRaw(0, 5)).toBe(0);
    expect(rawOffsetToDisplay(3, 5)).toBe(5);
    expect(rawOffsetToDisplay(99, 5)).toBe(7);
    expect(rawRangeToDisplay({ start: 1, end: 4 }, 5)).toEqual({ start: 3, end: 6 });
    expect(rawRangeToDisplay({ start: 2, end: 2 }, 5)).toBeNull();
    expect(rawRangeToDisplay(null, 5)).toBeNull();
  });

  it("clampDragRange 排序、夹紧，空选区自动扩 1 字", () => {
    expect(clampDragRange(6, 2, 5)).toEqual({ start: 2, end: 5 });
    expect(clampDragRange(3, 3, 5)).toEqual({ start: 3, end: 4 });
    expect(clampDragRange(5, 5, 5)).toEqual({ start: 4, end: 5 });
    expect(clampDragRange(2, 2, 0)).toEqual({ start: 0, end: 0 });
  });
});

describe("selectionMenuBox", () => {
  it("首行选区上方空间不足时放下方；后续行优先放上方；水平夹在段内", () => {
    const firstLine = selectionMenuBox(lines, 2, 4, 320, 140, 34);
    expect(firstLine.placement).toBe("below");
    expect(firstLine.top).toBe(30);
    expect(firstLine.left).toBeGreaterThanOrEqual(4);
    expect(firstLine.left).toBeLessThanOrEqual(320 - 140 - 4);

    const secondLine = selectionMenuBox(
      [
        { text: "　　第一行文字", x: 0, y: 40, width: 140, height: 24 },
        { text: "第二行文字", x: 0, y: 64, width: 100, height: 24 },
      ],
      2,
      5,
      320,
      140,
      34,
    );
    expect(secondLine.placement).toBe("above");
    expect(secondLine.top).toBe(0);

    const rightEdge = selectionMenuBox(lines, 7, 7, 200, 140, 34);
    expect(rightEdge.left).toBe(56);
    expect(selectionMenuBox([], 0, 1, 320)).toEqual({ left: 4, top: 0, placement: "below" });
  });
});