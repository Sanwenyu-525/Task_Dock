import { describe, expect, it } from "vitest";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";

describe("卷章目录搜索", () => {
  it("裸数字按完整章号匹配，避免第 1 章淹没在第 10 至 19 章中", () => {
    const query = normalizeChapterSearch(" １ ");

    expect(matchesChapterSearch("第一章 潮来", query)).toBe(true);
    expect(matchesChapterSearch("第11章 潮去", query)).toBe(false);
    expect(matchesChapterSearch("第二章 101号的来信", query)).toBe(false);
  });

  it("保留章名关键词、完整章号和卷名数字搜索", () => {
    expect(matchesChapterSearch("第六十章 风暴", normalizeChapterSearch("第60章"))).toBe(true);
    expect(matchesChapterSearch("第六十章 风暴", normalizeChapterSearch("风暴"))).toBe(true);
    expect(matchesChapterSearch("卷2 灰城", normalizeChapterSearch("2"))).toBe(true);
    expect(matchesChapterSearch("卷20 灰城", normalizeChapterSearch("2"))).toBe(false);
  });
});
