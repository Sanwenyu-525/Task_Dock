// 小说草稿待接收快照入队：同章覆盖旧快照、字段完整、计数与撤回清理。
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildPendingOps,
  countPendingSyncOps,
  queueNovelDraftSync,
  removeNovelDraftSync,
} from "../sync";
import { closeDatabase, openDatabase } from "../database";

const base = {
  projectId: "p1",
  chapterId: "c1",
  title: "第一章",
  content: "第一版正文",
  draftSavedAt: 1000,
  baseUpdatedAt: 900,
  sentAt: 1000,
};

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});

describe("novel_draft sync outbox", () => {
  it("同章重复保存只保留最新一条待发送快照", async () => {
    await queueNovelDraftSync(base);
    await queueNovelDraftSync({
      ...base,
      content: "第二版正文",
      draftSavedAt: 2000,
      sentAt: 2000,
    });

    expect(await countPendingSyncOps()).toBe(1);
    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].entity).toBe("novel_draft");
    expect(ops[0].targetId).toBe("p1:c1");
    expect(ops[0].op).toMatchObject({
      entity: "novel_draft",
      id: "p1:c1",
      base_rev: 0,
      patch: {
        projectId: "p1",
        chapterId: "c1",
        title: "第一章",
        content: "第二版正文",
        draftSavedAt: 2000,
        baseUpdatedAt: 900,
        sentAt: 2000,
      },
    });
    expect(ops[0].op.deleted).toBeUndefined();
  });

  it("不同章节各自保留一条待发送快照，撤回只移除指定章节", async () => {
    await queueNovelDraftSync(base);
    await queueNovelDraftSync({
      ...base,
      chapterId: "c2",
      title: "第二章",
      content: "第二章草稿",
      sentAt: 1500,
      draftSavedAt: 1500,
    });
    expect(await countPendingSyncOps()).toBe(2);

    await removeNovelDraftSync("p1", "c1");
    expect(await countPendingSyncOps()).toBe(1);
    const ops = await buildPendingOps();
    expect(ops.map((item) => item.targetId)).toEqual(["p1:c2"]);
  });

  it("结构损坏的 novel_draft payload 会被跳过，不推送半截数据", async () => {
    const db = (await import("../database")).getDatabase();
    await db.runAsync(
      `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at, state)
       VALUES ('bad-op', 'novel_draft', 'p1:c1', 0, ?, 1, 'pending')`,
      [JSON.stringify({ type: "create", patch: { projectId: "p1" } })],
    );
    expect(await buildPendingOps()).toEqual([]);
  });
});