// 小说只读同步落库测试：v14 三表的 pull 应用 / 版本比较 / 墓碑与级联 / 解除配对清理。
// 走真实 SQL（node:sqlite harness），db/sync.ts 与 db/novels.ts 原样运行。
import { beforeEach, describe, expect, it } from "vitest";

import type { Change } from "../../lib/sync/protocol";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import {
  addNovelSearchHistory,
  getNovel,
  getNovelChapter,
  getNovelReadingPosition,
  getNovelSearchHistory,
  listNovelChapters,
  listNovelProjects,
  listNovelVolumes,
  setNovelReadingPosition,
} from "../novels";
import { applyPullChanges, resetSyncState } from "../sync";

function projectChange(overrides: Partial<Change> = {}): Change {
  return {
    entity: "novel_project",
    id: "p-1",
    rev: 1,
    deleted: false,
    fields: {
      name: "雾港纪事",
      status: "active",
      note: "第 2 卷重写中",
      createdAt: 1000,
      updatedAt: 1000,
    },
    updated_at: 1000,
    ...overrides,
  };
}

function volumeChange(overrides: Partial<Change> = {}): Change {
  return {
    entity: "novel_volume",
    id: "v-1",
    rev: 2,
    deleted: false,
    fields: { projectId: "p-1", title: "第一卷 · 归航", sortOrder: 0, createdAt: 1000, updatedAt: 1000 },
    updated_at: 1000,
    ...overrides,
  };
}

function chapterChange(overrides: Partial<Change> = {}): Change {
  return {
    entity: "novel_chapter",
    id: "c-1",
    rev: 3,
    deleted: false,
    fields: {
      projectId: "p-1",
      volumeId: "v-1",
      title: "雾里的灯塔",
      content: "初稿正文",
      wordCount: 4,
      sortOrder: 0,
      createdAt: 1000,
      updatedAt: 1000,
    },
    updated_at: 1000,
    ...overrides,
  };
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});

describe("小说只读变更落库", () => {
  it("项目 / 卷 / 章依次到达后可在查询层读到，且不产生任何 outbox", async () => {
    const result = await applyPullChanges([projectChange(), volumeChange(), chapterChange()]);
    expect(result).toMatchObject({ applied: 3, deleted: 0, stale: 0, skipped: 0 });

    const projects = await listNovelProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({
      id: "p-1",
      name: "雾港纪事",
      status: "active",
      note: "第 2 卷重写中",
      volumeCount: 1,
      chapterCount: 1,
      wordCount: 4,
      lastChapterId: "c-1",
      lastChapterNo: 1,
      lastChapterTitle: "雾里的灯塔",
    });

    const chapter = await getNovelChapter("c-1");
    expect(chapter).toMatchObject({ projectId: "p-1", volumeId: "v-1", content: "初稿正文" });

    const outbox = await getDatabase().getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity LIKE 'novel_%'",
    );
    expect(outbox?.n).toBe(0);
  });

  it("乱序到达（章先于项目/卷）也能落地；分页补齐后目录可见", async () => {
    await applyPullChanges([chapterChange()]);
    // 章先到：行已落库，但项目还没到，书架看不到任何书。
    expect(await listNovelProjects()).toEqual([]);
    expect((await getNovelChapter("c-1"))?.title).toBe("雾里的灯塔");

    await applyPullChanges([volumeChange(), projectChange()]);
    expect((await getNovel("p-1"))?.chapterCount).toBe(1);
    expect((await listNovelChapters("p-1")).map((item) => item.id)).toEqual(["c-1"]);
  });

  it("旧版本（rev 不大于已应用版本）被跳过，不覆盖新正文", async () => {
    await applyPullChanges([
      projectChange(),
      volumeChange(),
      chapterChange({ rev: 5, fields: { ...chapterChange().fields, content: "第五版", wordCount: 3 } }),
    ]);
    const stale = await applyPullChanges([
      chapterChange({ rev: 4, fields: { ...chapterChange().fields, content: "第四版", wordCount: 3 } }),
    ]);
    expect(stale).toMatchObject({ applied: 0, deleted: 0, skipped: 1 });
    expect((await getNovelChapter("c-1"))?.content).toBe("第五版");

    const same = await applyPullChanges([
      chapterChange({ rev: 5, fields: { ...chapterChange().fields, content: "同版改写", wordCount: 3 } }),
    ]);
    expect(same.skipped).toBe(1);
    expect((await getNovelChapter("c-1"))?.content).toBe("第五版");
  });

  it("章墓碑：从目录消失；更旧的正文变更不能复活它", async () => {
    await applyPullChanges([projectChange(), volumeChange(), chapterChange()]);
    const deleted = await applyPullChanges([
      chapterChange({ rev: 6, deleted: true, fields: {}, updated_at: 2000 }),
    ]);
    expect(deleted.deleted).toBe(1);
    expect(await getNovelChapter("c-1")).toBeNull();
    expect(await listNovelChapters("p-1")).toEqual([]);
    const project = await getNovel("p-1");
    expect(project).toMatchObject({ chapterCount: 0, wordCount: 0, lastChapterId: null, lastChapterNo: 0 });

    const stale = await applyPullChanges([
      chapterChange({ rev: 5, fields: { ...chapterChange().fields, content: "旧稿", wordCount: 2 } }),
    ]);
    expect(stale.skipped).toBe(1);
    expect(await getNovelChapter("c-1")).toBeNull();

    // 墓碑之前不存在的记录直接忽略，不建空行
    const unknown = await applyPullChanges([
      chapterChange({ id: "c-ghost", rev: 9, deleted: true, fields: {} }),
    ]);
    expect(unknown.skipped).toBe(1);
  });

  it("卷墓碑：挂在该卷下的章节一起从目录与统计里消失，但章节行不被写成墓碑", async () => {
    await applyPullChanges([projectChange(), volumeChange(), chapterChange()]);
    await applyPullChanges([
      volumeChange({ rev: 4, deleted: true, fields: {}, updated_at: 2000 }),
    ]);

    expect(await listNovelVolumes("p-1")).toEqual([]);
    expect(await listNovelChapters("p-1")).toEqual([]);
    expect((await getNovel("p-1"))?.chapterCount).toBe(0);

    const chapterRow = await getDatabase().getFirstAsync<{ deleted_at: number | null }>(
      "SELECT deleted_at FROM novel_chapters WHERE id = 'c-1'",
    );
    expect(chapterRow?.deleted_at).toBeNull();
  });

  it("项目墓碑：级联清掉本机同项目的卷与章，书架与详情都不可见", async () => {
    await applyPullChanges([projectChange(), volumeChange(), chapterChange()]);
    await applyPullChanges([
      projectChange({ rev: 7, deleted: true, fields: {}, updated_at: 3000 }),
    ]);

    expect(await listNovelProjects()).toEqual([]);
    expect(await getNovel("p-1")).toBeNull();
    expect(await listNovelVolumes("p-1")).toEqual([]);
    expect(await listNovelChapters("p-1")).toEqual([]);

    const rows = await getDatabase().getAllAsync<{ id: string; deleted_at: number | null }>(
      "SELECT id, deleted_at FROM novel_volumes WHERE project_id = 'p-1'",
    );
    expect(rows[0]?.deleted_at).not.toBeNull();
    const chapterRows = await getDatabase().getAllAsync<{ id: string; deleted_at: number | null }>(
      "SELECT id, deleted_at FROM novel_chapters WHERE project_id = 'p-1'",
    );
    expect(chapterRows[0]?.deleted_at).not.toBeNull();

    // 更旧的项目内容变更不能把书复活
    const stale = await applyPullChanges([
      projectChange({ rev: 6, fields: { ...projectChange().fields, name: "旧书名" } }),
    ]);
    expect(stale.skipped).toBe(1);
    expect(await getNovel("p-1")).toBeNull();
  });

  it("未分卷章节（volumeId: null）也能落库并排在卷章节之后", async () => {
    await applyPullChanges([
      projectChange(),
      volumeChange(),
      chapterChange(),
      chapterChange({
        id: "c-loose",
        rev: 4,
        fields: {
          ...chapterChange().fields,
          volumeId: null,
          title: "番外",
          sortOrder: 9,
        },
      }),
    ]);
    const chapters = await listNovelChapters("p-1");
    expect(chapters.map((item) => item.id)).toEqual(["c-1", "c-loose"]);
    expect(chapters[1]?.volumeId).toBeNull();
  });

  it("解除配对重置同步状态时一并清空小说只读副本、阅读位置与最近搜索", async () => {
    await applyPullChanges([projectChange(), volumeChange(), chapterChange()]);
    await setNovelReadingPosition("p-1", "c-1", 0.46);
    await addNovelSearchHistory("灯塔");
    expect(await getNovelSearchHistory()).toEqual(["灯塔"]);
    expect(await getNovelReadingPosition("p-1")).toEqual({ chapterId: "c-1", percent: 0.46 });
    await resetSyncState();
    expect(await listNovelProjects()).toEqual([]);
    expect(await getNovelReadingPosition("p-1")).toBeNull();
    expect(await getNovelSearchHistory()).toEqual([]);
    const counts = await getDatabase().getFirstAsync<{ p: number; v: number; c: number }>(
      `SELECT
         (SELECT COUNT(*) FROM novel_projects) AS p,
         (SELECT COUNT(*) FROM novel_volumes) AS v,
         (SELECT COUNT(*) FROM novel_chapters) AS c`,
    );
    expect(counts).toEqual({ p: 0, v: 0, c: 0 });
  });
});