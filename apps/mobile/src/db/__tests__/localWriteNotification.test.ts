// 统一写入通知：每个业务写事务在「提交成功后」恰好发出一次本地变更信号。
//
// 覆盖任务 A 的验收口径：
// - 创建 / 编辑 / 删除任务、创建笔记、提交购买记录各产生一次事件；
// - 同一事务内的多条写入（收集箱转任务 = 建任务 + 改附件归属 + 删条目）只发一次；
// - 空补丁、幂等命中、事务回滚不产生事件。
//
// 用真实 SQL（node:sqlite harness）跑业务代码，只在信号边界上做计数，不改业务实现。
import { beforeEach, describe, expect, it, vi } from "vitest";

const notify = vi.fn();

vi.mock("../../lib/sync/localChange", () => ({
  notifyLocalChange: () => notify(),
  subscribeLocalChange: () => () => undefined,
}));

import { addCapture, promoteCapture } from "../captures";
import { closeDatabase, openDatabase } from "../database";
import { createDocumentLink, createPurchase, deletePurchase } from "../life";
import { createNote, deleteNote, updateNote } from "../notes";
import { createTask, deleteTask, toggleTask, updateTask } from "../tasks";

async function reset(): Promise<void> {
  await closeDatabase();
  await openDatabase();
  notify.mockClear();
}

beforeEach(async () => {
  await reset();
});

describe("业务写入的本地变更通知", () => {
  it("创建任务后产生一次事件", async () => {
    await createTask({ title: "买牛奶" });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("编辑任务后产生一次事件", async () => {
    const task = await createTask({ title: "买牛奶" });
    notify.mockClear();
    await updateTask(task.id, { title: "买酸奶" });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("空补丁不产生事件", async () => {
    const task = await createTask({ title: "买牛奶" });
    notify.mockClear();
    await updateTask(task.id, {});
    expect(notify).not.toHaveBeenCalled();
  });

  it("完成任务（含重复任务推进期次）产生一次事件", async () => {
    const task = await createTask({ title: "买牛奶" });
    notify.mockClear();
    const outcome = await toggleTask(task.id);
    expect(outcome.task?.status).toBe("completed");
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("删除任务后产生一次事件", async () => {
    const task = await createTask({ title: "买牛奶" });
    notify.mockClear();
    await deleteTask(task.id);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("创建与删除笔记各产生一次事件", async () => {
    const note = await createNote({ title: "周会", body: "记录" });
    expect(notify).toHaveBeenCalledTimes(1);
    notify.mockClear();
    await updateNote(note.id, { title: "周会（改）" });
    expect(notify).toHaveBeenCalledTimes(1);
    notify.mockClear();
    await deleteNote(note.id);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("提交生活购买记录后产生一次事件", async () => {
    await createPurchase({ name: "大米", occurredAt: Date.now(), totalPrice: "48", currency: "CNY" });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("同一事务内的多条写入只产生一次合并通知", async () => {
    const added = await addCapture("整理成任务");
    expect(added.capture).not.toBeNull();
    notify.mockClear();
    // 一次事务内：插入任务 + 迁移附件归属 + 软删收集箱条目 + 两条 outbox
    await promoteCapture(added.capture!.id);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("幂等的收集箱写入不产生事件", async () => {
    const first = await addCapture("同一条内容", "client-fixed");
    expect(first.duplicated).toBe(false);
    notify.mockClear();
    const second = await addCapture("同一条内容", "client-fixed");
    expect(second.duplicated).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it("事务回滚时不产生通知", async () => {
    const task = await createTask({ title: "买牛奶" });
    notify.mockClear();
    // 非法补丁在事务体内抛错：写库与 outbox 都回滚，不能触发自动同步
    await expect(updateTask(task.id, { priority: Number.NaN as never })).rejects.toThrow();
    expect(notify).not.toHaveBeenCalled();
  });

  it("目标已删除时不产生通知", async () => {
    const task = await createTask({ title: "买牛奶" });
    await deleteTask(task.id);
    notify.mockClear();
    await updateTask(task.id, { title: "不再存在" });
    await deleteTask(task.id);
    expect(notify).not.toHaveBeenCalled();
  });

  it("新增与删除票据关联各产生一次事件", async () => {
    const purchase = await createPurchase({
      name: "大米",
      occurredAt: Date.now(),
      totalPrice: "48",
      currency: "CNY",
    });
    notify.mockClear();
    const linkId = await createDocumentLink({
      ownerType: "event",
      ownerId: purchase.eventId,
      documentRef: "asset-1",
      documentSource: "file",
      documentName: "收据.pdf",
    });
    expect(notify).toHaveBeenCalledTimes(1);
    notify.mockClear();
    await deletePurchase(purchase.eventId);
    expect(notify).toHaveBeenCalledTimes(1);
    notify.mockClear();
    // 事件已删除后，票据关联随之不可见；再次删除不应产生新事件
    await deletePurchase(purchase.eventId);
    expect(notify).not.toHaveBeenCalled();
    expect(linkId).toBeTruthy();
  });
});
