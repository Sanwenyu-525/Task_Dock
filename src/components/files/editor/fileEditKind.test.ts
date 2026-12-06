import { describe, expect, it } from "vitest";
import { fileEditKind } from "./fileEditKind";

describe("独立编辑入口", () => {
  it.each([
    ["记录.DOCX", "docx"], ["旧表单.DoC", "external"],
    ["日记.md", "text"], ["Makefile", "text"], [".env", "text"],
    ["宏.docm", null], ["图.png", null], ["表.xlsx", null], ["书.pdf", null],
  ])("%s 分派到 %s", (name, kind) => {
    expect(fileEditKind({ name: name!, kind: "file" })).toBe(kind);
  });

  it("目录、链接和空选择没有编辑动作", () => {
    expect(fileEditKind({ name: "目录.docx", kind: "dir" })).toBeNull();
    expect(fileEditKind({ name: "link.txt", kind: "link" })).toBeNull();
    expect(fileEditKind()).toBeNull();
  });
});
