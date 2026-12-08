import { expect, it } from "vitest";
import { scalarRangeToUtf16, textSearchAnchor } from "./NovelTextSearchAnchor";
import { searchContent, searchHit } from "./NovelTextSearchFixtures";

it("唯一 scalar 转换保留 emoji 与组合字符的真实 UTF-16 位置", () => {
  expect(scalarRangeToUtf16("a😀e\u0301沈砚", 4, 6)).toEqual({ start: 5, end: 7 });
  expect(scalarRangeToUtf16("😀😀沈砚", 2, 4)).toEqual({ start: 4, end: 6 });
  expect(scalarRangeToUtf16("", 0, 0)).toEqual({ start: 0, end: 0 });
  for (const [start, end] of [[-1, 2], [2, 1], [0, 9], [0.5, 2], [NaN, 2]]) {
    expect(scalarRangeToUtf16("a😀", start, end)).toBeNull();
  }
});

it("以原文哈希和命中文字双重校验，返回 CRLF 与 emoji 正确的 textarea 选区", () => {
  expect(textSearchAnchor(searchContent, "current-sha", searchHit)).toEqual({ start: 3, end: 6, text: "🌊潮" });
  expect(textSearchAnchor(searchContent, "changed-sha", searchHit)).toBeNull();
  expect(textSearchAnchor(searchContent, "current-sha", { ...searchHit, matchText: "潮" })).toBeNull();
  expect(textSearchAnchor(searchContent, "current-sha", { ...searchHit, endScalar: 90 })).toBeNull();
});

it("跨行命中按 DOM 的 LF 坐标定位，拒绝无法表示的半个 CRLF", () => {
  const hit = { ...searchHit, startScalar: 3, endScalar: 9, matchText: "前🌊潮\r\n后" };
  expect(textSearchAnchor(searchContent, "current-sha", hit)).toEqual({ start: 2, end: 8, text: "前🌊潮\n后" });
  expect(textSearchAnchor("\r\n", "current-sha", { ...searchHit, startScalar: 1, endScalar: 2, matchText: "\n" })).toBeNull();
});
