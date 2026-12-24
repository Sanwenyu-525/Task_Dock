// 小说搜索纯函数测试：匹配 / 片段 / 高亮分段 / 单章命中索引 / 结果组装与截断。
import { describe, expect, it } from "vitest";

import {
  buildNovelFindInfo,
  buildNovelSearchResult,
  countNovelMatches,
  findNovelRanges,
  makeNovelSnippet,
  normalizeNovelQuery,
  NOVEL_SEARCH_MAX_ROWS,
  splitNovelText,
  wrapNovelHitIndex,
  type NovelSearchChapterInput,
  type NovelSearchProjectInput,
  type NovelSearchVolumeInput,
} from "../novelSearch";

describe("查询归一化与匹配", () => {
  it("合并连续空白并去首尾空白；空值归空串", () => {
    expect(normalizeNovelQuery("  灯塔   在雾里 \n ")).toBe("灯塔 在雾里");
    expect(normalizeNovelQuery("")).toBe("");
    expect(normalizeNovelQuery(null)).toBe("");
    expect(normalizeNovelQuery(undefined)).toBe("");
  });

  it("大小写不敏感、中文直接匹配、不重叠计数", () => {
    expect(countNovelMatches("The lighthouse and the LIGHTHOUSE.", "lighthouse")).toBe(2);
    expect(countNovelMatches("aaaa", "aa")).toBe(2);
    expect(countNovelMatches("雾里的灯塔", "灯塔")).toBe(1);
    expect(countNovelMatches("雾里的灯塔", "  ")).toBe(0);
    expect(countNovelMatches("", "灯塔")).toBe(0);
  });

  it("正则元字符按字面量处理：. * + ? ( ) [ ] % _ 不当通配符", () => {
    expect(findNovelRanges("a.b axb a+b", ".")).toEqual([{ start: 1, end: 2 }]);
    expect(findNovelRanges("a.b axb a+b", "a+b")).toEqual([{ start: 8, end: 11 }]);
    expect(countNovelMatches("100% 完成_ok", "%")).toBe(1);
    expect(countNovelMatches("100% 完成_ok", "_")).toBe(1);
    expect(countNovelMatches("abc", "a.*c")).toBe(0);
    expect(countNovelMatches("a.*c axc", "a.*c")).toBe(1);
  });

  it("splitNovelText 按命中切段并接续起始序号", () => {
    const segments = splitNovelText("灯塔在雾里，Lighthouse 亮起", "灯塔", 4);
    expect(segments).toEqual([
      { text: "灯塔", hit: true, hitIndex: 4 },
      { text: "在雾里，Lighthouse 亮起", hit: false, hitIndex: null },
    ]);
    expect(splitNovelText("", "灯塔")).toEqual([]);
    expect(splitNovelText("无命中", "灯塔")).toEqual([
      { text: "无命中", hit: false, hitIndex: null },
    ]);
  });

  it("makeNovelSnippet 取第一处命中前后文并补省略号；无命中返回空串", () => {
    const before = "甲".repeat(30);
    const after = "乙".repeat(60);
    const snippet = makeNovelSnippet(`${before}灯塔${after}`, "灯塔");
    expect(snippet).toBe(`…${"甲".repeat(20)}灯塔${"乙".repeat(42)}…`);

    const short = makeNovelSnippet("雾里的灯塔", "灯塔");
    expect(short).toBe("雾里的灯塔");
    expect(makeNovelSnippet("雾里的灯塔", "站台")).toBe("");
  });
});

describe("单章命中索引", () => {
  it("标题在前、段落按阅读顺序累计；hitBlocks 与计数一致", () => {
    const info = buildNovelFindInfo(
      "灯塔与灯塔",
      ["前文 灯塔", "没有命中", "灯塔 灯塔"],
      "  灯塔 ",
    );
    expect(info.query).toBe("灯塔");
    expect(info.total).toBe(5);
    expect(info.title).toEqual({ startIndex: 0, count: 2 });
    expect(info.paragraphs).toEqual([
      { startIndex: 2, count: 1 },
      { startIndex: 3, count: 0 },
      { startIndex: 3, count: 2 },
    ]);
    expect(info.hitBlocks).toEqual([-1, -1, 0, 2, 2]);
  });

  it("空查询无命中；wrapNovelHitIndex 循环并处理无命中", () => {
    expect(buildNovelFindInfo("灯塔", ["灯塔"], "  ")).toMatchObject({
      query: "",
      total: 0,
      hitBlocks: [],
    });
    expect(wrapNovelHitIndex(0, 5)).toBe(0);
    expect(wrapNovelHitIndex(-1, 5)).toBe(4);
    expect(wrapNovelHitIndex(5, 5)).toBe(0);
    expect(wrapNovelHitIndex(12, 5)).toBe(2);
    expect(wrapNovelHitIndex(3, 0)).toBe(-1);
    expect(wrapNovelHitIndex(Number.NaN, 3)).toBe(0);
  });
});

function sampleInput() {
  const projects: NovelSearchProjectInput[] = [
    { id: "p-1", name: "雾港纪事", status: "active" },
    { id: "p-2", name: "旧灯塔站", status: "archived" },
  ];
  const volumes: NovelSearchVolumeInput[] = [
    { id: "v-1", projectId: "p-1", title: "第一卷 · 归航" },
    { id: "v-2", projectId: "p-1", title: "第二卷 · 灯塔" },
  ];
  const chapters: NovelSearchChapterInput[] = [
    { id: "c-1", projectId: "p-1", volumeId: "v-1", title: "雾里的灯塔", wordCount: 20 },
    { id: "c-2", projectId: "p-1", volumeId: "v-1", title: "旧船票", wordCount: 10 },
    { id: "c-3", projectId: "p-1", volumeId: "v-2", title: "潮汐表", wordCount: 8 },
    { id: "c-loose", projectId: "p-1", volumeId: null, title: "番外 · 灯塔", wordCount: 6 },
    { id: "c-p2", projectId: "p-2", volumeId: null, title: "第一章", wordCount: 12 },
  ];
  const contentById = new Map<string, string>([
    ["c-1", "潮水拍岸。\n\n灯塔在雾里亮起。灯塔的光很慢。"],
    ["c-2", "潮汐表夹在书里。"],
    ["c-3", "没有相关内容。"],
    ["c-loose", "短文。"],
    ["c-p2", "旧灯塔在站台尽头。"],
  ]);
  return { projects, volumes, chapters, contentById };
}

describe("buildNovelSearchResult", () => {
  it("按作品分组：作品 / 卷名 / 章节标题 + 正文合并，并按目录顺序排列", () => {
    const result = buildNovelSearchResult({ ...sampleInput(), query: "灯塔" });
    expect(result.query).toBe("灯塔");
    expect(result.total).toBe(7);
    expect(result.bookCount).toBe(2);
    expect(result.chapterCount).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.groups.map((group) => group.project.id)).toEqual(["p-1", "p-2"]);

    const first = result.groups[0];
    expect(first.total).toBe(5);
    expect(first.chapterCount).toBe(2);
    // 顺序：作品行 → 各卷名行 → 章节行（第 1 章、第 4 章番外）
    expect(first.rows.map((row) => [row.kind, row.title])).toEqual([
      ["volume", "第二卷 · 灯塔"],
      ["chapter", "雾里的灯塔"],
      ["chapter", "番外 · 灯塔"],
    ]);
    expect(first.rows[0]).toMatchObject({
      tags: ["卷名"],
      loc: "雾港纪事 · 1 章",
      count: 1,
    });
    expect(first.rows[1]).toMatchObject({
      tags: ["章节", "正文"],
      loc: "第一卷 · 归航 · 第 1 章",
      count: 3,
      chapterId: "c-1",
      titleHit: true,
    });
    expect(first.rows[1].snippet).toContain("灯塔在雾里亮起");
    expect(first.rows[2]).toMatchObject({
      tags: ["章节"],
      loc: "未分卷 · 第 4 章",
      count: 1,
      snippet: "",
    });

    const second = result.groups[1];
    expect(second.project).toEqual({ id: "p-2", name: "旧灯塔站", status: "archived" });
    expect(second.total).toBe(2);
    expect(second.rows.map((row) => row.kind)).toEqual(["book", "chapter"]);
    expect(second.rows[0]).toMatchObject({
      tags: ["作品"],
      count: 1,
      loc: "0 卷 · 1 章 · 12 字",
    });
    expect(second.rows[1]).toMatchObject({
      tags: ["正文"],
      title: "第一章",
      titleHit: false,
      loc: "未分卷 · 第 1 章",
      chapterId: "c-p2",
    });
  });

  it("英文大小写不敏感：书名、章节与正文命中按纯函数语义统计", () => {
    const result = buildNovelSearchResult({
      query: "  NIGHT ",
      projects: [{ id: "p-en", name: "Silent Night", status: "active" }],
      volumes: [{ id: "v-en", projectId: "p-en", title: "Night Volume" }],
      chapters: [
        {
          id: "c-en",
          projectId: "p-en",
          volumeId: "v-en",
          title: "night train",
          wordCount: 100,
        },
      ],
      contentById: new Map([["c-en", "The NIGHT train. Good night."]]),
    });
    expect(result.total).toBe(5);
    expect(result.groups[0].rows.map((row) => [row.kind, row.count])).toEqual([
      ["book", 1],
      ["volume", 1],
      ["chapter", 3],
    ]);
    expect(result.groups[0].rows[2]).toMatchObject({ tags: ["章节", "正文"], count: 3 });
  });

  it("跨段落关键词按单空格拼接语义匹配，备注等未参与匹配", () => {
    const { projects, volumes, chapters } = sampleInput();
    const contentById = new Map<string, string>([
      ["c-1", "灯塔\n\n光"],
      ["c-2", "潮汐表夹在书里。"],
      ["c-3", "没有相关内容。"],
      ["c-loose", "短文。"],
      ["c-p2", "旧灯塔在站台尽头。"],
    ]);
    const result = buildNovelSearchResult({
      query: "灯塔   光",
      projects,
      volumes,
      chapters,
      contentById,
    });
    expect(result.total).toBe(1);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].rows[0]).toMatchObject({
      kind: "chapter",
      chapterId: "c-1",
      count: 1,
      snippet: "灯塔 光",
    });
  });

  it("最大展示行数截断但总命中 / 作品数 / 章节数保持完整", () => {
    const result = buildNovelSearchResult({ ...sampleInput(), query: "灯塔", maxRows: 2 });
    expect(result.total).toBe(7);
    expect(result.bookCount).toBe(2);
    expect(result.chapterCount).toBe(3);
    expect(result.totalRows).toBe(5);
    expect(result.shownRows).toBe(2);
    expect(result.truncated).toBe(true);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].rows).toHaveLength(2);
    expect(result.groups[0].total).toBe(5);

    const full = buildNovelSearchResult({ ...sampleInput(), query: "灯塔" });
    expect(full.shownRows).toBe(5);
    expect(full.totalRows).toBe(5);
    expect(full.truncated).toBe(false);
  });

  it("默认上限 50；空查询与无命中返回空结果", () => {
    const many: NovelSearchChapterInput[] = Array.from({ length: 60 }, (_, index) => ({
      id: `c-${index}`,
      projectId: "p-many",
      volumeId: null,
      title: `灯塔 ${index + 1}`,
      wordCount: 1,
    }));
    const result = buildNovelSearchResult({
      query: "灯塔",
      projects: [{ id: "p-many", name: "大书", status: "active" }],
      volumes: [],
      chapters: many,
      contentById: new Map(),
    });
    expect(NOVEL_SEARCH_MAX_ROWS).toBe(50);
    expect(result.total).toBe(60);
    expect(result.shownRows).toBe(50);
    expect(result.totalRows).toBe(60);
    expect(result.truncated).toBe(true);
    expect(result.groups[0].rows).toHaveLength(50);

    expect(buildNovelSearchResult({ ...sampleInput(), query: "   " }).total).toBe(0);
    expect(buildNovelSearchResult({ ...sampleInput(), query: "不存在词" })).toMatchObject({
      total: 0,
      bookCount: 0,
      chapterCount: 0,
      groups: [],
      truncated: false,
    });
  });
});