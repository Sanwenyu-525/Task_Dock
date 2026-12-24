import { describe, expect, it } from "vitest";
import { diffDraftLines } from "./novelDraftInboxDiff";

describe("novelDraftInboxDiff", () => {
  it("相同正文全部为 same", () => {
    const result = diffDraftLines("第一段\n第二段", "第一段\n第二段");
    expect(result.rows).toHaveLength(2);
    expect(result.stats).toEqual({ added: 0, removed: 0, changed: 0 });
    expect(result.rows.every((row) => row.left?.kind === "same" && row.right?.kind === "same")).toBe(true);
  });

  it("成对修改标记为 changed，新增与删除分开统计", () => {
    const result = diffDraftLines("开头\n旧句\n结尾", "开头\n新句\n新增行\n结尾");
    expect(result.stats).toEqual({ added: 1, removed: 0, changed: 1 });
    expect(result.rows.map((row) => [row.left?.kind ?? null, row.right?.kind ?? null])).toEqual([
      ["same", "same"],
      ["changed", "changed"],
      [null, "added"],
      ["same", "same"],
    ]);
  });

  it("空原稿全部算新增", () => {
    const result = diffDraftLines("", "第一段\n第二段");
    expect(result.stats).toEqual({ added: 2, removed: 0, changed: 0 });
  });

  it("超长文本走公共前后缀兜底且不丢行", () => {
    const original = Array.from({ length: 900 }, (_, index) => `原文${index}`).join("\n");
    const proposed = Array.from({ length: 900 }, (_, index) => `草稿${index}`).join("\n");
    const result = diffDraftLines(original, proposed);
    expect(result.rows).toHaveLength(900);
    expect(result.stats.changed).toBe(900);
  });
});