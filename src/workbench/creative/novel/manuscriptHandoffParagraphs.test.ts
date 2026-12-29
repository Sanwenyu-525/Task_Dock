import { describe, expect, it } from "vitest";
import { handoffIndexAtCaret, handoffParagraphRange } from "./manuscriptHandoffParagraphs";

describe("双端接力正文段落坐标", () => {
  it.each(["read", "edit"] as const)("%s 精确标记单换行、混杂缩进、空行、CRLF和代理对", (mode) => {
    const raw = "\r\n　甲😀\r\n  \n\n  乙😀 \n丙";
    const editor = raw.replace(/\r\n?/g, "\n");
    for (const [index, text] of ["甲😀", "乙😀", "丙"].entries()) {
      const start = editor.indexOf(text), end = start + text.length;
      expect(handoffParagraphRange(raw, mode, index)).toEqual({ start, end });
      expect(handoffIndexAtCaret(raw, start, mode)).toBe(index);
      expect(handoffIndexAtCaret(raw, end, mode)).toBe(index);
    }
    expect(handoffIndexAtCaret(raw, editor.indexOf("乙") - 1, mode)).toBe(0);
    expect(handoffParagraphRange(raw, mode, 3)).toBeNull();
  });

  it("手机阅读和编辑对孤立 CR 的定义不同；不把某模式的位置跳到另一段", () => {
    const raw = "甲\r乙\r\n丙", editor = raw.replace(/\r\n?/g, "\n");
    const read = handoffParagraphRange(raw, "read", 1)!, edit = handoffParagraphRange(raw, "edit", 1)!;
    expect(editor.slice(read.start, read.end)).toBe("丙");
    expect(editor.slice(edit.start, edit.end)).toBe("乙");
    expect(handoffParagraphRange("  \n ", "read", 0)).toBeNull();
  });
});
