import { describe, expect, it } from "vitest";

import {
  clampNovelProgressPercent,
  formatNovelProgressPercent,
  normalizeNovelProgressPercent,
  novelScrollOffsetForPercent,
  novelScrollRatio,
  parseNovelReadingPosition,
} from "../novelReadingProgress";

describe("阅读进度比例规范化", () => {
  it("clamp 接受有限数字 / 数字字符串，越界收敛到 0..1", () => {
    expect(clampNovelProgressPercent(0.34)).toBeCloseTo(0.34);
    expect(clampNovelProgressPercent("0.8")).toBeCloseTo(0.8);
    expect(clampNovelProgressPercent(-3)).toBe(0);
    expect(clampNovelProgressPercent(9)).toBe(1);
    expect(clampNovelProgressPercent(null)).toBeNull();
    expect(clampNovelProgressPercent("")).toBeNull();
    expect(clampNovelProgressPercent("abc")).toBeNull();
    expect(clampNovelProgressPercent(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("持久化比例保留三位小数，非法输入归 0", () => {
    expect(normalizeNovelProgressPercent(0.123456)).toBe(0.123);
    expect(normalizeNovelProgressPercent(1.5)).toBe(1);
    expect(normalizeNovelProgressPercent("oops")).toBe(0);
  });

  it("百分比文案四舍五入到整数", () => {
    expect(formatNovelProgressPercent(0.344)).toBe("34%");
    expect(formatNovelProgressPercent(1)).toBe("100%");
    expect(formatNovelProgressPercent(Number.NaN)).toBe("0%");
  });
});

describe("parseNovelReadingPosition", () => {
  it("解析合法 JSON 并夹取越界比例", () => {
    expect(parseNovelReadingPosition('{"chapterId":"c-9","percent":0.3456}')).toEqual({
      chapterId: "c-9",
      percent: 0.346,
    });
    expect(parseNovelReadingPosition('{"chapterId":"c-1","percent":3}')).toEqual({
      chapterId: "c-1",
      percent: 1,
    });
  });

  it("损坏 JSON / 非对象 / 缺章节 / 非法比例一律返回 null", () => {
    expect(parseNovelReadingPosition(null)).toBeNull();
    expect(parseNovelReadingPosition("{")).toBeNull();
    expect(parseNovelReadingPosition("[]")).toBeNull();
    expect(parseNovelReadingPosition('"c-1"')).toBeNull();
    expect(parseNovelReadingPosition('{"percent":0.5}')).toBeNull();
    expect(parseNovelReadingPosition('{"chapterId":"","percent":0.5}')).toBeNull();
    expect(parseNovelReadingPosition('{"chapterId":"c-1","percent":"abc"}')).toBeNull();
    expect(parseNovelReadingPosition('{"chapterId":"c-1"}')).toBeNull();
  });
});

describe("章内滚动换算", () => {
  it("正常滚动按 偏移 / 最大滚动距离 计算", () => {
    expect(novelScrollRatio(0, 1200, 600)).toBe(0);
    expect(novelScrollRatio(300, 1200, 600)).toBeCloseTo(0.5);
    expect(novelScrollRatio(600, 1200, 600)).toBe(1);
    expect(novelScrollRatio(900, 1200, 600)).toBe(1);
  });

  it("内容不足一屏视为本章读完（1），还原时回到 0", () => {
    expect(novelScrollRatio(0, 500, 600)).toBe(1);
    expect(novelScrollOffsetForPercent(0.8, 500, 600)).toBe(0);
  });

  it("尺寸非法时不抛错并回落到安全值", () => {
    expect(novelScrollRatio(Number.NaN, 1200, 600)).toBe(0);
    expect(novelScrollOffsetForPercent(0.5, Number.NaN, 600)).toBe(0);
  });

  it("按比例还原偏移并夹取比例", () => {
    expect(novelScrollOffsetForPercent(0.34, 1200, 600)).toBe(204);
    expect(novelScrollOffsetForPercent(2, 1200, 600)).toBe(600);
    expect(novelScrollOffsetForPercent(-1, 1200, 600)).toBe(0);
  });
});