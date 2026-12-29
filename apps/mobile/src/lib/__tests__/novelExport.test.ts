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
      totalRecords: 0,
      excerpts: 0, annotations: 0, legacy: 0, unknown: 0, thoughts: 0,
      empty: true,
    });
  });

  it("按章节分组输出标题、统计、引用与想法，stale 标原段落已变化", () => {
    const entries = [
      entry({ paraIndex: 0, excerpt: "第一段", note: "想法甲", kind:"excerpt" }),
      entry({ paraIndex: 2, excerpt: "第三段", stale: true, kind:"excerpt" }),
      entry({ chapterId: "c-2", chapterNo: 2, chapterTitle: "归航", paraIndex: 1, excerpt: "雾散了",kind:"annotation",note:"具体批注" }),
    ];
    const ts = new Date(2026, 11, 23, 9, 5).getTime();
    const data = buildNovelBookExport("灯塔", entries, ts);
    expect(data).toMatchObject({ chapters: 2, totalRecords:3, excerpts:2, annotations:1, legacy:0,unknown:0,thoughts:1, empty: false });
    expect(data.markdown).toContain("# 《灯塔》摘录与想法");
    expect(data.markdown).toContain("- 导出时间：2026-12-23 09:05");
    expect(data.markdown).toContain("- 统计：2 章 · 3 条记录 · 2 条摘录 · 1 条批注 · 0 条历史记录（类型推测） · 0 条类型待核对");
    expect(data.markdown).toContain("## 1 · 雨夜");
    expect(data.markdown).toContain("### 第 1 段 · 摘录\n\n> 第一段\n\n想法：想法甲");
    expect(data.markdown).toContain("### 第 3 段 · 摘录（原段落已变化）\n\n> 第三段");
    expect(data.markdown).toContain("## 2 · 归航");
    expect(data.markdown.endsWith("\n")).toBe(true);
    expect(formatNovelExportTime(Number.NaN)).toBe("");
  });
});
it("legacy historical and unknown data stay visible, outside verified kind counts",()=>{
  const rows=[entry({excerpt:"摘录原文",kind:"excerpt",note:"摘录想法"}),
    entry({excerpt:"批注原文",kind:"annotation",note:"批注意见"}),entry({excerpt:"历史原文",note:"旧文字"}),
    entry({excerpt:"未知原文",note:"保留作者原话",kindUnverified:true})];
  const data=buildNovelBookExport("测试",rows,0);
  expect(data).toMatchObject({totalRecords:4,excerpts:1,annotations:1,legacy:1,unknown:1,thoughts:1});
  expect(data.markdown.match(/^### /gm)).toHaveLength(rows.length);
  expect(data.markdown).toContain("· 摘录\n\n> 摘录原文\n\n想法：摘录想法");
  expect(data.markdown).toContain("· 批注\n\n> 批注原文\n\n批注内容：批注意见");
  expect(data.markdown).toContain("· 旧记录（推测批注）\n\n> 历史原文\n\n历史附记：旧文字");
  expect(data.markdown).toContain("· 类型待核对\n\n> 未知原文\n\n原附带文字：保留作者原话");
  expect(rows[2]).not.toHaveProperty("kind");
});

it("exports both actual conflict sides with independent kind, without counting one record twice",()=>{
  const local=entry({kind:"excerpt",excerpt:"原文",note:"摘录想法",syncState:"conflict",conflict:{token:"fixture",localDeleted:false,
    remote:{kind:"annotation",excerpt:"电脑原文",note:"电脑批注",deleted:false,revision:2}}});
  const data=buildNovelBookExport("测试",[local],0);
  expect(data).toMatchObject({totalRecords:1,excerpts:1,annotations:0,thoughts:1});
  expect(data.markdown).toContain("想法：摘录想法");
  expect(data.markdown).toContain("当前为本机版本，不代表已同步");
  expect(data.markdown).toContain("#### 电脑版本 · 批注\n\n> 电脑原文\n\n批注内容：电脑批注");
});
