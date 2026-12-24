// 冲突「按字段合并」数据层测试：真实 SQL（node:sqlite harness）跑 db/conflictMerge.ts。
import { beforeEach, describe, expect, it } from "vitest";

import type { Change } from "../../lib/sync/protocol";
import { readConflictMergePreview, resolveConflictWithMerge } from "../conflictMerge";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import {
  applyPullChanges,
  buildPendingOps,
  countSyncConflicts,
  listSyncConflicts,
  settlePush,
} from "../sync";

function taskChange(overrides: Partial<Change> = {}): Change {
  return {
    entity: "task",
    id: "t-1",
    rev: 1,
    deleted: false,
    fields: {
      title: "任务一",
      description: "",
      status: "pending",
      priority: 1,
      category: null,
      tags: [],
      dueAt: null,
      remindAt: null,
      advanceMinutes: null,
      recurrenceRule: null,
      createdAt: 100,
      updatedAt: 100,
      completedAt: null,
    },
    updated_at: 100,
    ...overrides,
  };
}

function noteChange(overrides: Partial<Change> = {}): Change {
  return {
    entity: "note",
    id: "n-1",
    rev: 1,
    deleted: false,
    fields: {
      title: "桌面笔记",
      body: "桌面正文",
      pinned: false,
      favorited: false,
      createdAt: 100,
      updatedAt: 100,
    },
    updated_at: 100,
    ...overrides,
  };
}

function captureChange(overrides: Partial<Change> = {}): Change {
  return {
    entity: "capture",
    id: "c-1",
    rev: 1,
    deleted: false,
    fields: { clientId: "cid-1", content: "桌面内容", kind: "text", createdAt: 100 },
    updated_at: 100,
    ...overrides,
  };
}

async function enqueueUpdate(entity: string, targetId: string, baseRev: number, opId = "op-local"): Promise<void> {
  await getDatabase().runAsync(
    `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at, state)
     VALUES (?, ?, ?, ?, '{"type":"update"}', 10, 'pending')`,
    [opId, entity, targetId, baseRev],
  );
}

async function pushConflict(entity: string, targetId: string, serverRecord: Change): Promise<void> {
  const pending = await buildPendingOps();
  const opId = pending.find((item) => item.entity === entity && item.targetId === targetId)?.op.op_id;
  if (!opId) throw new Error("测试准备失败：没有待发操作");
  await settlePush(
    { ack: [], conflicts: [{ op_id: opId, reason: "revision_mismatch", server_record: serverRecord }] },
    pending,
  );
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});

describe("readConflictMergePreview", () => {
  it("任务冲突列出两端不同的字段，相同的字段标记为一致", async () => {
    await applyPullChanges([taskChange({ rev: 3 })]);
    await getDatabase().runAsync(
      "UPDATE tasks SET title = '本机标题', description = '本机描述', priority = 3, due_at = 12345 WHERE id = 't-1'",
    );
    await enqueueUpdate("task", "t-1", 3);
    await pushConflict(
      "task",
      "t-1",
      taskChange({
        rev: 7,
        fields: {
          ...taskChange().fields,
          title: "桌面标题",
          description: "桌面描述",
          priority: 2,
          tags: ["工作", "紧急"],
          dueAt: 99999,
          status: "completed",
        },
      }),
    );
    const conflict = (await listSyncConflicts())[0];
    const preview = await readConflictMergePreview(conflict);
    expect(preview.mergeable).toBe(true);
    expect(preview.entity).toBe("task");
    const byKey = Object.fromEntries(preview.fields.map((field) => [field.key, field]));
    expect(byKey.title).toMatchObject({ localText: "本机标题", serverText: "桌面标题", differs: true });
    expect(byKey.description).toMatchObject({ differs: true });
    expect(byKey.priority).toMatchObject({ localText: "P3", serverText: "P2", differs: true });
    expect(byKey.tags).toMatchObject({ localText: "无", serverText: "工作、紧急", differs: true });
    expect(byKey.status).toMatchObject({ localText: "待办", serverText: "已完成", differs: true });
    // 两端都没填的字段（提醒 / 重复 / 完成时间等）标记为一致。
    expect(byKey.remindAt.differs).toBe(false);
    expect(byKey.recurrenceRule.differs).toBe(false);
    // 白名单：不含 createdAt / updatedAt。
    expect(byKey.createdAt).toBeUndefined();
    expect(byKey.updatedAt).toBeUndefined();
  });

  it("不可合并场景返回原因：桌面端删除、缺少快照、本机已删、生活实体", async () => {
    await applyPullChanges([taskChange({ rev: 3 }), noteChange({ rev: 2 }), captureChange({ rev: 1 })]);
    await enqueueUpdate("task", "t-1", 3, "op-t");
    await pushConflict("task", "t-1", taskChange({ rev: 4, deleted: true, fields: {} }));
    const deleted = (await listSyncConflicts()).find((row) => row.entity === "task")!;
    expect(await readConflictMergePreview(deleted)).toMatchObject({ mergeable: false, reason: "桌面端已删除该记录" });

    await getDatabase().runAsync(
      `INSERT INTO sync_conflicts (op_id, entity, target_id, reason, server_json, created_at)
       VALUES ('op-no-json', 'note', 'n-1', 'revision_mismatch', NULL, 1)`,
    );
    const missing = (await listSyncConflicts()).find((row) => row.op_id === "op-no-json")!;
    expect(await readConflictMergePreview(missing)).toMatchObject({ mergeable: false });

    await getDatabase().runAsync("UPDATE captures SET deleted_at = 1 WHERE id = 'c-1'");
    await getDatabase().runAsync(
      `INSERT INTO sync_conflicts (op_id, entity, target_id, reason, server_json, created_at)
       VALUES ('op-local-deleted', 'capture', 'c-1', 'revision_mismatch', ?, 1)`,
      [JSON.stringify(captureChange({ rev: 5 }))],
    );
    const localDeleted = (await listSyncConflicts()).find((row) => row.op_id === "op-local-deleted")!;
    expect(await readConflictMergePreview(localDeleted)).toMatchObject({
      mergeable: false,
      reason: "本机记录不存在或已删除",
    });

    await getDatabase().runAsync(
      `INSERT INTO sync_conflicts (op_id, entity, target_id, reason, server_json, created_at)
       VALUES ('op-life', 'life_item', 'item-1', 'revision_mismatch', ?, 1)`,
      [JSON.stringify({ entity: "life_item", id: "item-1", rev: 2, deleted: false, fields: {}, updated_at: 2 })],
    );
    const life = (await listSyncConflicts()).find((row) => row.op_id === "op-life")!;
    expect(await readConflictMergePreview(life)).toMatchObject({ entity: null, mergeable: false });
  });
});

describe("resolveConflictWithMerge", () => {
  it("任务按字段合并：选桌面端的字段取桌面值，其余保留本机，并以桌面版本重新入队", async () => {
    await applyPullChanges([taskChange({ rev: 3 })]);
    await getDatabase().runAsync(
      "UPDATE tasks SET title = '本机标题', description = '本机描述', priority = 3, due_at = 12345 WHERE id = 't-1'",
    );
    await enqueueUpdate("task", "t-1", 3);
    await pushConflict(
      "task",
      "t-1",
      taskChange({
        rev: 7,
        fields: {
          ...taskChange().fields,
          title: "桌面标题",
          description: "桌面描述",
          priority: 2,
          tags: ["工作"],
          dueAt: 99999,
          status: "completed",
        },
      }),
    );
    expect(await countSyncConflicts()).toBe(1);
    const conflict = (await listSyncConflicts())[0];

    await resolveConflictWithMerge(conflict, {
      title: "server",
      description: "local",
      priority: "server",
      tags: "server",
      dueAt: "server",
      status: "local",
    });

    const row = await getDatabase().getFirstAsync<{
      title: string;
      description: string;
      priority: number;
      tags: string;
      due_at: number | null;
      status: string;
      server_rev: number;
      updated_at: number;
    }>("SELECT * FROM tasks WHERE id = 't-1'");
    expect(row).toMatchObject({
      title: "桌面标题",
      description: "本机描述",
      priority: 2,
      tags: JSON.stringify(["工作"]),
      due_at: 99999,
      status: "pending",
      server_rev: 7,
    });
    expect(row?.updated_at ?? 0).toBeGreaterThan(100);
    expect(await countSyncConflicts()).toBe(0);

    // 冲突守卫已换成新的 update 操作：base_rev 对齐桌面端版本，patch 是合并后的完整本机行。
    const outbox = await getDatabase().getAllAsync<{ base_rev: number; state: string; payload: string }>(
      "SELECT base_rev, state, payload FROM outbox WHERE entity = 'task' AND target_id = 't-1'",
    );
    expect(outbox).toHaveLength(1);
    expect(outbox[0].base_rev).toBe(7);
    expect(outbox[0].state).toBe("pending");
    expect(JSON.parse(outbox[0].payload)).toEqual({ type: "update" });
    const pending = await buildPendingOps();
    expect(pending).toHaveLength(1);
    expect(pending[0].op).toMatchObject({ base_rev: 7, entity: "task", id: "t-1" });
    expect(pending[0].op.patch).toMatchObject({
      title: "桌面标题",
      description: "本机描述",
      priority: 2,
      tags: ["工作"],
      dueAt: 99999,
      status: "pending",
    });
  });

  it("笔记按字段合并：未选择或选本机的字段保留本机，布尔字段按 0/1 落库", async () => {
    await applyPullChanges([noteChange({ rev: 2 })]);
    await getDatabase().runAsync(
      "UPDATE notes SET title = '本机笔记', pinned = 0, favorited = 1 WHERE id = 'n-1'",
    );
    await enqueueUpdate("note", "n-1", 2);
    await pushConflict(
      "note",
      "n-1",
      noteChange({
        rev: 5,
        fields: {
          title: "桌面笔记 2",
          body: "桌面正文",
          pinned: true,
          favorited: true,
          createdAt: 100,
          updatedAt: 200,
        },
      }),
    );
    const conflict = (await listSyncConflicts())[0];
    const preview = await readConflictMergePreview(conflict);
    const differing = preview.fields.filter((field) => field.differs).map((field) => field.key);
    expect(differing).toEqual(["title", "pinned"]);

    await resolveConflictWithMerge(conflict, { pinned: "server" });
    const row = await getDatabase().getFirstAsync<{
      title: string;
      body: string;
      pinned: number;
      favorited: number;
      server_rev: number;
    }>("SELECT * FROM notes WHERE id = 'n-1'");
    expect(row).toMatchObject({
      title: "本机笔记",
      body: "桌面正文",
      pinned: 1,
      favorited: 1,
      server_rev: 5,
    });
    const pending = await buildPendingOps();
    expect(pending[0].op.base_rev).toBe(5);
    expect(pending[0].op.patch).toMatchObject({
      title: "本机笔记",
      body: "桌面正文",
      pinned: true,
      favorited: true,
    });
  });

  it("收集箱按字段合并：内容取桌面端、类型保留本机并重新入队", async () => {
    await applyPullChanges([captureChange({ rev: 1 })]);
    await getDatabase().runAsync("UPDATE captures SET content = '本机内容', kind = 'idea' WHERE id = 'c-1'");
    await enqueueUpdate("capture", "c-1", 1);
    await pushConflict(
      "capture",
      "c-1",
      captureChange({ rev: 4, fields: { clientId: "cid-1", content: "桌面新内容", kind: "link", createdAt: 100 } }),
    );
    const conflict = (await listSyncConflicts())[0];
    const preview = await readConflictMergePreview(conflict);
    expect(preview.fields.filter((field) => field.differs).map((field) => field.key)).toEqual([
      "content",
      "kind",
    ]);
    await resolveConflictWithMerge(conflict, { content: "server" });
    const row = await getDatabase().getFirstAsync<{ content: string; kind: string; server_rev: number }>(
      "SELECT content, kind, server_rev FROM captures WHERE id = 'c-1'",
    );
    expect(row).toEqual({ content: "桌面新内容", kind: "idea", server_rev: 4 });
    expect((await buildPendingOps())[0].op).toMatchObject({
      base_rev: 4,
      patch: { clientId: "cid-1", content: "桌面新内容", kind: "idea" },
    });
  });

  it("冲突已被新快照替换时拒绝合并且不改动本机行与冲突", async () => {
    await applyPullChanges([taskChange({ rev: 3 })]);
    await getDatabase().runAsync("UPDATE tasks SET title = '本机标题' WHERE id = 't-1'");
    await enqueueUpdate("task", "t-1", 3);
    await pushConflict("task", "t-1", taskChange({ rev: 7, fields: { ...taskChange().fields, title: "桌面标题 A" } }));
    const stale = (await listSyncConflicts())[0];
    await getDatabase().runAsync(
      "UPDATE sync_conflicts SET server_json = ?, reason = 'revision_mismatch' WHERE op_id = ?",
      [JSON.stringify(taskChange({ rev: 8, fields: { ...taskChange().fields, title: "桌面标题 B" } })), stale.op_id],
    );

    await expect(resolveConflictWithMerge(stale, { title: "server" })).rejects.toThrow("冲突已更新");
    const row = await getDatabase().getFirstAsync<{ title: string; server_rev: number }>(
      "SELECT title, server_rev FROM tasks WHERE id = 't-1'",
    );
    expect(row).toEqual({ title: "本机标题", server_rev: 3 });
    expect(await countSyncConflicts()).toBe(1);
  });

  it("不支持的实体类型明确报错", async () => {
    await expect(
      resolveConflictWithMerge(
        { op_id: "op-life", entity: "life_item", target_id: "item-1", reason: "revision_mismatch", server_json: null, created_at: 1 },
        {},
      ),
    ).rejects.toThrow("暂不支持按字段合并");
  });
});