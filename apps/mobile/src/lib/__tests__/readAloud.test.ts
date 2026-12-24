import { describe, expect, it } from "vitest";

import {
  estimateReadAloudMs,
  nextReadAloudSpeed,
  paragraphIndexAtOffset,
  paragraphStartOffset,
  READ_ALOUD_SPEEDS,
  splitReadAloudParagraphs,
} from "../readAloud";

describe("splitReadAloudParagraphs", () => {
  it("按换行/空行分段、过滤空白，并保留去空白后的原始偏移", () => {
    const content = "  第一段。  \n\n第二段\n";
    expect(splitReadAloudParagraphs(content)).toEqual([
      { index: 0, text: "第一段。", start: 2, end: 6 },
      { index: 1, text: "第二段", start: 10, end: 13 },
    ]);
  });

  it("空内容和纯空白内容返回空数组", () => {
    expect(splitReadAloudParagraphs("")).toEqual([]);
    expect(splitReadAloudParagraphs(" \n\t\r\n ")).toEqual([]);
  });

  it("兼容 CRLF 和连续空行", () => {
    const paragraphs = splitReadAloudParagraphs("第一段\r\n\r\n\r\n第二段");
    expect(paragraphs.map((item) => item.text)).toEqual(["第一段", "第二段"]);
    expect(paragraphs[1].start).toBe(9);
  });
});

describe("paragraphIndexAtOffset", () => {
  it("空内容返回 -1", () => {
    expect(paragraphIndexAtOffset("", 0)).toBe(-1);
  });

  it("光标在段内、段尾和段落间空行时归到当前/上一段", () => {
    const content = "第一段\n\n第二段";
    expect(paragraphIndexAtOffset(content, 0)).toBe(0);
    expect(paragraphIndexAtOffset(content, 3)).toBe(0);
    expect(paragraphIndexAtOffset(content, 4)).toBe(0);
    expect(paragraphIndexAtOffset(content, 5)).toBe(1);
    expect(paragraphIndexAtOffset(content, 6)).toBe(1);
  });

  it("越界偏移夹紧到首末段", () => {
    const content = "第一段\n第二段";
    expect(paragraphIndexAtOffset(content, -10)).toBe(0);
    expect(paragraphIndexAtOffset(content, 100)).toBe(1);
    expect(paragraphIndexAtOffset(content, Number.NaN)).toBe(0);
  });
});

describe("paragraphStartOffset", () => {
  it("返回合法段落起点，非法序号返回 -1", () => {
    const content = "  第一段\n第二段";
    expect(paragraphStartOffset(content, 0)).toBe(2);
    expect(paragraphStartOffset(content, 1)).toBe(6);
    expect(paragraphStartOffset(content, -1)).toBe(-1);
    expect(paragraphStartOffset(content, 2)).toBe(-1);
  });
});

describe("语速与估算", () => {
  it("按 0.8→1→1.25→1.5→0.8 循环", () => {
    expect(READ_ALOUD_SPEEDS).toEqual([0.8, 1, 1.25, 1.5]);
    expect(nextReadAloudSpeed(0.8)).toBe(1);
    expect(nextReadAloudSpeed(1)).toBe(1.25);
    expect(nextReadAloudSpeed(1.25)).toBe(1.5);
    expect(nextReadAloudSpeed(1.5)).toBe(0.8);
  });

  it("估算时长为正整数，语速越快越短", () => {
    const slow = estimateReadAloudMs("这是一段用于估算的正文内容。", 0.8);
    const fast = estimateReadAloudMs("这是一段用于估算的正文内容。", 1.5);
    expect(Number.isInteger(slow)).toBe(true);
    expect(Number.isInteger(fast)).toBe(true);
    expect(slow).toBeGreaterThan(fast);
  });
});
