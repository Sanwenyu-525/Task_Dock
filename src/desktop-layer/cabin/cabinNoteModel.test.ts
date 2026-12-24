//! 桌面便签纯函数测试：字数统计、上限校验、摘要预览与保存时间格式化。

import { describe, expect, it } from "vitest";
import {
  countChars,
  formatSavedTime,
  isWithinLimit,
  MAX_NOTE_CHARS,
  previewLine,
} from "./cabinNoteModel";

describe("countChars", () => {
  it("按 Unicode 码点统计中文与 emoji", () => {
    expect(countChars("")).toBe(0);
    expect(countChars("便签")).toBe(2);
    expect(countChars("a👍b")).toBe(3);
  });
});

describe("isWithinLimit", () => {
  it("上限内通过，超出拒绝", () => {
    expect(isWithinLimit("")).toBe(true);
    expect(isWithinLimit("a".repeat(MAX_NOTE_CHARS))).toBe(true);
    expect(isWithinLimit("a".repeat(MAX_NOTE_CHARS + 1))).toBe(false);
  });
});

describe("previewLine", () => {
  it("折叠连续空白并取首行", () => {
    expect(previewLine("hello world")).toBe("hello world");
    expect(previewLine("  旧\n便签 内容 ")).toBe("旧 便签 内容");
    expect(previewLine("")).toBe("");
  });

  it("超长按预览长度截断并省略", () => {
    const preview = previewLine("一二三四五六七八九十十一", 6);
    expect(preview.endsWith("…")).toBe(true);
    expect(preview.length).toBe(6);
  });
});

describe("formatSavedTime", () => {
  it("合法时间格式化为 HH:mm，非法或空值返回空串", () => {
    expect(formatSavedTime("", "zh-CN")).toBe("");
    expect(formatSavedTime("not-a-date", "zh-CN")).toBe("");
    const time = formatSavedTime("2026-12-20T14:32:00Z", "zh-CN");
    expect(/^\d{2}:\d{2}$/.test(time)).toBe(true);
  });
});
