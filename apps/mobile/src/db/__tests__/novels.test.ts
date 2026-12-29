// 小说查询层测试：书架排序与统计、卷章目录顺序（含未分卷）、阅读进度读写。
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as SQLite from "expo-sqlite";

import { DEFAULT_NOVEL_READER_SETTINGS } from "../../lib/novelReaderSettings";
import type { Change } from "../../lib/sync/protocol";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import {
  addNovelSearchHistory,
  clearNovelReadingProgress,
  clearNovelSearchHistory,
  deleteNovelAnnotation,
  deleteNovelBookmark,
  deleteNovelDraftOutboxRecord,
  deleteNovelEditDraft,
  getNovel,
  getNovelAnnotations,
  getNovelBookmarks,
  getNovelChapter,
  getNovelDraftOutbox,
  getNovelEditDrafts,
  getNovelReaderSettings,
  getNovelReadingPosition,
  getNovelReadingProgress,
  getNovelSearchHistory,
  listNovelChapters,
  listNovelProjects,
  listNovelVolumes,
  NOVEL_ANNOTATIONS_KEY,
  NOVEL_BOOKMARKS_KEY,
  NOVEL_DRAFT_OUTBOX_KEY,
  NOVEL_EDIT_DRAFTS_KEY,
  NOVEL_READER_SETTINGS_KEY,
  NOVEL_SEARCH_HISTORY_KEY,
  saveNovelAnnotation,
  saveNovelBookmark,
  saveNovelDraftOutboxRecord,
  saveNovelEditDraft,
  searchNovels,
  setNovelReaderSettings,
  setNovelReadingPosition,
  setNovelReadingProgress,
} from "../novels";
import { applyPullChanges, resetSyncState } from "../sync";

function project(id: string, name: string, overrides: Partial<Change> = {}): Change {
  return {
    entity: "novel_project",
    id,
    rev: 1,
    deleted: false,
    fields: { name, status: "active", note: "", createdAt: 1000, updatedAt: 1000 },
    updated_at: 1000,
    ...overrides,
  };
}

function volume(id: string, projectId: string, title: string, sortOrder: number, rev: number): Change {
  return {
    entity: "novel_volume",
    id,
    rev,
    deleted: false,
    fields: { projectId, title, sortOrder, createdAt: 1000 + sortOrder, updatedAt: 1000 },
    updated_at: 1000,
  };
}

function chapter(input: {
  id: string;
  projectId: string;
  volumeId: string | null;
  title: string;
  sortOrder: number;
  wordCount: number;
  updatedAt: number;
  content?: string;
  rev: number;
}): Change {
  return {
    entity: "novel_chapter",
    id: input.id,
    rev: input.rev,
    deleted: false,
    fields: {
      projectId: input.projectId,
      volumeId: input.volumeId,
      title: input.title,
      content: input.content ?? `${input.title}正文`,
      wordCount: input.wordCount,
      sortOrder: input.sortOrder,
      createdAt: 1000,
      updatedAt: input.updatedAt,
    },
    updated_at: input.updatedAt,
  };
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});

describe("listNovelProjects", () => {
  it("按最近更新时间倒序；统计卷 / 章 / 字数；最近更新章节取 updated_at 最大的一章", async () => {
    await applyPullChanges([
      project("p-a", "雾港纪事", {
        rev: 1,
        fields: { name: "雾港纪事", status: "active", note: "第 2 卷重写中", createdAt: 1000, updatedAt: 5000 },
      }),
      project("p-b", "旧站台", {
        rev: 2,
        fields: { name: "旧站台", status: "archived", note: "", createdAt: 1000, updatedAt: 9000 },
      }),
      volume("v-1", "p-a", "第一卷 · 归航", 0, 3),
      volume("v-2", "p-a", "第二卷 · 潮汐表", 1, 4),
      chapter({ id: "c-1", projectId: "p-a", volumeId: "v-1", title: "雾里的灯塔", sortOrder: 0, wordCount: 2340, updatedAt: 3000, rev: 5 }),
      chapter({ id: "c-2", projectId: "p-a", volumeId: "v-1", title: "旧船票", sortOrder: 1, wordCount: 2480, updatedAt: 4000, rev: 6 }),
      // 第 3 章最后被编辑：它才是「最近更新」的章节，但目录序号仍是第 3 章。
      chapter({ id: "c-3", projectId: "p-a", volumeId: "v-2", title: "潮汐表", sortOrder: 0, wordCount: 2390, updatedAt: 8000, rev: 7 }),
    ]);

    const books = await listNovelProjects();
    expect(books.map((book) => book.id)).toEqual(["p-b", "p-a"]);
    expect(books[0]).toMatchObject({ name: "旧站台", status: "archived", volumeCount: 0, chapterCount: 0, wordCount: 0, lastChapterId: null, lastChapterNo: 0 });

    expect(books[1]).toMatchObject({
      name: "雾港纪事",
      note: "第 2 卷重写中",
      volumeCount: 2,
      chapterCount: 3,
      wordCount: 2340 + 2480 + 2390,
      lastChapterId: "c-3",
      lastChapterNo: 3,
      lastChapterTitle: "潮汐表",
      updatedAt: 5000,
    });
  });

  it("已删项目不上书架；单本详情返回 null", async () => {
    await applyPullChanges([
      project("p-a", "雾港纪事"),
      project("p-a", "雾港纪事", { rev: 2, deleted: true, fields: {} }),
    ]);
    expect(await listNovelProjects()).toEqual([]);
    expect(await getNovel("p-a")).toBeNull();
    expect(await getNovelChapter("nope")).toBeNull();
  });
});

describe("目录顺序", () => {
  it("卷按 sort_order 排序；卷内章按 sort_order；未分卷章排在最后；序号跨卷连续", async () => {
    await applyPullChanges([
      project("p-1", "雾港纪事", { rev: 1 }),
      // 故意乱序写入，且 sort_order 与 id 顺序无关
      volume("v-late", "p-1", "第二卷 · 潮汐表", 2, 2),
      volume("v-early", "p-1", "第一卷 · 归航", 0, 3),
      volume("v-mid", "p-1", "未命名卷", 1, 4),
      chapter({ id: "c-b", projectId: "p-1", volumeId: "v-late", title: "潮汐表", sortOrder: 1, wordCount: 2390, updatedAt: 10, rev: 5 }),
      chapter({ id: "c-a", projectId: "p-1", volumeId: "v-late", title: "夜航船", sortOrder: 0, wordCount: 2520, updatedAt: 10, rev: 6 }),
      chapter({ id: "c-1", projectId: "p-1", volumeId: "v-early", title: "雾里的灯塔", sortOrder: 0, wordCount: 2340, updatedAt: 10, rev: 7 }),
      chapter({ id: "c-loose", projectId: "p-1", volumeId: null, title: "番外 · 海边来信", sortOrder: 0, wordCount: 800, updatedAt: 99, rev: 8 }),
    ]);

    expect((await listNovelVolumes("p-1")).map((item) => item.title)).toEqual([
      "第一卷 · 归航",
      "未命名卷",
      "第二卷 · 潮汐表",
    ]);
    expect((await listNovelChapters("p-1")).map((item) => item.id)).toEqual([
      "c-1",
      "c-a",
      "c-b",
      "c-loose",
    ]);

    // 最近更新是番外（updatedAt=99），但它在目录最后 → 第 4 章
    const book = await getNovel("p-1");
    expect(book).toMatchObject({ lastChapterId: "c-loose", lastChapterNo: 4, lastChapterTitle: "番外 · 海边来信" });
  });

  it("列表不返回正文（只在单章查询里取 content）", async () => {
    await applyPullChanges([
      project("p-1", "雾港纪事", { rev: 1 }),
      volume("v-1", "p-1", "第一卷", 0, 2),
      chapter({ id: "c-1", projectId: "p-1", volumeId: "v-1", title: "第一章", sortOrder: 0, wordCount: 4, updatedAt: 10, content: "秘密正文", rev: 3 }),
    ]);
    const metas = await listNovelChapters("p-1");
    expect(metas).toHaveLength(1);
    expect("content" in (metas[0] as unknown as Record<string, unknown>)).toBe(false);
    expect((await getNovelChapter("c-1"))?.content).toBe("秘密正文");
  });
});

describe("本机阅读进度（kv）", () => {
  it("按项目隔离读写；清除只影响指定项目；不留 outbox", async () => {
    expect(await getNovelReadingProgress("p-1")).toBeNull();
    await setNovelReadingProgress("p-1", "c-3");
    await setNovelReadingProgress("p-2", "c-9");
    expect(await getNovelReadingProgress("p-1")).toBe("c-3");
    expect(await getNovelReadingProgress("p-2")).toBe("c-9");

    await clearNovelReadingProgress("p-1");
    expect(await getNovelReadingProgress("p-1")).toBeNull();
    expect(await getNovelReadingProgress("p-2")).toBe("c-9");
  });

  it("空参数被忽略，不写入脏键", async () => {
    await setNovelReadingProgress("p-1", "");
    await setNovelReadingPosition("p-1", "", 0.5);
    expect(await getNovelReadingProgress("p-1")).toBeNull();
    expect(await getNovelReadingPosition("p-1")).toBeNull();
  });

  it("阅读位置按项目保存章节 + 章内比例，越界比例夹取、三位小数", async () => {
    await setNovelReadingPosition("p-1", "c-3", 0.3456);
    await setNovelReadingPosition("p-2", "c-9", 4);
    expect(await getNovelReadingPosition("p-1")).toEqual({ chapterId: "c-3", percent: 0.346 });
    expect(await getNovelReadingPosition("p-2")).toEqual({ chapterId: "c-9", percent: 1 });
    expect(await getNovelReadingProgress("p-1")).toBe("c-3");

    const outbox = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity LIKE 'novel_%'",
    );
    expect(outbox?.n).toBe(0);
  });

  it("旧版本只有 lastRead 字符串时按章首（0%）兼容；新位置优先", async () => {
    await setSetting("novel.lastRead.p-legacy", "c-1");
    expect(await getNovelReadingPosition("p-legacy")).toEqual({ chapterId: "c-1", percent: 0 });

    await setNovelReadingPosition("p-legacy", "c-2", 0.62);
    expect(await getNovelReadingPosition("p-legacy")).toEqual({ chapterId: "c-2", percent: 0.62 });
    expect(await getNovelReadingProgress("p-legacy")).toBe("c-2");
  });

  it("位置 JSON 损坏时回退旧 lastRead，不把损坏内容当章节 id", async () => {
    await setSetting("novel.lastRead.p-bad.position", "{broken");
    await setSetting("novel.lastRead.p-bad", "c-old");
    expect(await getNovelReadingPosition("p-bad")).toEqual({ chapterId: "c-old", percent: 0 });
  });

  it("清除进度同时删掉章节与章内比例两个键", async () => {
    await setSetting("novel.lastRead.p-1", "c-1");
    await setNovelReadingPosition("p-1", "c-2", 0.5);
    await clearNovelReadingProgress("p-1");
    expect(await getNovelReadingPosition("p-1")).toBeNull();
    const rows = await getDatabase().getAllAsync<{ key: string }>(
      "SELECT key FROM kv WHERE key LIKE 'novel.lastRead.p-1%'",
    );
    expect(rows).toEqual([]);
  });
});

describe("本机阅读设置（kv）", () => {
  it("默认值、规范化持久化；越界/非法字段收敛后覆盖原值", async () => {
    expect(await getNovelReaderSettings()).toEqual(DEFAULT_NOVEL_READER_SETTINGS);
    const stored = await setNovelReaderSettings({
      fontSize: 99,
      lineHeight: 999,
      fontFamily: "bad",
    });
    expect(stored).toEqual({ fontSize: 24, lineHeight: 1.95, fontFamily: "serif", pageMode:"scroll" });
    expect(await getNovelReaderSettings()).toEqual(stored);

    await setNovelReaderSettings({ fontSize: 20, lineHeight: 2.2, fontFamily: "kai" });
    expect(await getNovelReaderSettings()).toEqual({
      fontSize: 20,
      lineHeight: 2.2,
      fontFamily: "kai",
      pageMode:"scroll",
    });
  });

  it("kv 里是损坏 JSON 时回退默认值，不抛错", async () => {
    await setSetting(NOVEL_READER_SETTINGS_KEY, "{broken");
    expect(await getNovelReaderSettings()).toEqual(DEFAULT_NOVEL_READER_SETTINGS);
  });

  it("阅读设置不产生 outbox", async () => {
    await setNovelReaderSettings({ fontSize: 19, lineHeight: 1.7, fontFamily: "sans" });
    const outbox = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity LIKE 'novel_%'",
    );
    expect(outbox?.n).toBe(0);
  });
});

describe("本地搜索 searchNovels", () => {
  async function seedSearchFixture() {
    await applyPullChanges([
      project("p-old", "雾港纪事", {
        rev: 1,
        fields: { name: "雾港纪事", status: "active", note: "灯塔备注不参与搜索", createdAt: 1000, updatedAt: 5000 },
      }),
      project("p-arch", "旧站台", {
        rev: 1,
        fields: { name: "旧站台", status: "archived", note: "", createdAt: 1000, updatedAt: 9000 },
      }),
      project("p-gone", "灯塔已删项目", {
        rev: 1,
        fields: { name: "灯塔已删项目", status: "active", note: "", createdAt: 1000, updatedAt: 9500 },
      }),
      volume("v-1", "p-old", "第一卷 · 归航", 0, 2),
      volume("v-2", "p-old", "第二卷 · 灯塔", 1, 2),
      volume("v-gone", "p-old", "灯塔旧卷", 2, 2),
      chapter({
        id: "c-1",
        projectId: "p-old",
        volumeId: "v-1",
        title: "雾里的灯塔",
        sortOrder: 0,
        wordCount: 2340,
        updatedAt: 3000,
        content: "潮水拍岸。\n\n灯塔在雾里亮起。Lighthouse 的光很慢。",
        rev: 3,
      }),
      chapter({
        id: "c-2",
        projectId: "p-old",
        volumeId: "v-1",
        title: "旧船票",
        sortOrder: 1,
        wordCount: 2000,
        updatedAt: 3100,
        content: "潮汐表夹在书里。100% 完成_ok",
        rev: 3,
      }),
      chapter({
        id: "c-3",
        projectId: "p-old",
        volumeId: "v-2",
        title: "潮汐表",
        sortOrder: 0,
        wordCount: 1000,
        updatedAt: 3200,
        content: "无关内容",
        rev: 3,
      }),
      chapter({
        id: "c-loose",
        projectId: "p-old",
        volumeId: null,
        title: "番外 · 灯塔",
        sortOrder: 0,
        wordCount: 800,
        updatedAt: 3300,
        content: "短文",
        rev: 3,
      }),
      chapter({
        id: "c-vgone",
        projectId: "p-old",
        volumeId: "v-gone",
        title: "旧卷里的灯塔",
        sortOrder: 0,
        wordCount: 100,
        updatedAt: 3400,
        content: "灯塔",
        rev: 3,
      }),
      chapter({
        id: "c-del",
        projectId: "p-old",
        volumeId: "v-1",
        title: "删除章 灯塔",
        sortOrder: 2,
        wordCount: 100,
        updatedAt: 3500,
        content: "灯塔",
        rev: 3,
      }),
      chapter({
        id: "c-arch",
        projectId: "p-arch",
        volumeId: null,
        title: "灯塔站",
        sortOrder: 0,
        wordCount: 1200,
        updatedAt: 4000,
        content: "末班车驶过灯塔。",
        rev: 3,
      }),
      chapter({
        id: "c-pgone",
        projectId: "p-gone",
        volumeId: null,
        title: "灯塔",
        sortOrder: 0,
        wordCount: 50,
        updatedAt: 4000,
        content: "灯塔",
        rev: 3,
      }),
      // 卷墓碑：挂在下面的章节行保留但不可见
      { ...volume("v-gone", "p-old", "灯塔旧卷", 2, 4), rev: 4, deleted: true, fields: {}, updated_at: 2000 },
      // 章墓碑
      {
        ...chapter({
          id: "c-del",
          projectId: "p-old",
          volumeId: "v-1",
          title: "删除章 灯塔",
          sortOrder: 2,
          wordCount: 100,
          updatedAt: 3500,
          content: "灯塔",
          rev: 4,
        }),
        rev: 5,
        deleted: true,
        fields: {},
        updated_at: 4000,
      },
      // 项目墓碑
      {
        ...project("p-gone", "灯塔已删项目"),
        rev: 2,
        deleted: true,
        fields: {},
        updated_at: 6000,
      },
    ]);
  }

  it("按书架同序分组；范围过滤、归档包含、已删项目 / 卷 / 章排除", async () => {
    await seedSearchFixture();
    const all = await searchNovels("灯塔");
    expect(all.query).toBe("灯塔");
    expect(all.total).toBe(6);
    expect(all.bookCount).toBe(2);
    expect(all.chapterCount).toBe(3);
    expect(all.groups.map((group) => group.project.id)).toEqual(["p-arch", "p-old"]);

    const archived = all.groups[0];
    expect(archived.project).toMatchObject({ name: "旧站台", status: "archived" });
    expect(archived.total).toBe(2);
    expect(archived.rows).toHaveLength(1);
    expect(archived.rows[0]).toMatchObject({
      kind: "chapter",
      tags: ["章节", "正文"],
      chapterId: "c-arch",
      loc: "未分卷 · 第 1 章",
      count: 2,
    });

    const old = all.groups[1];
    expect(old.total).toBe(4);
    expect(old.chapterCount).toBe(2);
    expect(old.rows.map((row) => [row.kind, row.title, row.count])).toEqual([
      ["volume", "第二卷 · 灯塔", 1],
      ["chapter", "雾里的灯塔", 2],
      ["chapter", "番外 · 灯塔", 1],
    ]);
    expect(old.rows[0].loc).toBe("雾港纪事 · 1 章");
    expect(old.rows[1]).toMatchObject({
      tags: ["章节", "正文"],
      loc: "第一卷 · 归航 · 第 1 章",
      chapterId: "c-1",
    });
    // 已删章节 / 已删卷里的章 / 已删项目的章都不出现，备注也不参与搜索
    const allChapterIds = all.groups.flatMap((group) =>
      group.rows.filter((row) => row.chapterId).map((row) => row.chapterId),
    );
    expect(allChapterIds).toEqual(["c-arch", "c-1", "c-loose"]);
    expect((await searchNovels("灯塔备注")).total).toBe(0);

    const scoped = await searchNovels("灯塔", { scopeProjectId: "p-old" });
    expect(scoped.total).toBe(4);
    expect(scoped.groups.map((group) => group.project.id)).toEqual(["p-old"]);

    const archivedScope = await searchNovels("灯塔", { scopeProjectId: "p-arch" });
    expect(archivedScope.total).toBe(2);
    expect(archivedScope.groups[0].project.id).toBe("p-arch");

    const missingScope = await searchNovels("灯塔", { scopeProjectId: "nope" });
    expect(missingScope).toMatchObject({ total: 0, bookCount: 0, chapterCount: 0, groups: [] });
    expect((await searchNovels("   ")).total).toBe(0);
  });

  it("ASCII 大小写不敏感；%、_ 按字面量匹配；跨段落空格查询可命中", async () => {
    await seedSearchFixture();
    const english = await searchNovels("LIGHTHOUSE", { scopeProjectId: "p-old" });
    expect(english.total).toBe(1);
    expect(english.groups[0].rows[0]).toMatchObject({
      kind: "chapter",
      chapterId: "c-1",
      tags: ["正文"],
      count: 1,
    });
    expect(english.groups[0].rows[0].snippet).toContain("Lighthouse");

    const percent = await searchNovels("%", { scopeProjectId: "p-old" });
    expect(percent.total).toBe(1);
    expect(percent.groups[0].rows[0]).toMatchObject({
      chapterId: "c-2",
      tags: ["正文"],
      count: 1,
    });
    expect(percent.groups[0].rows[0].snippet).toContain("100%");

    const underscore = await searchNovels("_", { scopeProjectId: "p-old" });
    expect(underscore.total).toBe(1);
    expect(underscore.groups[0].rows[0].chapterId).toBe("c-2");

    // 正文换行位置输入空格：SQL 用 % 连接词做超集预筛，纯函数按「段落单空格拼接」精确命中
    const crossParagraph = await searchNovels("  拍岸。   灯塔 ", { scopeProjectId: "p-old" });
    expect(crossParagraph.total).toBe(1);
    expect(crossParagraph.groups[0].rows[0]).toMatchObject({ chapterId: "c-1", count: 1 });
  });

  it("Unicode 大小写查询（Café / CAFÉ）退回全量正文扫描，不漏结果", async () => {
    await applyPullChanges([
      project("p-uni", "Café Stories", {
        rev: 1,
        fields: { name: "Café Stories", status: "active", note: "", createdAt: 1000, updatedAt: 1000 },
      }),
      chapter({
        id: "c-uni",
        projectId: "p-uni",
        volumeId: null,
        title: "Mémoire",
        sortOrder: 0,
        wordCount: 10,
        updatedAt: 1000,
        content: "Un CAFÉ noir.",
        rev: 1,
      }),
    ]);
    const result = await searchNovels("café");
    expect(result.total).toBe(2);
    expect(result.groups[0].rows.map((row) => [row.kind, row.count])).toEqual([
      ["book", 1],
      ["chapter", 1],
    ]);
    expect(result.groups[0].rows[1]).toMatchObject({
      chapterId: "c-uni",
      tags: ["正文"],
      snippet: "Un CAFÉ noir.",
    });
  });

  it("maxRows 截断只影响展示行，不改变总命中与作品 / 章节数", async () => {
    await seedSearchFixture();
    const limited = await searchNovels("灯塔", { maxRows: 1 });
    expect(limited.total).toBe(6);
    expect(limited.bookCount).toBe(2);
    expect(limited.chapterCount).toBe(3);
    expect(limited.shownRows).toBe(1);
    expect(limited.totalRows).toBe(4);
    expect(limited.truncated).toBe(true);
    expect(limited.groups).toHaveLength(1);
    expect(limited.groups[0].project.id).toBe("p-arch");
  });
});

describe("最近搜索（本机 kv）", () => {
  it("去重、置顶、最多 5 条、空白忽略、清空；损坏值按空处理；不写 outbox", async () => {
    const outboxCount = async () => {
      const row = await getDatabase().getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox");
      return row?.n ?? 0;
    };
    expect(await getNovelSearchHistory()).toEqual([]);
    expect(await addNovelSearchHistory("   ")).toEqual([]);

    expect(await addNovelSearchHistory("  灯塔  ")).toEqual(["灯塔"]);
    for (const term of ["潮汐表", "邮筒", "站台", "灯塔 光", "第七个词"]) {
      await addNovelSearchHistory(term);
    }
    expect(await getNovelSearchHistory()).toEqual(["第七个词", "灯塔 光", "站台", "邮筒", "潮汐表"]);

    // 重复词移到最前，不增加条数
    expect(await addNovelSearchHistory("潮汐表")).toEqual([
      "潮汐表",
      "第七个词",
      "灯塔 光",
      "站台",
      "邮筒",
    ]);

    // 非数组 / 非法 JSON / 混入非字符串与重复项：清洗后仍按规则截断
    await setSetting(NOVEL_SEARCH_HISTORY_KEY, "{坏数据");
    expect(await getNovelSearchHistory()).toEqual([]);
    await setSetting(NOVEL_SEARCH_HISTORY_KEY, JSON.stringify({ a: 1 }));
    expect(await getNovelSearchHistory()).toEqual([]);
    await setSetting(
      NOVEL_SEARCH_HISTORY_KEY,
      JSON.stringify(["  灯塔 ", 3, "", "灯塔", "站台", "站台", "a", "aa", "aaa", "aaaa"]),
    );
    expect(await getNovelSearchHistory()).toEqual(["灯塔", "站台", "a", "aa", "aaa"]);

    expect(await outboxCount()).toBe(0);
    await clearNovelSearchHistory();
    expect(await getNovelSearchHistory()).toEqual([]);
    expect(await outboxCount()).toBe(0);
  });
});

describe("本机编辑草稿（kv）", () => {
  it("按书 / 章隔离读写；删除单章；不写业务表与 outbox", async () => {
    await saveNovelEditDraft("p-1", "c-1", {
      title: "标题甲",
      content: "正文甲",
      savedAt: 1797910000000,
      baseUpdatedAt: 1,
    });
    await saveNovelEditDraft("p-1", "c-2", { title: "标题乙", content: "正文乙" });
    await saveNovelEditDraft("p-2", "c-9", { title: "另一本书", content: "x" });

    const all = await getNovelEditDrafts();
    expect(all["p-1"]["c-1"]).toMatchObject({ title: "标题甲", content: "正文甲" });
    expect(all["p-1"]["c-2"].content).toBe("正文乙");
    expect(all["p-2"]["c-9"].title).toBe("另一本书");

    await deleteNovelEditDraft("p-1", "c-2");
    const after = await getNovelEditDrafts();
    expect(after["p-1"]["c-2"]).toBeUndefined();
    expect(after["p-1"]["c-1"]).toBeDefined();
    expect(after["p-2"]["c-9"]).toBeDefined();

    const outbox = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity LIKE 'novel_%'",
    );
    expect(outbox?.n).toBe(0);
  });

  it("损坏草稿根显式报错并保留；不合法写入抛错且不落库", async () => {
    await setSetting(NOVEL_EDIT_DRAFTS_KEY, "{broken");
    await expect(getNovelEditDrafts()).rejects.toThrow("已保留原始数据");
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe("{broken");

    await expect(
      saveNovelEditDraft("p-1", "c-1", { title: "   ", content: "x" }),
    ).rejects.toThrow();
    await expect(getNovelEditDrafts()).rejects.toThrow("已保留原始数据");
    expect(await getSetting(NOVEL_EDIT_DRAFTS_KEY)).toBe("{broken");
  });

  it("写盘失败向上抛出，不写假成功，旧草稿不被污染", async () => {
    await saveNovelEditDraft("p-1", "c-1", { title: "已存草稿", content: "原稿草稿" });
    // The actual save now uses a distinct connection. Inject the same disk
    // failure at its SQL write, not at the unrelated main handle.
    const open = SQLite.openDatabaseAsync;
    const openSpy = vi.spyOn(SQLite, "openDatabaseAsync").mockImplementationOnce(async (...args) => {
      const writer = await open(...args);
      vi.spyOn(writer, "runAsync").mockRejectedValueOnce(new Error("disk full"));
      return writer;
    });
    try {
      await expect(
        saveNovelEditDraft("p-1", "c-1", { title: "新标题", content: "新正文" }),
      ).rejects.toThrow("disk full");
    } finally {
      openSpy.mockRestore();
    }

    const after = await getNovelEditDrafts();
    expect(after["p-1"]["c-1"].title).toBe("已存草稿");
  });

  it("解除配对 / 重置同步后本机草稿仍保留，重新同步后按 projectId + chapterId 恢复", async () => {
    await applyPullChanges([
      project("p-1", "雾港纪事"),
      chapter({
        id: "c-1",
        projectId: "p-1",
        volumeId: null,
        title: "第一章",
        sortOrder: 0,
        wordCount: 4,
        updatedAt: 10,
        content: "原稿",
        rev: 3,
      }),
    ]);
    await saveNovelEditDraft("p-1", "c-1", {
      title: "手机改稿",
      content: "草稿正文",
      baseUpdatedAt: 10,
    });

    await resetSyncState();

    const drafts = await getNovelEditDrafts();
    expect(drafts["p-1"]["c-1"]).toMatchObject({ title: "手机改稿", content: "草稿正文" });
  });
});

describe("本机摘录与想法（kv）", () => {
  it("按书 / 章 / 段落隔离读写；删除单条；不写业务表与 outbox", async () => {
    const first = await saveNovelAnnotation("p-1", "c-1", 0, {
      excerpt: "潮水退到很远的地方",
      note: "潮声像在提醒她",
      savedAt: 1797910000000,
    });
    expect(first["p-1"]["c-1"]["0"]).toEqual({
      excerpt: "潮水退到很远的地方",
      note: "潮声像在提醒她",
      savedAt: 1797910000000,
    });

    await saveNovelAnnotation("p-1", "c-1", 2, { excerpt: "只摘录不写想法", note: "", savedAt: 1 });
    await saveNovelAnnotation("p-1", "c-2", 0, { excerpt: "另一章", note: "另一章想法", savedAt: 2 });
    await saveNovelAnnotation("p-2", "c-9", 1, { excerpt: "另一本书", note: "", savedAt: 3 });

    const all = await getNovelAnnotations();
    expect(Object.keys(all)).toEqual(["p-1", "p-2"]);
    expect(all["p-1"]["c-1"]["2"]).toMatchObject({ excerpt: "只摘录不写想法", note: "" });
    expect(all["p-1"]["c-2"]["0"].note).toBe("另一章想法");
    expect(all["p-2"]["c-9"]["1"].excerpt).toBe("另一本书");

    // 覆盖同一条：原地更新
    await saveNovelAnnotation("p-1", "c-1", 0, {
      excerpt: "潮水退到很远的地方",
      note: "改过的想法",
      savedAt: 1797910009999,
    });
    expect((await getNovelAnnotations())["p-1"]["c-1"]["0"].note).toBe("改过的想法");

    const afterDelete = await deleteNovelAnnotation("p-1", "c-1", 2);
    expect(afterDelete["p-1"]["c-1"]["2"]).toBeUndefined();
    expect(afterDelete["p-1"]["c-1"]["0"]).toBeDefined();
    expect(afterDelete["p-1"]["c-2"]["0"]).toBeDefined();
    expect(afterDelete["p-2"]["c-9"]["1"]).toBeDefined();

    // 删除不存在的条目：视为成功，其它条目不动
    const unchanged = await deleteNovelAnnotation("p-1", "c-1", 99);
    expect(unchanged["p-1"]["c-1"]["0"].note).toBe("改过的想法");

    const outbox = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity LIKE 'novel_%'",
    );
    expect(outbox?.n).toBe(0);
    // 不写 novel_* 业务表（本用例前没有同步数据）
    const chapters = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM novel_chapters",
    );
    expect(chapters?.n).toBe(0);
  });

  it("损坏 JSON / 非对象按空处理；scope 读取丢弃未知作品与失效章节；不合法写入抛错且不落库", async () => {
    await setSetting(NOVEL_ANNOTATIONS_KEY, "{broken");
    expect(await getNovelAnnotations()).toEqual({});

    await setSetting(NOVEL_ANNOTATIONS_KEY, JSON.stringify({ "p-1": { "c-1": { "0": { excerpt: "甲", note: "", savedAt: 1 } } } }));
    const scoped = await getNovelAnnotations({
      projectIds: new Set(["p-1"]),
      chapters: { "p-1": new Set(["c-other"]) },
    });
    expect(scoped).toEqual({});
    expect((await getNovelAnnotations())["p-1"]["c-1"]["0"].excerpt).toBe("甲");

    await setSetting(NOVEL_ANNOTATIONS_KEY, JSON.stringify({}));
    await expect(
      saveNovelAnnotation("p-1", "c-1", 0, { excerpt: "   ", note: "x" }),
    ).rejects.toThrow();
    await expect(
      saveNovelAnnotation("p-1", "c-1", 0, { excerpt: "有效摘录", note: "想".repeat(501) }),
    ).rejects.toThrow();
    await expect(
      saveNovelAnnotation("p-1", "c-1", -1, { excerpt: "有效摘录", note: "" }),
    ).rejects.toThrow();
    expect(await getNovelAnnotations()).toEqual({});
  });

  it("写盘失败向上抛出，不伪造新值，旧摘录不被污染", async () => {
    await saveNovelAnnotation("p-1", "c-1", 0, { excerpt: "原标题", note: "旧想法", savedAt: 1 });
    function failNextIndependentWrite() {
      const open = SQLite.openDatabaseAsync;
      return vi.spyOn(SQLite, "openDatabaseAsync").mockImplementationOnce(async (...args) => {
        const writer = await open(...args);
        vi.spyOn(writer, "runAsync").mockRejectedValueOnce(new Error("disk full"));
        return writer;
      });
    }
    const saveSpy = failNextIndependentWrite();
    try {
      await expect(
        saveNovelAnnotation("p-1", "c-1", 0, { excerpt: "新摘录", note: "新想法", savedAt: 2 }),
      ).rejects.toThrow("disk full");
    } finally { saveSpy.mockRestore(); }

    const afterSaveFail = await getNovelAnnotations();
    expect(afterSaveFail["p-1"]["c-1"]["0"]).toEqual({
      excerpt: "原标题",
      note: "旧想法",
      savedAt: 1,
    });

    const deleteSpy = failNextIndependentWrite();
    try { await expect(deleteNovelAnnotation("p-1", "c-1", 0)).rejects.toThrow("disk full"); }
    finally { deleteSpy.mockRestore(); }
    expect((await getNovelAnnotations())["p-1"]["c-1"]["0"].excerpt).toBe("原标题");
  });

  it("解除配对 / 重置同步不删除摘录键；重新同步后仍保留", async () => {
    await applyPullChanges([
      project("p-1", "雾港纪事"),
      chapter({
        id: "c-1",
        projectId: "p-1",
        volumeId: null,
        title: "第一章",
        sortOrder: 0,
        wordCount: 4,
        updatedAt: 10,
        content: "原稿",
        rev: 3,
      }),
    ]);
    await saveNovelAnnotation("p-1", "c-1", 0, {
      excerpt: "原稿",
      note: "本机想法",
      savedAt: 123,
    });

    await resetSyncState();

    // 业务副本被清掉，但摘录键原样保留
    expect(await getNovel("p-1")).toBeNull();
    const annotations = await getNovelAnnotations();
    expect(annotations["p-1"]["c-1"]["0"]).toEqual({
      excerpt: "原稿",
      note: "本机想法",
      savedAt: 123,
    });
  });
});

describe("本机书签与草稿待接收快照（kv）", () => {
  it("书签按书 / 章读写、覆盖、删除；损坏 JSON 按空处理；不写业务表与 outbox", async () => {
    expect(await getNovelBookmarks()).toEqual({});
    await saveNovelBookmark("p-1", "c-1", 0.25, 100);
    await saveNovelBookmark("p-1", "c-2", 0.5, 200);
    await saveNovelBookmark("p-2", "c-9", 0.75, 300);
    expect((await getNovelBookmarks())["p-1"]["c-1"]).toEqual({
      bookId: "p-1",
      chapterId: "c-1",
      savedAt: 100,
      percent: 0.25,
    });

    const updated = await saveNovelBookmark("p-1", "c-1", 0.8, 400);
    expect(updated["p-1"]["c-1"].percent).toBe(0.8);
    const afterDelete = await deleteNovelBookmark("p-1", "c-2");
    expect(afterDelete["p-1"]["c-2"]).toBeUndefined();
    expect(afterDelete["p-2"]["c-9"].percent).toBe(0.75);

    await setSetting(NOVEL_BOOKMARKS_KEY, "{broken");
    expect(await getNovelBookmarks()).toEqual({});
    await expect(saveNovelBookmark("p-1", "c-1", Number.NaN)).rejects.toThrow();

    const outbox = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity LIKE 'novel_%'",
    );
    expect(outbox?.n).toBe(0);
  });

  it("草稿待接收快照按书 / 章写入、重复发送覆盖；撤回清理；不写业务表与 outbox", async () => {
    expect(await getNovelDraftOutbox()).toEqual({});
    await saveNovelDraftOutboxRecord("p-1", "c-1", {
      title: "第一版",
      content: "甲",
      draftSavedAt: 10,
      baseUpdatedAt: 5,
      sentAt: 100,
    });
    const second = await saveNovelDraftOutboxRecord("p-1", "c-1", {
      title: "第二版",
      content: "乙",
      draftSavedAt: 11,
      baseUpdatedAt: 5,
      sentAt: 100,
    });
    expect(second["p-1"]["c-1"].title).toBe("第二版");
    expect(second["p-1"]["c-1"].sentAt).toBe(101);

    await saveNovelDraftOutboxRecord("p-2", "c-9", {
      title: "另一本",
      content: "丙",
      draftSavedAt: 12,
      baseUpdatedAt: null,
      sentAt: 200,
    });
    const afterDelete = await deleteNovelDraftOutboxRecord("p-1", "c-1");
    expect(afterDelete["p-1"]).toBeUndefined();
    expect(afterDelete["p-2"]["c-9"].title).toBe("另一本");

    await setSetting(NOVEL_DRAFT_OUTBOX_KEY, "{broken");
    await expect(getNovelDraftOutbox()).rejects.toThrow("已保留原始数据");
    expect(await getSetting(NOVEL_DRAFT_OUTBOX_KEY)).toBe("{broken");
    await expect(
      saveNovelDraftOutboxRecord("p-1", "c-1", {
        title: "  ",
        content: "x",
        draftSavedAt: 1,
        baseUpdatedAt: null,
      }),
    ).rejects.toThrow();

    const outbox = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity LIKE 'novel_%'",
    );
    expect(outbox?.n).toBe(0);
    const chapters = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM novel_chapters",
    );
    expect(chapters?.n).toBe(0);
  });

  it("重置同步不删除书签与待接收快照；重新同步后仍保留", async () => {
    await applyPullChanges([
      project("p-1", "雾港纪事"),
      chapter({
        id: "c-1",
        projectId: "p-1",
        volumeId: null,
        title: "第一章",
        sortOrder: 0,
        wordCount: 4,
        updatedAt: 10,
        content: "原稿",
        rev: 3,
      }),
    ]);
    await saveNovelBookmark("p-1", "c-1", 0.4, 50);
    await saveNovelDraftOutboxRecord("p-1", "c-1", {
      title: "手机改稿",
      content: "草稿正文",
      draftSavedAt: 60,
      baseUpdatedAt: 10,
      sentAt: 70,
    });

    await resetSyncState();

    expect(await getNovel("p-1")).toBeNull();
    expect((await getNovelBookmarks())["p-1"]["c-1"].percent).toBe(0.4);
    expect((await getNovelDraftOutbox())["p-1"]["c-1"].title).toBe("手机改稿");
  });
});