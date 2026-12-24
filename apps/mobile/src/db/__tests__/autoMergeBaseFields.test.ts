// 自动字段级合并的手机端基线记录：updateTask / updateNote / toggleTask 在本机编辑
// 入队时记录改动前基线，buildPendingOps 合并成 push op 的 base_fields；缺失/超限/不完整
// 基线必须保守地不发送（桌面端退回手动冲突流程）。
import { beforeEach, describe, expect, it } from "vitest";

import { serializeRecurrence } from "../../domain/recurrence";
import type { Change } from "../../lib/sync/protocol";
import { applyPullChanges, buildPendingOps, requeueCurrentVersion } from "../sync";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { updateNote } from "../notes";
import {
  OUTBOX_BASE_FIELDS_MAX_BYTES,
  attachBaseFields,
  noteBaseSnapshot,
  pickBaseFields,
  taskBaseSnapshot,
  utf8ByteLength,
} from "../outboxBase";
import { createTask, toggleTask, updateTask } from "../tasks";

function taskChange(overrides: Partial<Change> = {}): Change {
  return {
    entity: "task",
    id: "t-1",
    rev: 5,
    deleted: false,
    fields: {
      title: "原标题",
      description: "",
      status: "pending",
      priority: 1,
      category: null,
      tags: ["keep"],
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
    rev: 3,
    deleted: false,
    fields: {
      title: "原笔记",
      body: "原正文",
      pinned: false,
      favorited: false,
      createdAt: 100,
      updatedAt: 100,
    },
    updated_at: 100,
    ...overrides,
  };
}

async function readOutboxPayloads(): Promise<Array<Record<string, unknown>>> {
  const rows = await getDatabase().getAllAsync<{ payload: string }>(
    "SELECT payload FROM outbox ORDER BY rowid ASC",
  );
  return rows.map((row) => JSON.parse(row.payload) as Record<string, unknown>);
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});

describe("outboxBase 纯函数", () => {
  it("UTF-8 字节数：ASCII / 中文 / 代理对", () => {
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("标题")).toBe(6);
    expect(utf8ByteLength("📝")).toBe(4);
  });

  it("任务基线归一化与服务端 fields 对齐", () => {
    const snapshot = taskBaseSnapshot({
      title: "标题",
      description: "描述",
      status: "completed",
      priority: 9,
      category: "   ",
      tags: ["a", "b"],
      dueAt: 1000,
      remindAt: null,
      advanceMinutes: 0,
      recurrenceRule: "",
      completedAt: 2000,
    });
    expect(snapshot).toEqual({
      title: "标题",
      description: "描述",
      status: "completed",
      priority: 3,
      category: null,
      tags: ["a", "b"],
      dueAt: 1000,
      remindAt: null,
      advanceMinutes: null,
      recurrenceRule: null,
      completedAt: 2000,
    });
  });

  it("pickBaseFields 只取存在的改动键；空基线不附带 base_fields", () => {
    const snapshot = noteBaseSnapshot({ title: "T", body: "B", pinned: true, favorited: false });
    expect(pickBaseFields(snapshot, ["title", "notAField"])).toEqual({ title: "T" });
    expect(attachBaseFields({})).toEqual({});
  });

  it("基线超过字节预算时不携带，退回手动冲突", () => {
    const big = attachBaseFields({ body: "字".repeat(OUTBOX_BASE_FIELDS_MAX_BYTES) });
    expect(big).toEqual({});
  });
});

describe("自动合并基线入队与合并", () => {
  it("updateTask 记录改动字段旧值；多次编辑合并时同字段保留最早基线", async () => {
    await applyPullChanges([taskChange()]);

    await updateTask("t-1", { title: "手机新标题" });
    await updateTask("t-1", { priority: 2, category: "学习" });
    await updateTask("t-1", { title: "手机再改标题" });

    const payloads = await readOutboxPayloads();
    expect(payloads).toHaveLength(3);
    expect(payloads[0].base_fields).toEqual({ title: "原标题" });
    expect(payloads[1].base_fields).toEqual({ priority: 1, category: null });
    expect(payloads[2].base_fields).toEqual({ title: "手机新标题" });

    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].op.base_rev).toBe(5);
    expect(ops[0].op.patch).toMatchObject({
      title: "手机再改标题",
      priority: 2,
      category: "学习",
      tags: ["keep"],
    });
    expect(ops[0].op.base_fields).toEqual({
      title: "原标题",
      priority: 1,
      category: null,
    });
  });

  it("toggleTask 普通完成记录 status/completedAt 基线", async () => {
    await applyPullChanges([taskChange()]);
    await toggleTask("t-1");

    const payloads = await readOutboxPayloads();
    expect(payloads[0].type).toBe("status");
    expect(payloads[0].base_fields).toEqual({ status: "pending", completedAt: null });

    const ops = await buildPendingOps();
    expect(ops[0].op.base_fields).toEqual({ status: "pending", completedAt: null });
    expect(ops[0].op.patch).toMatchObject({ status: "completed" });
  });

  it("toggleTask 重复任务推进期次记录 dueAt/remindAt 基线", async () => {
    const dueAt = Date.now() + 24 * 60 * 60 * 1000;
    const remindAt = dueAt - 10 * 60_000;
    await applyPullChanges([
      taskChange({
        fields: {
          ...taskChange().fields,
          dueAt,
          remindAt,
          advanceMinutes: 10,
          recurrenceRule: serializeRecurrence({
            freq: "daily",
            interval: 1,
            by_weekday: [],
            by_monthday: null,
          }),
        },
      }),
    ]);

    const outcome = await toggleTask("t-1");
    expect(outcome.advanced).not.toBeNull();
    const payloads = await readOutboxPayloads();
    expect(payloads[0].type).toBe("advance");
    expect(payloads[0].base_fields).toEqual({ dueAt, remindAt });

    const ops = await buildPendingOps();
    expect(ops[0].op.base_fields).toEqual({ dueAt, remindAt });
    expect(ops[0].op.patch.dueAt).toBe(outcome.task?.dueAt);
  });

  it("status 与 update 多次本地编辑合并基线键，覆盖两端不同字段", async () => {
    await applyPullChanges([taskChange()]);
    await updateTask("t-1", { title: "手机新标题" });
    await toggleTask("t-1");

    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].op.base_fields).toEqual({
      title: "原标题",
      status: "pending",
      completedAt: null,
    });
    // patch 仍是最终整行
    expect(ops[0].op.patch).toMatchObject({ title: "手机新标题", status: "completed" });
  });

  it("updateNote 记录改动字段基线（title/body 多次编辑合并）", async () => {
    await applyPullChanges([noteChange()]);
    await updateNote("n-1", { title: "手机标题" });
    await updateNote("n-1", { body: "手机正文", pinned: true });
    await updateNote("n-1", { title: "手机标题二改" });

    const payloads = await readOutboxPayloads();
    expect(payloads[0].base_fields).toEqual({ title: "原笔记" });
    expect(payloads[1].base_fields).toEqual({ body: "原正文", pinned: false });

    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].op.base_rev).toBe(3);
    expect(ops[0].op.base_fields).toEqual({
      title: "原笔记",
      body: "原正文",
      pinned: false,
    });
    expect(ops[0].op.patch).toMatchObject({
      title: "手机标题二改",
      body: "手机正文",
      pinned: true,
    });
  });

  it("缺基线的行（如冲突后 requeue）使整组不携带 base_fields", async () => {
    await applyPullChanges([taskChange()]);
    await updateTask("t-1", { title: "手机新标题" });
    // 模拟冲突处理后的通用 update 行：没有 base_fields
    const db = getDatabase();
    await requeueCurrentVersion(db, "task", "t-1", 5, Date.now());
    await updateTask("t-1", { title: "手机再改标题" });

    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].op.base_fields).toBeUndefined();
    expect(ops[0].op.patch.title).toBe("手机再改标题");
  });

  it("新建任务的编辑不携带 base_fields（base_rev 0 创建走原路径）", async () => {
    const task = await createTask({ title: "新任务" });
    await updateTask(task.id, { title: "新任务改名" });

    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].op.base_rev).toBe(0);
    expect(ops[0].op.base_fields).toBeUndefined();
  });

  it("改动前基线超大（旧正文很大）时省略基线，仍可正常生成待发送 op", async () => {
    await applyPullChanges([
      noteChange({
        fields: {
          ...noteChange().fields,
          body: "旧".repeat(OUTBOX_BASE_FIELDS_MAX_BYTES),
        },
      }),
    ]);
    await updateNote("n-1", { body: "新正文" });

    const payloads = await readOutboxPayloads();
    expect(payloads[0].base_fields).toBeUndefined();
    const ops = await buildPendingOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].op.base_fields).toBeUndefined();
    expect(ops[0].op.patch.body).toBe("新正文");
  });
});