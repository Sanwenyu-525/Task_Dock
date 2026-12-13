// @vitest-environment jsdom
//! 工作篮 store：加入报告、重试参数沿用、撤销移除、批次事件同步。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = {
  addItems: vi.fn(),
  removeItems: vi.fn(),
  getItem: vi.fn(),
  listItems: vi.fn(),
  getCounts: vi.fn(),
  executeTransfer: vi.fn(),
  getBatch: vi.fn(),
  retryBatch: vi.fn(),
  undoBatch: vi.fn(),
  reorderItems: vi.fn(),
  pinItem: vi.fn(),
  clearTemporary: vi.fn(),
};

vi.mock("../lib/crossTab/transferClient", () => ({
  DEFAULT_OPTIONS: {
    conflict: "rename",
    textFormat: "txt",
    textMode: "separate",
    fileOperation: "copy",
    urlMode: "url",
  },
  addItems: (...args: unknown[]) => api.addItems(...args),
  removeItems: (...args: unknown[]) => api.removeItems(...args),
  getItem: (...args: unknown[]) => api.getItem(...args),
  listItems: (...args: unknown[]) => api.listItems(...args),
  getCounts: (...args: unknown[]) => api.getCounts(...args),
  executeTransfer: (...args: unknown[]) => api.executeTransfer(...args),
  getBatch: (...args: unknown[]) => api.getBatch(...args),
  retryBatch: (...args: unknown[]) => api.retryBatch(...args),
  undoBatch: (...args: unknown[]) => api.undoBatch(...args),
  reorderItems: (...args: unknown[]) => api.reorderItems(...args),
  pinItem: (...args: unknown[]) => api.pinItem(...args),
  clearTemporary: (...args: unknown[]) => api.clearTemporary(...args),
}));

import { resetTransferPanelForTests, useTransferStore } from "./useTransferStore";
import type { TransferBatch, TransferItem, TransferPage } from "../lib/crossTab/types";

function item(overrides: Partial<TransferItem> = {}): TransferItem {
  return {
    id: "a",
    itemType: "text",
    sourceModule: "clipboard",
    sourceId: "s",
    title: "标题",
    description: "",
    content: "正文",
    payload: {},
    sortOrder: 0,
    pinned: false,
    status: "ready",
    errorCode: "",
    errorMessage: "",
    lastTarget: "",
    createdAt: "",
    updatedAt: "",
    sentAt: null,
    expiresAt: null,
    available: true,
    unavailableReason: "",
    ...overrides,
  };
}

function batch(overrides: Partial<TransferBatch> = {}): TransferBatch {
  return {
    id: "b1",
    targetModule: "files",
    targetRef: "D:\\out",
    operation: "copy",
    status: "running",
    total: 1,
    ok: 0,
    failed: 0,
    skipped: 0,
    jobIds: [],
    entries: [],
    undoState: "available",
    undoReason: "",
    message: "",
    createdAt: "",
    updatedAt: "",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  resetTransferPanelForTests();
  for (const fn of Object.values(api)) fn.mockReset();
  api.listItems.mockResolvedValue({ items: [], total: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useTransferStore", () => {
  it("按工作篮口径每次读取 80 条，超过 200 条仍能加载，全选只覆盖已加载的可发送条目", async () => {
    const rows = Array.from({ length: 213 }, (_, index) => item({ id: String(index), sortOrder: index }));
    rows[0] = item({ id: "sent", status: "sent", pinned: true });
    api.listItems.mockImplementation(async ({ offset, limit }) => ({
      items: rows.slice(offset, offset + limit), total: rows.length,
    }));
    const store = useTransferStore.getState();
    await store.refresh();
    expect(api.listItems).toHaveBeenCalledWith(expect.objectContaining({ trayOnly: true, offset: 0, limit: 80 }));
    expect(api.getCounts).not.toHaveBeenCalled();
    expect(useTransferStore.getState().items).toEqual(rows.slice(0, 80));
    store.selectAllVisible();
    expect(useTransferStore.getState().selection).toEqual(rows.slice(1, 80).map((row) => row.id));
    await store.loadMore();
    store.invertSelection();
    expect(useTransferStore.getState().selection).toEqual(rows.slice(80, 160).map((row) => row.id));
    await store.loadMore();
    await store.loadMore();
    expect(api.listItems.mock.calls.map(([filter]) => filter.offset)).toEqual([0, 80, 160]);
    expect(useTransferStore.getState().items).toEqual(rows);
    store.selectItem("212", true);
    await store.refresh();
    expect(api.listItems).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0, limit: 200 }));
    expect(useTransferStore.getState().selection).toEqual(rows.slice(80, 160).map((row) => row.id));
    expect(useTransferStore.getState().items).toEqual(rows.slice(0, 200));
    await store.loadMore();
    expect(useTransferStore.getState().items).toEqual(rows);
  });

  it("加载更多不并发，旧分页返回不能污染新筛选，筛选期间不能操作旧行", async () => {
    const first = deferred<TransferPage>();
    const more = deferred<TransferPage>();
    const filtered = deferred<TransferPage>();
    api.listItems.mockReturnValueOnce(first.promise).mockReturnValueOnce(more.promise).mockReturnValueOnce(filtered.promise);
    const store = useTransferStore.getState();
    store.setSearch("  主题  ");
    first.resolve({ items: [item()], total: 2 });
    await first.promise;
    store.selectAllVisible();
    const pending = store.loadMore();
    await store.loadMore();
    expect(api.listItems).toHaveBeenCalledTimes(2);
    expect(api.listItems).toHaveBeenLastCalledWith(expect.objectContaining({ search: "主题", offset: 1, trayOnly: true }));
    store.setItemTypes(["url"]);
    store.toggleSelection("a");
    expect(useTransferStore.getState()).toMatchObject({ items: [], selection: [], total: 0, loading: true });
    expect(api.listItems).toHaveBeenLastCalledWith(expect.objectContaining({
      search: "主题", itemTypes: ["url"], offset: 0, trayOnly: true,
    }));
    more.resolve({ items: [item({ id: "旧结果" })], total: 2 });
    await pending;
    expect(useTransferStore.getState()).toMatchObject({ items: [], loading: true });
    filtered.resolve({ items: [item({ id: "新结果", itemType: "url" })], total: 1 });
    await filtered.promise;
    expect(useTransferStore.getState().items.map((row) => row.id)).toEqual(["新结果"]);
  });

  it("追加失败保留已有行和选择，重试同一偏移后按 ID 合并重叠条目", async () => {
    api.listItems.mockResolvedValueOnce({ items: [item()], total: 2 })
      .mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValueOnce({ items: [item({ title: "新版" }), item({ id: "b" })], total: 2 });
    const store = useTransferStore.getState();
    await store.refresh();
    store.selectAllVisible();
    await store.loadMore();
    expect(useTransferStore.getState()).toMatchObject({ error: "读取失败", loading: false, selection: ["a"], items: [item()] });
    await store.loadMore();
    expect(api.listItems.mock.calls.map(([filter]) => filter.offset)).toEqual([0, 1, 1]);
    expect(useTransferStore.getState()).toMatchObject({ error: null, selection: ["a"], items: [item({ title: "新版" }), item({ id: "b" })] });
  });

  it("add() 保留后端 rejected，不丢弃失败原因", async () => {
    api.addItems.mockResolvedValue({
      items: [item()],
      duplicates: 1,
      rejected: [{ title: "x.txt", code: "TRANSFER_SOURCE_MISSING", message: "文件不存在" }],
    });
    const result = await useTransferStore.getState().add([
      { itemType: "text", sourceModule: "clipboard", content: "x" },
    ]);
    expect(result.added).toBe(1);
    expect(result.duplicates).toBe(1);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].code).toBe("TRANSFER_SOURCE_MISSING");
  });

  it("重试沿用原始目标与冲突策略（不使用默认值）", async () => {
    vi.useFakeTimers();
    const original = {
      conflict: "skip" as const,
      textFormat: "md" as const,
      textMode: "merge" as const,
      fileOperation: "move" as const,
      urlMode: "markdown" as const,
    };
    useTransferStore.setState({
      activeBatch: batch(),
      pending: { ids: ["a"], target: { module: "files", ref: "D:\\out" }, options: original },
    });
    api.retryBatch.mockResolvedValue(batch({ id: "b2", status: "running" }));
    api.getBatch.mockResolvedValue(batch({ id: "b2", status: "running" }));

    await useTransferStore.getState().retry();
    expect(api.retryBatch).toHaveBeenCalledWith("b1", original);
    // 新批次进入监控（send 与 retry 共用同一套监控方法）。
    await vi.advanceTimersByTimeAsync(0);
    expect(api.getBatch).toHaveBeenCalledWith("b2");
  });

  it("撤销移除按原 id 与正文恢复条目", async () => {
    useTransferStore.setState({
      lastRemoved: { items: [item({ id: "keep-me", content: "完整正文" })], at: Date.now() },
    });
    api.addItems.mockResolvedValue({ items: [item({ id: "keep-me" })], duplicates: 0, rejected: [] });
    const restored = await useTransferStore.getState().undoRemove();
    expect(restored).toBe(1);
    const input = api.addItems.mock.calls[0][0][0] as { id: string; content: string };
    expect(input.id).toBe("keep-me");
    expect(input.content).toBe("完整正文");
    expect(useTransferStore.getState().lastRemoved).toBeNull();
  });

  it("remove() 在删除前抓取完整快照（含正文）", async () => {
    api.getItem.mockResolvedValue(item({ id: "a", content: "原始正文" }));
    api.removeItems.mockResolvedValue({ removed: 1 });
    await useTransferStore.getState().remove(["a"]);
    const snapshot = useTransferStore.getState().lastRemoved;
    expect(snapshot?.items[0].content).toBe("原始正文");
  });

  it("完整快照读取失败时不得用列表摘要替代后删除", async () => {
    useTransferStore.setState({ items: [item({ content: "只有摘要" })] });
    api.getItem.mockRejectedValue(new Error("读取完整正文失败"));
    api.removeItems.mockResolvedValue({ removed: 1 });
    await expect(useTransferStore.getState().remove(["a"])).rejects.toThrow("读取完整正文失败");
    expect(api.removeItems).not.toHaveBeenCalled();
  });

  it("撤销部分失败时保留未恢复的正文快照", async () => {
    useTransferStore.setState({ lastRemoved: {
      items: [item({ id: "a" }), item({ id: "b", content: "尚未恢复的全文" })], at: 1,
    } });
    api.addItems.mockResolvedValue({ items: [item({ id: "a" })], duplicates: 0,
      rejected: [{ title: "标题", code: "unavailable", message: "暂不可用" }],
    });
    expect(await useTransferStore.getState().undoRemove()).toBe(1);
    expect(useTransferStore.getState().lastRemoved?.items).toEqual([item({ id: "b", content: "尚未恢复的全文" })]);
  });

  it("旧撤销响应不能清掉后来删除产生的新快照", async () => {
    useTransferStore.setState({ lastRemoved: { items: [item({ id: "a" })], at: 1 } });
    const pending = deferred<{ items: TransferItem[]; duplicates: number; rejected: [] }>();
    api.addItems.mockReturnValue(pending.promise);
    const undo = useTransferStore.getState().undoRemove();
    const newer = { items: [item({ id: "b" })], at: 2 };
    useTransferStore.setState({ lastRemoved: newer });
    pending.resolve({ items: [item({ id: "a" })], duplicates: 0, rejected: [] });
    await undo;
    expect(useTransferStore.getState().lastRemoved).toBe(newer);
  });

  it("没有实际删除条目时保留上一次撤销快照", async () => {
    const previous = { items: [item({ id: "old" })], at: 1 };
    useTransferStore.setState({ lastRemoved: previous });
    api.getItem.mockResolvedValue(item());
    api.removeItems.mockResolvedValue({ removed: 0 });
    await useTransferStore.getState().remove(["a"]);
    expect(useTransferStore.getState().lastRemoved).toBe(previous);
  });

  it("终态事件先于同批次的旧轮询返回时，不会从发送完成退回发送中", async () => {
    const poll = deferred<TransferBatch>();
    const refresh = deferred<TransferBatch>();
    const done = batch({ status: "completed", ok: 1 });
    api.executeTransfer.mockResolvedValue(batch());
    api.getBatch.mockReturnValueOnce(poll.promise).mockReturnValueOnce(refresh.promise);
    await useTransferStore.getState().send(["a"], { module: "files", ref: "D:/out" });
    useTransferStore.getState().handleBatchEvent(done);
    poll.resolve(batch({ status: "running", ok: 0 }));
    await poll.promise;
    expect(useTransferStore.getState().activeBatch).toEqual(done);
    refresh.resolve(done);
    await refresh.promise;
    expect(useTransferStore.getState().monitorState).toBe("idle");
  });

  it("跨窗口插入使下一页完全重叠时，重新对齐首屏，避免同一偏移无限加载", async () => {
    api.listItems.mockResolvedValueOnce({ items: [item()], total: 2 })
      .mockResolvedValueOnce({ items: [item()], total: 3 })
      .mockResolvedValueOnce({ items: [item({ id: "new" }), item(), item({ id: "b" })], total: 3 });
    await useTransferStore.getState().refresh();
    await useTransferStore.getState().loadMore();
    expect(api.listItems.mock.calls.map(([filter]) => filter.offset)).toEqual([0, 1, 0]);
    expect(useTransferStore.getState().items.map((row) => row.id)).toEqual(["new", "a", "b"]);
  });

  it("已关闭批次的迟到终态查询不能重新显示该批次", async () => {
    useTransferStore.setState({ activeBatch: batch() });
    const pending = deferred<TransferBatch>();
    api.getBatch.mockReturnValue(pending.promise);
    useTransferStore.getState().handleBatchEvent(batch({ status: "completed" }));
    useTransferStore.getState().dismissBatch();
    pending.resolve(batch({ status: "completed" }));
    await pending.promise;
    await Promise.resolve();
    expect(useTransferStore.getState().activeBatch).toBeNull();
  });

  it("旧批次查询晚到不能覆盖或停止新批次监控", async () => {
    vi.useFakeTimers();
    useTransferStore.setState({ activeBatch: batch() });
    const old = deferred<TransferBatch>();
    api.getBatch.mockReturnValueOnce(old.promise);
    useTransferStore.getState().handleBatchEvent(batch({ status: "completed" }));
    api.executeTransfer.mockResolvedValue(batch({ id: "new" }));
    api.getBatch.mockResolvedValue(batch({ id: "new" }));
    await useTransferStore.getState().send(["a"], { module: "files", ref: "D:\\out" });
    old.resolve(batch({ status: "completed" }));
    await old.promise;
    await vi.advanceTimersByTimeAsync(700);
    expect(useTransferStore.getState().activeBatch?.id).toBe("new");
    expect(useTransferStore.getState().monitorState).toBe("polling");
    expect(api.getBatch.mock.calls.filter(([id]) => id === "new").length).toBeGreaterThan(1);
    useTransferStore.getState().dismissBatch();
  });

  it("撤销全部被拒绝时仍能再次尝试恢复原正文", async () => {
    const original = { items: [item({ id: "a", content: "完整正文" })], at: 1 };
    useTransferStore.setState({ lastRemoved: original });
    api.addItems.mockResolvedValue({ items: [], duplicates: 0,
      rejected: [{ title: "标题", code: "unavailable", message: "暂不可用" }],
    });
    expect(await useTransferStore.getState().undoRemove()).toBe(0);
    expect(useTransferStore.getState().lastRemoved?.items).toEqual(original.items);
    api.addItems.mockResolvedValue({ items: original.items, duplicates: 0, rejected: [] });
    expect(await useTransferStore.getState().undoRemove()).toBe(1);
    expect(useTransferStore.getState().lastRemoved).toBeNull();
  });

  it("部分拒绝且去重返回其他 ID 时保守保留无法对应的快照", async () => {
    const originals = [item({ id: "a" }), item({ id: "b" })];
    useTransferStore.setState({ lastRemoved: { items: originals, at: 1 } });
    api.addItems.mockResolvedValue({ items: [item({ id: "already-exists" })], duplicates: 1,
      rejected: [{ title: "标题", code: "unavailable", message: "暂不可用" }],
    });
    await useTransferStore.getState().undoRemove();
    expect(useTransferStore.getState().lastRemoved?.items).toEqual(originals);
  });

  it("批次事件更新 activeBatch，而不是只刷新列表", () => {
    useTransferStore.setState({ activeBatch: batch({ ok: 0 }) });
    useTransferStore.getState().handleBatchEvent({ ...batch(), ok: 1, total: 1 });
    expect(useTransferStore.getState().activeBatch?.ok).toBe(1);
  });

  it("ensureLoaded 只请求一次（切换面板形态不重复请求）", async () => {
    await useTransferStore.getState().ensureLoaded();
    await useTransferStore.getState().ensureLoaded();
    expect(api.listItems).toHaveBeenCalledTimes(1);
  });

  it("invertSelection 只反转可发送条目", () => {
    useTransferStore.setState({
      items: [item({ id: "a" }), item({ id: "b", status: "sent" })],
      selection: [],
    });
    useTransferStore.getState().invertSelection();
    expect(useTransferStore.getState().selection).toEqual(["a"]);
    useTransferStore.getState().invertSelection();
    expect(useTransferStore.getState().selection).toEqual([]);
  });

  it("在途和待核对条目不随全选或反选发送，单项核对仍可选择", () => {
    const store = useTransferStore.getState();
    const review = ["FS_OP_UNKNOWN", "FS_OP_UNVERIFIED", "FS_OP_PARTIAL"].map((errorCode) =>
      item({ id: errorCode, errorCode }));
    useTransferStore.setState({
      items: [item(), item({ id: "busy", status: "sending" }), ...review, item({ id: "skip", errorCode: "FS_OP_CONFLICT" })],
    });
    store.selectAllVisible();
    expect(useTransferStore.getState().selection).toEqual(["a", "skip"]);
    store.invertSelection();
    expect(useTransferStore.getState().selection).toEqual([]);
    store.selectItem("FS_OP_UNKNOWN", true);
    expect(useTransferStore.getState().selection).toEqual(["FS_OP_UNKNOWN"]);
  });

  it("跨页撤销移除按命令上限分批，第二批失败后只保留尚未恢复的条目", async () => {
    const items = Array.from({ length: 213 }, (_, i) => item({ id: String(i) }));
    useTransferStore.setState({ lastRemoved: { items, at: 1 } });
    api.addItems.mockResolvedValueOnce({ items: items.slice(0, 200), rejected: [] })
      .mockRejectedValueOnce(new Error("恢复中断"));
    await expect(useTransferStore.getState().undoRemove()).rejects.toThrow("恢复中断");
    expect(api.addItems.mock.calls.map(([rows]) => rows.length)).toEqual([200, 13]);
    expect(useTransferStore.getState().lastRemoved?.items).toEqual(items.slice(200));
    api.addItems.mockResolvedValueOnce({ items: items.slice(200), rejected: [] });
    expect(await useTransferStore.getState().undoRemove()).toBe(13);
    expect(useTransferStore.getState().lastRemoved).toBeNull();
  });
});

describe("useTransferStore 批次监控退避", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    api.listItems.mockResolvedValue({ items: [], total: 0 });
  });

  async function startRunningBatch() {
    api.executeTransfer.mockResolvedValue(batch({ id: "b9", status: "running" }));
    await useTransferStore.getState().send(["a"], { module: "files", ref: "D://out" });
    await vi.advanceTimersByTimeAsync(0);
  }

  it("单次查询失败后按退避继续轮询，而不是永久停止", async () => {
    api.getBatch.mockRejectedValueOnce(new Error("backend busy"));
    await startRunningBatch();

    let state = useTransferStore.getState();
    expect(state.monitorState).toBe("retrying");
    expect(state.monitorAttempts).toBe(1);
    // 失败不得清空批次或把它当成完成。
    expect(state.activeBatch?.id).toBe("b9");

    api.getBatch.mockResolvedValue(batch({ id: "b9", status: "running" }));
    await vi.advanceTimersByTimeAsync(1300);
    state = useTransferStore.getState();
    expect(state.monitorState).toBe("polling");
    expect(state.monitorError).toBeNull();
    expect(state.monitorAttempts).toBe(0);
    expect(api.getBatch).toHaveBeenCalledTimes(2);
  });

  it("连续失败到上限后停在 failed，并由手动重试恢复", async () => {
    api.getBatch.mockRejectedValue(new Error("offline"));
    await startRunningBatch();

    // 6 次失败：600 + 1200 + 2400 + 4800 + 5000 + 5000 的退避窗口。
    await vi.advanceTimersByTimeAsync(20_000);
    let state = useTransferStore.getState();
    expect(state.monitorState).toBe("failed");
    expect(state.monitorAttempts).toBe(6);
    expect(state.monitorError).toContain("offline");
    expect(state.activeBatch?.id).toBe("b9");
    const callsAfterGiveUp = api.getBatch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api.getBatch).toHaveBeenCalledTimes(callsAfterGiveUp);

    api.getBatch.mockResolvedValue(batch({ id: "b9", status: "running" }));
    useTransferStore.getState().retryBatchMonitor();
    await vi.advanceTimersByTimeAsync(0);
    state = useTransferStore.getState();
    expect(state.monitorState).toBe("polling");
    expect(state.monitorError).toBeNull();
  });

  it("终态到达即停止，不会继续查询", async () => {
    api.getBatch.mockResolvedValue(batch({ id: "b9", status: "completed", ok: 1 }));
    await startRunningBatch();
    await vi.advanceTimersByTimeAsync(2000);
    expect(useTransferStore.getState().monitorState).toBe("idle");
    const calls = api.getBatch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.getBatch).toHaveBeenCalledTimes(calls);
  });
});
