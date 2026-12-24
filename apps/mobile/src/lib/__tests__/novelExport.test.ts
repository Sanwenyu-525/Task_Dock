// 摘录导出纯函数单测：Markdown 结构、章节分组、stale 标签与空态。
import { describe, expect, it } from "vitest";

import { buildNovelBookExport, formatNovelExportTime } from "../novelExport";
import type { NovelAnnotationListEntry } from "../novelAnnotations";

const entry = (overrides: Partial<NovelAnnotationListEntry>): NovelAnnotationListEntry => ({
  chapterId: "c-1",
  chapterNo: 1,
  chapterTitle: "雨夜",
  paraIndex: 0,
  excerpt: "摘录",
  note: "",
  savedAt: 1,
  stale: false,
  ...overrides,
});

describe("buildNovelBookExport", () => {
  it("空列表返回 empty + 零统计，markdown 为空串", () => {
    expect(buildNovelBookExport("灯塔", [], 0)).toEqual({
      markdown: "",
      chapters: 0,
      excerpts: 0,
      notes: 0,
      empty: true,
    });
  });

  it("按章节分组输出标题、统计、引用与想法，stale 标原段落已变化", () => {
    const entries = [
      entry({ paraIndex: 0, excerpt: "第一段", note: "想法甲" }),
      entry({ paraIndex: 2, excerpt: "第三段", stale: true }),
      entry({ chapterId: "c-2", chapterNo: 2, chapterTitle: "归航", paraIndex: 1, excerpt: "雾散了" }),
    ];
    const ts = new Date(2026, 11, 23, 9, 5).getTime();
    const data = buildNovelBookExport("灯塔", entries, ts);
    expect(data).toMatchObject({ chapters: 2, excerpts: 3, notes: 1, empty: false });
    expect(data.markdown).toContain("# 《灯塔》摘录与想法");
    expect(data.markdown).toContain("- 导出时间：2026-12-23 09:05");
    expect(data.markdown).toContain("- 统计：2 章 · 3 条摘录 · 1 条想法");
    expect(data.markdown).toContain("## 1 · 雨夜");
    expect(data.markdown).toContain("### 第 1 段\n\n> 第一段\n\n想法：想法甲");
    expect(data.markdown).toContain("### 第 3 段（原段落已变化）\n\n> 第三段");
    expect(data.markdown).toContain("## 2 · 归航");
    expect(data.markdown.endsWith("\n")).toBe(true);
    expect(formatNovelExportTime(Number.NaN)).toBe("");
  });
});