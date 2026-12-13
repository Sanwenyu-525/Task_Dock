// @vitest-environment jsdom
//! 目录监听事件 → 目录缓存重载：`ReadDirectoryChangesW` 的接线。
//!
//! 关键行为：外部程序**原地改写文件内容**不改变父目录 mtime，轮询看不出来；
//! 事件必须让**仍在订阅**的同一目录立即重载，未订阅的目录不产生 IPC。

import { beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
}));

const eventMocks = vi.hoisted(() => ({
  listen: vi.fn(),
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    eventMocks.handlers.set(name, handler);
    return eventMocks.listen(name, handler);
  },
}));

import {
  DIR_CHANGED_EVENT,
  DIR_WATCH_PAGING_OVERLAP,
  DirLoadAbortedError,
  PAGING_STALLED,
  getDirState,
  loadAllDir,
  loadDir,
  loadMore,
  refreshDir,
  resetDirEventBridgeForTests,
  subscribeDir,
} from "./dirCache";

function listing(entries: Array<{ name: string }> = [{ name: "a.txt" }]) {
  return {
    entries: entries.map((entry) => ({
      name: entry.name,
      path: `D:\\Work\\${entry.name}`,
      isDir: false,
      size: 1,
      modifiedMs: 1,
      hidden: false,
    })),
    hasMore: false,
    nextOffset: entries.length,
    scanned: entries.length,
  };
}

/** 让 `loadDir` 的 then/finally 链跑完。 */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

beforeEach(() => {
  resetDirEventBridgeForTests();
  eventMocks.listen.mockReset();
  eventMocks.listen.mockImplementation(async () => () => {});
  eventMocks.handlers.clear();
  bridgeMocks.fsListDir.mockReset();
  bridgeMocks.fsListDir.mockResolvedValue(listing());
  bridgeMocks.fsDirSignature.mockReset();
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
});

describe("dirCache 目录变化事件", () => {
  it("订阅后事件到达即强制重载（签名不变也要重载）", async () => {
    const off = subscribeDir("D:\\Work", false, () => {});
    loadDir("D:\\Work", false);
    await flush();
    expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(1);

    const handler = eventMocks.handlers.get(DIR_CHANGED_EVENT);
    expect(handler).toBeTypeOf("function");
    // 大小写不同也必须匹配（Windows 路径大小写不敏感）。
    handler?.({ payload: { path: "d:\\work" } });
    await flush();

    expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);
    // 第二次必须是强制刷新（不因「正在加载」被去重掉）。
    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith("D:\\Work", false, 0);
    off();
  });

  it("监听事件刷新后，迟到的旧目录读取不能覆盖新列表", async () => {
    const path = "D:\\WatchInFlightCase";
    let release!: (result: ReturnType<typeof listing>) => void;
    const first = new Promise<ReturnType<typeof listing>>((resolve) => { release = resolve; });
    bridgeMocks.fsListDir.mockReturnValueOnce(first).mockResolvedValueOnce(listing([{ name: "new.txt" }]));
    const off = subscribeDir(path, false, () => {});
    try {
      loadDir(path, false);
      expect(getDirState(path, false).loading).toBe(true);
      eventMocks.handlers.get(DIR_CHANGED_EVENT)?.({ payload: { path } });
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);
      await flush();
      expect(getDirState(path, false).listing?.map((item) => item.name)).toEqual(["new.txt"]);
      release(listing([{ name: "old.txt" }]));
      await flush();
      expect(getDirState(path, false).listing?.map((item) => item.name)).toEqual(["new.txt"]);
      expect(getDirState(path, false).loading).toBe(false);
    } finally {
      off();
    }
  });
  it("目录通知重读已加载的两页，直到完整更新前不缩回首屏", async () => {
    const path = "D:\\WatchRetainsLoadedPages";
    const oldFirst = { ...listing([{ name: "old-first.txt" }]), hasMore: true, nextOffset: 10 };
    const oldSecond = { ...listing([{ name: "old-second.txt" }]), nextOffset: 20 };
    const newFirst = { ...listing([{ name: "new-first.txt" }]), hasMore: true, nextOffset: 10 };
    const newSecond = { ...listing([{ name: "new-second.txt" }]), nextOffset: 20 };
    let releaseSecond!: (result: typeof newSecond) => void;
    const pendingSecond = new Promise<typeof newSecond>((resolve) => { releaseSecond = resolve; });
    bridgeMocks.fsListDir.mockResolvedValueOnce(oldFirst).mockResolvedValueOnce(oldSecond)
      .mockResolvedValueOnce(newFirst).mockReturnValueOnce(pendingSecond);
    const names = () => getDirState(path, false).listing?.map((item) => item.name);
    const off = subscribeDir(path, false, () => {});
    try {
      loadDir(path, false);
      await flush();
      loadMore(path, false);
      await flush();
      expect(names()).toEqual(["old-first.txt", "old-second.txt"]);
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([[path, false, 0], [path, false, 10]]);

      eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
      await flush();
      expect(names()).toEqual(["old-first.txt", "old-second.txt"]);
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([
        [path, false, 0], [path, false, 10], [path, false, 0], [path, false, 10],
      ]);

      releaseSecond(newSecond);
      await flush();
      expect(names()).toEqual(["new-first.txt", "new-second.txt"]);
      expect(getDirState(path, false)).toMatchObject({ loading: false, hasMore: false, diskScanned: 20 });
    } finally {
      releaseSecond(newSecond);
      off();
    }
  });

  it.each(["read-error", "stalled", "terminal-equal", "terminal-backward", "terminal-advanced"] as const)("监听续页区分读取异常与合法空末页（%s）", async (failure) => {
    const path = "D:\\WatchRetainsPagesOnFailure-" + failure;
    const oldFirst = { ...listing([{ name: "old-first.txt" }]), hasMore: true, nextOffset: 10 };
    const oldSecond = { ...listing([{ name: "old-second.txt" }]), hasMore: true, nextOffset: 20 };
    const newFirst = { ...listing([{ name: "new-first.txt" }]), hasMore: true, nextOffset: 10 };
    bridgeMocks.fsListDir.mockResolvedValueOnce(oldFirst).mockResolvedValueOnce(oldSecond).mockResolvedValueOnce(newFirst);
    if (failure === "read-error") {
      bridgeMocks.fsListDir.mockRejectedValueOnce(new Error("refresh page failed"));
    } else {
      const nextOffset = failure === "terminal-backward" ? 9 : failure === "terminal-advanced" ? 11 : 10;
      // Hidden entries can consume the offset even when the terminal page is empty.
      bridgeMocks.fsListDir.mockResolvedValueOnce({
        ...listing([]), hasMore: failure === "stalled", nextOffset, scanned: nextOffset,
      });
    }

    const off = subscribeDir(path, false, () => {});
    try {
      loadDir(path, false);
      await flush();
      loadMore(path, false);
      await flush();
      const oldState = getDirState(path, false);
      const oldListing = oldState.listing;
      expect(oldListing?.map((item) => item.name)).toEqual(["old-first.txt", "old-second.txt"]);
      expect(oldState).toMatchObject({ hasMore: true, truncated: true, diskScanned: 20, loading: false });
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([[path, false, 0], [path, false, 10]]);

      eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
      expect(getDirState(path, false).loading).toBe(true);
      await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));

      const refreshed = getDirState(path, false);
      if (failure === "terminal-advanced") {
        expect(refreshed.listing?.map((entry) => entry.name)).toEqual(["new-first.txt"]);
        expect(refreshed).toMatchObject({
          hasMore: false, truncated: false, diskScanned: 11, loading: false,
          watchPagingInvalidated: false, error: null,
        });
      } else {
        const invalidated = failure === "terminal-equal" || failure === "terminal-backward";
        expect(refreshed.listing).toBe(oldListing);
        expect(refreshed).toMatchObject({
          hasMore: true, truncated: true, diskScanned: 20, loading: false,
          error: invalidated ? DIR_WATCH_PAGING_OVERLAP
            : failure === "read-error" ? "refresh page failed" : PAGING_STALLED,
          watchPagingInvalidated: invalidated,
        });
        if (invalidated) loadMore(path, false);
      }
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([
        [path, false, 0], [path, false, 10], [path, false, 0], [path, false, 10],
      ]);
    } finally {
      off();
    }
  });

  it.each([true, false])("监听重读识别精确同名重叠，并在成功刷新前封住旧游标（%s）", async (overlap) => {
    const path = "D:\\WatchPageOverlap-" + overlap;
    const oldFirst = { ...listing([{ name: "a.txt" }, { name: "B.txt" }]), hasMore: true, nextOffset: 2 };
    const oldSecond = { ...listing([{ name: "c.txt" }, { name: "d.txt" }]), hasMore: true, nextOffset: 4 };
    const newFirst = { ...listing([{ name: "a.txt" }, { name: "B.txt" }]), hasMore: true, nextOffset: 2 };
    // Inserting a file before the offset between reads can make the previous boundary reappear.
    const newSecond = { ...listing([{ name: overlap ? "B.txt" : "b.txt" }, { name: "c.txt" }]), hasMore: true, nextOffset: 4 };
    bridgeMocks.fsListDir.mockResolvedValueOnce(oldFirst).mockResolvedValueOnce(oldSecond)
      .mockResolvedValueOnce(newFirst).mockResolvedValueOnce(newSecond);

    const off = subscribeDir(path, false, () => {});
    try {
      loadDir(path, false);
      await flush();
      loadMore(path, false);
      await flush();
      const oldListing = getDirState(path, false).listing;
      expect(oldListing?.map((item) => item.name)).toEqual(["a.txt", "B.txt", "c.txt", "d.txt"]);

      eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
      await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));

      const state = getDirState(path, false);
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([
        [path, false, 0], [path, false, 2], [path, false, 0], [path, false, 2],
      ]);
      if (overlap) {
        expect(state.listing).toBe(oldListing);
        expect(state).toMatchObject({
          error: DIR_WATCH_PAGING_OVERLAP, watchPagingInvalidated: true, diskScanned: 4, hasMore: true,
        });
        loadMore(path, false);
        expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(4);

        bridgeMocks.fsListDir.mockRejectedValueOnce(new Error("refresh denied"));
        expect(await refreshDir(path, false)).toBe(false);
        expect(getDirState(path, false)).toMatchObject({
          error: "refresh denied", watchPagingInvalidated: true, diskScanned: 4, hasMore: true, loading: false,
        });
        expect(getDirState(path, false).listing).toBe(oldListing);
        loadMore(path, false);
        expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(5);
        expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(path, false, 0);

        bridgeMocks.fsListDir
          .mockResolvedValueOnce({ ...listing([{ name: "fresh-first.txt" }]), hasMore: true, nextOffset: 1 })
          .mockResolvedValueOnce({ ...listing([{ name: "fresh-second.txt" }]), nextOffset: 2 });
        expect(await refreshDir(path, false)).toBe(true);
        expect(getDirState(path, false)).toMatchObject({
          error: null, watchPagingInvalidated: false, diskScanned: 1, hasMore: true, loading: false,
        });
        loadMore(path, false);
        await flush();
        expect(bridgeMocks.fsListDir.mock.calls.slice(4)).toEqual([
          [path, false, 0], [path, false, 0], [path, false, 1],
        ]);
        expect(getDirState(path, false).listing?.map((item) => item.name)).toEqual([
          "fresh-first.txt", "fresh-second.txt",
        ]);
      } else {
        expect(state.listing?.map((item) => item.name)).toEqual(["a.txt", "B.txt", "b.txt", "c.txt"]);
        expect(state).toMatchObject({ error: null, diskScanned: 4, hasMore: true });
      }
    } finally {
      off();
    }
  });

  it.each(["overlap", "unreadable", "abort", "clean"] as const)(
    "旧游标失效后全选扫描只发布完整干净的快照（%s）",
    async (mode) => {
      const path = "D:\\RecoverWatchOverlap-" + mode;
      const oldListing = listing([{ name: "old.txt" }]).entries;
      const state = getDirState(path, false);
      Object.assign(state, {
        listing: oldListing, hasMore: true, truncated: true, diskScanned: 4,
        watchPagingInvalidated: true, error: DIR_WATCH_PAGING_OVERLAP,
      });
      const first = { ...listing([{ name: "A.txt" }]), hasMore: true, nextOffset: 3 };
      const last = {
        ...listing([{ name: mode === "overlap" ? "A.txt" : "a.txt" }]),
        nextOffset: 5,
        skippedUnreadable: mode === "unreadable" ? 1 : 0,
      };
      let finishLast!: (page: typeof last) => void;
      const controller = new AbortController();
      bridgeMocks.fsListDir.mockResolvedValueOnce(first)
        .mockImplementationOnce(() => new Promise<typeof last>((resolve) => { finishLast = resolve; }));

      const result = loadAllDir(path, false, { signal: controller.signal });
      const expected = mode === "clean"
        ? expect(result).resolves.toMatchObject({ loaded: 2, pages: 2 })
        : expect(result).rejects.toThrow(mode === "overlap"
          ? DIR_WATCH_PAGING_OVERLAP
          : mode === "unreadable" ? "无法读取的条目" : DirLoadAbortedError);
      await flush();
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([[path, false, 0], [path, false, 3]]);
      expect(state.listing).toBe(oldListing);
      expect(state).toMatchObject({ hasMore: true, truncated: true, diskScanned: 4, watchPagingInvalidated: true });
      if (mode === "abort") controller.abort();
      finishLast(last);
      await expected;

      if (mode === "clean") {
        expect(state.listing?.map((item) => item.name)).toEqual(["A.txt", "a.txt"]);
        expect(state).toMatchObject({
          hasMore: false, truncated: false, diskScanned: 5, watchPagingInvalidated: false, loading: false,
        });
      } else {
        expect(state.listing).toBe(oldListing);
        expect(state).toMatchObject({
          hasMore: true, truncated: true, diskScanned: 4, watchPagingInvalidated: true, loading: false,
        });
        loadMore(path, false);
        expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);
      }
    },
  );

  it.each([
    { mode: "equal", nextOffset: 3, firstPage: false, accepted: false },
    { mode: "backward", nextOffset: 2, firstPage: false, accepted: false },
    { mode: "empty", nextOffset: 0, firstPage: true, accepted: true },
    { mode: "hidden", nextOffset: 5, firstPage: false, accepted: true },
  ])("失效目录全选按游标区分空末页（$mode）", async ({ mode, nextOffset, firstPage, accepted }) => {
    const path = "D:\\RecoverTerminalCursor-" + mode;
    const oldListing = listing([{ name: "old.txt" }]).entries;
    const state = getDirState(path, false);
    Object.assign(state, {
      listing: oldListing, hasMore: true, truncated: true, diskScanned: 4,
      watchPagingInvalidated: true, error: DIR_WATCH_PAGING_OVERLAP,
    });
    if (!firstPage) {
      bridgeMocks.fsListDir.mockResolvedValueOnce({
        ...listing([{ name: "fresh.txt" }]), hasMore: true, nextOffset: 3,
      });
    }
    bridgeMocks.fsListDir.mockResolvedValueOnce({
      ...listing([]), nextOffset, scanned: mode === "hidden" ? 2 : 0,
    });

    const result = loadAllDir(path, false);
    if (accepted) {
      const loaded = firstPage ? 0 : 1;
      await expect(result).resolves.toMatchObject({ loaded, pages: firstPage ? 1 : 2 });
      expect(state.listing?.map((entry) => entry.name)).toEqual(firstPage ? [] : ["fresh.txt"]);
      expect(state).toMatchObject({
        hasMore: false, truncated: false, diskScanned: nextOffset, watchPagingInvalidated: false,
        loading: false, error: null,
      });
    } else {
      await expect(result).rejects.toThrow(PAGING_STALLED);
      expect(state.listing).toBe(oldListing);
      expect(state).toMatchObject({
        hasMore: true, truncated: true, diskScanned: 4, watchPagingInvalidated: true,
        loading: false, error: PAGING_STALLED,
      });
      loadMore(path, false);
    }
    expect(bridgeMocks.fsListDir.mock.calls).toEqual(firstPage
      ? [[path, false, 0]]
      : [[path, false, 0], [path, false, 3]]);
  });

  it.each(["finish", "manual-refresh", "unsubscribe"] as const)(
    "多页监听重读合并后续通知，不抢占同一目录（%s）",
    async (mode) => {
      vi.useFakeTimers();
      const path = "D:\\WatchSingleFlight-" + mode;
      const page = (name: string, nextOffset: number, hasMore = false) =>
        ({ ...listing([{ name }]), nextOffset, hasMore });
      let release!: (value: ReturnType<typeof page>) => void;
      const pending = new Promise<ReturnType<typeof page>>((resolve) => { release = resolve; });
      const readNames = () => getDirState(path, false).listing?.map((entry) => entry.name);
      const published: (string[] | undefined)[] = [];
      const off = subscribeDir(path, false, (state) => {
        if (!state.loading) published.push(readNames());
      });
      let detached = false;
      bridgeMocks.fsListDir
        .mockResolvedValueOnce(page("old-first.txt", 10, true))
        .mockResolvedValueOnce(page("old-tail.txt", 20))
        .mockResolvedValueOnce(page("first-refresh.txt", 10, true))
        .mockReturnValueOnce(pending)
        .mockResolvedValueOnce(page("latest.txt", 1));
      try {
        loadDir(path, false);
        await flush();
        loadMore(path, false);
        await flush();
        expect(readNames()).toEqual(["old-first.txt", "old-tail.txt"]);
        const emit = () => eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
        emit();
        await flush();
        expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual([0, 10, 0, 10]);

        for (let i = 0; i < 3; i += 1) {
          emit();
          await vi.advanceTimersByTimeAsync(250);
        }
        expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(4);
        expect(readNames()).toEqual(["old-first.txt", "old-tail.txt"]);

        if (mode === "manual-refresh") {
          expect(await refreshDir(path, false, true)).toBe(true);
          expect(readNames()).toEqual(["latest.txt"]);
        } else if (mode === "unsubscribe") {
          off();
          detached = true;
        }

        release(page("first-tail.txt", 20));
        await vi.advanceTimersByTimeAsync(250);
        if (mode === "finish") {
          expect(published.slice(-2)).toEqual([
            ["first-refresh.txt", "first-tail.txt"], ["latest.txt"],
          ]);
        }
        expect(readNames()).toEqual(mode === "unsubscribe" ? ["old-first.txt", "old-tail.txt"] : ["latest.txt"]);
        expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual(
          mode === "unsubscribe" ? [0, 10, 0, 10] : [0, 10, 0, 10, 0],
        );
      } finally {
        release(page("first-tail.txt", 20));
        if (!detached) off();
        vi.useRealTimers();
      }
    },
  );

  it("手动刷新接管监听重读后，仍保留手动读取期间的新通知", async () => {
    vi.useFakeTimers();
    const path = "D:\\WatchEventAfterManualTakeover";
    const page = (name: string, nextOffset: number, hasMore = false) =>
      ({ ...listing([{ name }]), nextOffset, hasMore });
    const deferredPage = () => {
      let resolve!: (value: ReturnType<typeof page>) => void;
      const promise = new Promise<ReturnType<typeof page>>((done) => { resolve = done; });
      return { promise, resolve };
    };
    const oldWatcher = deferredPage();
    const manual = deferredPage();
    const published: (string[] | undefined)[] = [];
    const off = subscribeDir(path, false, (state) => {
      if (!state.loading) published.push(state.listing?.map((entry) => entry.name));
    });
    bridgeMocks.fsListDir
      .mockResolvedValueOnce(page("old-first.txt", 10, true))
      .mockResolvedValueOnce(page("old-tail.txt", 20))
      .mockResolvedValueOnce(page("stale-watch-first.txt", 10, true))
      .mockReturnValueOnce(oldWatcher.promise)
      .mockReturnValueOnce(manual.promise)
      .mockResolvedValueOnce(page("latest.txt", 1));
    try {
      loadDir(path, false);
      await flush();
      loadMore(path, false);
      await flush();
      const emit = () => eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
      emit();
      await flush();

      const result = refreshDir(path, false, true);
      expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual([0, 10, 0, 10, 0]);
      emit();
      await vi.advanceTimersByTimeAsync(250);
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(5);
      expect(getDirState(path, false).loading).toBe(true);

      manual.resolve(page("manual.txt", 1));
      await expect(result).resolves.toBe(true);
      await flush();
      expect(published.slice(-2)).toEqual([["manual.txt"], ["latest.txt"]]);
      oldWatcher.resolve(page("stale-watch-tail.txt", 20));
      await vi.advanceTimersByTimeAsync(250);

      expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual([0, 10, 0, 10, 0, 0]);
      expect(published.slice(-2)).toEqual([["manual.txt"], ["latest.txt"]]);
      expect(getDirState(path, false)).toMatchObject({ loading: false, diskScanned: 1, error: null });
    } finally {
      oldWatcher.resolve(page("stale-watch-tail.txt", 20));
      manual.resolve(page("manual.txt", 1));
      await flush();
      off();
      vi.useRealTimers();
    }
  });

  it.each(["failed", "success", "unsubscribe"] as const)(
    "手动刷新接管前的待补通知仅在仍订阅且接管失败时补读（%s）",
    async (mode) => {
      vi.useFakeTimers();
      const path = "D:\\WatchDirtyBeforeManual-" + mode;
      const page = (name: string, nextOffset: number, hasMore = false) =>
        ({ ...listing([{ name }]), nextOffset, hasMore });
      let resolveOld!: (value: ReturnType<typeof page>) => void;
      const waitingOld = new Promise<ReturnType<typeof page>>((resolve) => { resolveOld = resolve; });
      let resolveManual!: (value: ReturnType<typeof page>) => void;
      let rejectManual!: (error: Error) => void;
      const waitingManual = new Promise<ReturnType<typeof page>>((resolve, reject) => {
        resolveManual = resolve;
        rejectManual = reject;
      });
      const names = () => getDirState(path, false).listing?.map((entry) => entry.name);
      const off = subscribeDir(path, false, () => {});
      let detached = false;
      bridgeMocks.fsListDir
        .mockResolvedValueOnce(page("old-first.txt", 10, true))
        .mockResolvedValueOnce(page("old-tail.txt", 20))
        .mockResolvedValueOnce(page("stale-watch-first.txt", 10, true))
        .mockReturnValueOnce(waitingOld)
        .mockReturnValueOnce(waitingManual)
        .mockResolvedValueOnce(page("latest.txt", 1));
      try {
        loadDir(path, false);
        await flush();
        loadMore(path, false);
        await flush();
        const emit = () => eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
        emit();
        await flush();
        emit();
        await vi.advanceTimersByTimeAsync(250);
        expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual([0, 10, 0, 10]);

        const result = refreshDir(path, false, true);
        expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(5);
        if (mode === "unsubscribe") {
          off();
          detached = true;
        }
        if (mode === "success") resolveManual(page("manual.txt", 1));
        else rejectManual(new Error("manual read failed"));
        await expect(result).resolves.toBe(mode === "success");
        await vi.advanceTimersByTimeAsync(250);

        const expected = mode === "failed" ? ["latest.txt"]
          : mode === "success" ? ["manual.txt"] : ["old-first.txt", "old-tail.txt"];
        const offsets = mode === "failed" ? [0, 10, 0, 10, 0, 0] : [0, 10, 0, 10, 0];
        expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual(offsets);
        expect(names()).toEqual(expected);

        resolveOld(page("stale-watch-tail.txt", 20));
        await vi.advanceTimersByTimeAsync(250);
        expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual(offsets);
        expect(names()).toEqual(expected);
      } finally {
        resolveOld(page("stale-watch-tail.txt", 20));
        resolveManual(page("manual.txt", 1));
        await flush();
        if (!detached) off();
        vi.useRealTimers();
      }
    },
  );

  it("连续强制刷新只由最新一轮接管待补监听通知，且不等待旧读取", async () => {
    vi.useFakeTimers();
    const path = "D:\\WatchDoubleForcedRefresh";
    const page = (name: string, nextOffset: number, hasMore = false) =>
      ({ ...listing([{ name }]), nextOffset, hasMore });
    const deferredPage = () => {
      let resolve!: (value: ReturnType<typeof page>) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<ReturnType<typeof page>>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      return { promise, resolve, reject };
    };
    const watcher = deferredPage();
    const older = deferredPage();
    const latest = deferredPage();
    const names = () => getDirState(path, false).listing?.map((entry) => entry.name);
    const off = subscribeDir(path, false, () => {});
    bridgeMocks.fsListDir
      .mockResolvedValueOnce(page("old-first.txt", 10, true))
      .mockResolvedValueOnce(page("old-tail.txt", 20))
      .mockResolvedValueOnce(page("stale-watcher-first.txt", 10, true))
      .mockReturnValueOnce(watcher.promise)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(latest.promise)
      .mockResolvedValueOnce(page("recovered.txt", 1));
    try {
      loadDir(path, false);
      await flush();
      loadMore(path, false);
      await flush();
      const emit = () => eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
      emit();
      await flush();
      emit();
      await vi.advanceTimersByTimeAsync(250);

      const firstResult = refreshDir(path, false, true);
      const latestResult = refreshDir(path, false, true);
      expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual([0, 10, 0, 10, 0, 0]);
      expect(names()).toEqual(["old-first.txt", "old-tail.txt"]);

      latest.reject(new Error("latest manual read failed"));
      await expect(latestResult).resolves.toBe(false);
      await vi.advanceTimersByTimeAsync(250);
      const expectedOffsets = [0, 10, 0, 10, 0, 0, 0];
      expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual(expectedOffsets);
      expect(names()).toEqual(["recovered.txt"]);

      older.resolve(page("stale-manual.txt", 1));
      await expect(firstResult).resolves.toBe(false);
      watcher.resolve(page("stale-watcher-tail.txt", 20));
      await vi.advanceTimersByTimeAsync(250);
      expect(bridgeMocks.fsListDir.mock.calls.map((call) => call[2])).toEqual(expectedOffsets);
      expect(names()).toEqual(["recovered.txt"]);
      expect(getDirState(path, false)).toMatchObject({ loading: false, diskScanned: 1, error: null });
    } finally {
      watcher.resolve(page("stale-watcher-tail.txt", 20));
      older.resolve(page("stale-manual.txt", 1));
      latest.resolve(page("manual.txt", 1));
      await flush();
      off();
      vi.useRealTimers();
    }
  });

  it.each(["unsubscribe", "manual-refresh"] as const)("监听续页失去所有权后丢弃迟到回包（%s）", async (mode) => {
    const path = "D:\\WatchLatePage-" + mode;
    const first = { ...listing([{ name: "old-first.txt" }]), hasMore: true, nextOffset: 10 };
    const second = { ...listing([{ name: "old-second.txt" }]), hasMore: true, nextOffset: 20 };
    const lateFirst = { ...listing([{ name: "late-first.txt" }]), hasMore: true, nextOffset: 10 };
    // Offset 15 is still below the old depth (20); without invalidation this would trigger one more read.
    const lateSecond = { ...listing([{ name: "late-second.txt" }]), hasMore: true, nextOffset: 15 };
    const manual = { ...listing([{ name: "manual.txt" }]), nextOffset: 1 };
    let release!: (page: typeof lateSecond) => void;
    const pending = new Promise<typeof lateSecond>((resolve) => { release = resolve; });
    bridgeMocks.fsListDir.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
      .mockResolvedValueOnce(lateFirst).mockReturnValueOnce(pending);
    const off = subscribeDir(path, false, () => {});
    let detached = false;
    try {
      loadDir(path, false);
      await flush();
      loadMore(path, false);
      await flush();
      const oldListing = getDirState(path, false).listing;
      expect(oldListing?.map((item) => item.name)).toEqual(["old-first.txt", "old-second.txt"]);

      eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
      await vi.waitFor(() => expect(bridgeMocks.fsListDir.mock.calls).toEqual([
        [path, false, 0], [path, false, 10], [path, false, 0], [path, false, 10],
      ]));
      expect(getDirState(path, false).listing).toBe(oldListing);
      expect(getDirState(path, false).loading).toBe(true);

      if (mode === "unsubscribe") {
        off();
        detached = true;
      } else {
        bridgeMocks.fsListDir.mockResolvedValueOnce(manual);
        expect(await refreshDir(path, false)).toBe(true);
        expect(getDirState(path, false).listing).toBe(manual.entries);
      }
      release(lateSecond);
      await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));
      await flush();

      expect(getDirState(path, false)).toMatchObject({
        listing: mode === "unsubscribe" ? oldListing : manual.entries,
        hasMore: mode === "unsubscribe",
        diskScanned: mode === "unsubscribe" ? 20 : 1,
        error: null,
      });
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([
        [path, false, 0], [path, false, 10], [path, false, 0], [path, false, 10],
        ...(mode === "manual-refresh" ? [[path, false, 0]] : []),
      ]);
    } finally {
      release(lateSecond);
      if (!detached) off();
    }
  });

  it("目录事件的正反斜杠写法不影响订阅匹配", async () => {
    const path = "D:/Work/Alias";
    const off = subscribeDir(path, false, () => {});
    try {
      loadDir(path, false);
      await flush();
      const handler = eventMocks.handlers.get(DIR_CHANGED_EVENT)!;

      handler({ payload: { path: "D:\\Work\\AliasSibling" } });
      await flush();
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(1);

      handler({ payload: { path: "d:\\work\\alias\\" } });
      await flush();
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);
      expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(path, false, 0);
    } finally {
      off();
    }
  });

  it("监听桥仍在运行时，已离开的缓存目录收到事件也不产生 IPC", async () => {
    const detached = "D:\\Detached";
    const active = "D:\\StillActive";
    const offActive = subscribeDir(active, false, () => {});
    const offDetached = subscribeDir(detached, false, () => {});
    try {
      loadDir(detached, false);
      loadDir(active, false);
      await flush();
      expect(getDirState(detached, false).listing).toHaveLength(1);
      offDetached();
      bridgeMocks.fsListDir.mockClear();
      bridgeMocks.fsDirSignature.mockClear();

      const handler = eventMocks.handlers.get(DIR_CHANGED_EVENT)!;
      handler({ payload: { path: detached } });
      await flush();
      expect(bridgeMocks.fsListDir).not.toHaveBeenCalled();
      expect(bridgeMocks.fsDirSignature).not.toHaveBeenCalled();

      handler({ payload: { path: active } });
      await flush();
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([[active, false, 0]]);
      expect(bridgeMocks.fsDirSignature.mock.calls).toEqual([[active]]);
    } finally {
      offDetached();
      offActive();
    }
  });

  it("同一目录短时间内的连续事件被合并", async () => {
    const off = subscribeDir("D:\\Burst", false, () => {});
    loadDir("D:\\Burst", false);
    await flush();
    const before = bridgeMocks.fsListDir.mock.calls.length;

    const handler = eventMocks.handlers.get(DIR_CHANGED_EVENT);
    handler?.({ payload: { path: "D:\\Burst" } });
    handler?.({ payload: { path: "D:\\Burst" } });
    handler?.({ payload: { path: "D:\\Burst" } });
    await flush();

    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(before + 1);
    off();
  });

  it("窗口内连续原地写入在尾沿再次加载最终状态，大小写共享节流窗口", async () => {
    vi.useFakeTimers();
    const off = subscribeDir("D:\\BurstTail", false, () => {});
    try {
      loadDir("D:\\BurstTail", false);
      await flush();
      const handler = eventMocks.handlers.get(DIR_CHANGED_EVENT)!;
      handler({ payload: { path: "D:\\BurstTail" } });
      await flush();
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(100);
      bridgeMocks.fsListDir.mockResolvedValue(listing([{ name: "final.txt" }]));
      handler({ payload: { path: "d:\\bursttail\\" } });
      handler({ payload: { path: "D:\\BurstTail" } });
      await vi.advanceTimersByTimeAsync(149);
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(3);
      expect(getDirState("D:\\BurstTail", false).listing?.[0].name).toBe("final.txt");
      await vi.advanceTimersByTimeAsync(1000);
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(3);
    } finally {
      off();
    }
  });

  it("最后一位订阅者离开时取消尾沿刷新，重订阅可立即刷新", async () => {
    vi.useFakeTimers();
    const path = "D:\\UnsubscribeTail";
    const off = subscribeDir(path, false, () => {});
    loadDir(path, false);
    await flush();
    const handler = eventMocks.handlers.get(DIR_CHANGED_EVENT)!;
    handler({ payload: { path } });
    handler({ payload: { path } });
    await flush();
    off();
    await vi.advanceTimersByTimeAsync(1000);
    expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);

    const nextOff = subscribeDir(path, false, () => {});
    try {
      handler({ payload: { path } });
      await flush();
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(3);
    } finally {
      nextOff();
    }
  });

  it("同目录仍有另一隐藏项订阅时保留尾沿，reset清理待执行刷新", async () => {
    vi.useFakeTimers();
    const path = "D:\\SharedTail";
    const off = subscribeDir(path, false, () => {});
    const hiddenOff = subscribeDir(path, true, () => {});
    try {
      loadDir(path, false);
      loadDir(path, true);
      await flush();
      const handler = eventMocks.handlers.get(DIR_CHANGED_EVENT)!;
      handler({ payload: { path } });
      handler({ payload: { path } });
      off();
      await vi.advanceTimersByTimeAsync(250);
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(5);

      handler({ payload: { path } });
      resetDirEventBridgeForTests();
      await vi.advanceTimersByTimeAsync(1000);
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(5);
    } finally {
      off();
      hiddenOff();
    }
  });

  it("只有目录路径的通知刷新同目录两种隐藏项视图，包括合并窗口的最后一次变更", async () => {
    vi.useFakeTimers();
    const path = "D:\\WatchBothVariants";
    const off = subscribeDir(path, false, () => {});
    const offHidden = subscribeDir(path, true, () => {});
    try {
      loadDir(path, false);
      loadDir(path, true);
      await flush();
      const handler = eventMocks.handlers.get(DIR_CHANGED_EVENT)!;

      handler({ payload: { path } });
      await flush();
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(4);

      bridgeMocks.fsListDir.mockClear();
      bridgeMocks.fsListDir.mockImplementation(async (_path, showHidden) =>
        listing([{ name: "final.txt" }, ...(showHidden ? [{ name: ".hidden.txt" }] : [])]),
      );
      handler({ payload: { path } });
      expect(bridgeMocks.fsListDir).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(250);

      expect(bridgeMocks.fsListDir.mock.calls).toEqual([[path, false, 0], [path, true, 0]]);
      expect(getDirState(path, false).listing?.map((entry) => entry.name)).toEqual(["final.txt"]);
      expect(getDirState(path, true).listing?.map((entry) => entry.name)).toEqual(["final.txt", ".hidden.txt"]);
    } finally {
      off();
      offHidden();
      vi.useRealTimers();
    }
  });

  it("两种隐藏项视图共享通知节流，但分别结算监听续页和手动刷新", async () => {
    vi.useFakeTimers();
    const path = "D:\\WatchHiddenModeIsolation";
    const page = (name: string, nextOffset: number, hasMore = false) =>
      ({ ...listing([{ name }]), nextOffset, hasMore });
    const deferredPage = () => {
      let resolve!: (value: ReturnType<typeof page>) => void;
      const promise = new Promise<ReturnType<typeof page>>((done) => { resolve = done; });
      return { promise, resolve };
    };
    const watcher = deferredPage();
    const manual = deferredPage();
    const names = (showHidden: boolean) => getDirState(path, showHidden).listing?.map((entry) => entry.name);
    const publishedVisible: (string[] | undefined)[] = [];
    const publishedHidden: (string[] | undefined)[] = [];
    const offVisible = subscribeDir(path, false, (state) => {
      if (!state.loading) publishedVisible.push(names(false));
    });
    const offHidden = subscribeDir(path, true, (state) => {
      if (!state.loading) publishedHidden.push(names(true));
    });

    bridgeMocks.fsListDir
      .mockResolvedValueOnce(page("visible-old-first.txt", 10, true))
      .mockResolvedValueOnce(page("visible-old-tail.txt", 20))
      .mockResolvedValueOnce(page(".hidden-old.txt", 1))
      .mockReturnValueOnce(manual.promise)
      .mockResolvedValueOnce(page("visible-mid-first.txt", 10, true))
      .mockReturnValueOnce(watcher.promise)
      .mockResolvedValueOnce(page(".hidden-latest.txt", 2))
      .mockResolvedValueOnce(page("visible-latest.txt", 2));
    const beforeRelease = [
      [path, false, 0], [path, false, 10], [path, true, 0],
      [path, true, 0], [path, false, 0], [path, false, 10],
    ];
    try {
      loadDir(path, false);
      await flush();
      loadMore(path, false);
      await flush();
      loadDir(path, true);
      await flush();

      const result = refreshDir(path, true, true);
      const emit = () => eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path } });
      emit();
      await flush();
      emit();
      emit();
      await vi.advanceTimersByTimeAsync(250);
      expect(bridgeMocks.fsListDir.mock.calls).toEqual(beforeRelease);
      expect(names(false)).toEqual(["visible-old-first.txt", "visible-old-tail.txt"]);
      expect(names(true)).toEqual([".hidden-old.txt"]);

      manual.resolve(page(".hidden-manual.txt", 1));
      await expect(result).resolves.toBe(true);
      await flush();
      expect(publishedHidden.slice(-2)).toEqual([[".hidden-manual.txt"], [".hidden-latest.txt"]]);
      expect(getDirState(path, false).loading).toBe(true);
      expect(names(false)).toEqual(["visible-old-first.txt", "visible-old-tail.txt"]);
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([...beforeRelease, [path, true, 0]]);

      watcher.resolve(page("visible-mid-tail.txt", 20));
      await vi.advanceTimersByTimeAsync(250);
      expect(publishedVisible.slice(-2)).toEqual([
        ["visible-mid-first.txt", "visible-mid-tail.txt"], ["visible-latest.txt"],
      ]);
      expect(names(true)).toEqual([".hidden-latest.txt"]);
      expect(bridgeMocks.fsListDir.mock.calls).toEqual([...beforeRelease, [path, true, 0], [path, false, 0]]);
    } finally {
      watcher.resolve(page("visible-mid-tail.txt", 20));
      manual.resolve(page(".hidden-manual.txt", 1));
      await flush();
      offVisible();
      offHidden();
      vi.useRealTimers();
    }
  });

  it("事件通道不可用时退回轮询，不抛错", async () => {
    eventMocks.listen.mockRejectedValueOnce(new Error("no ipc"));
    const off = subscribeDir("D:\\NoEvent", false, () => {});
    await flush();
    try {
      // 订阅与加载照常工作。
      loadDir("D:\\NoEvent", false);
      await flush();
      expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(1);
      expect(eventMocks.listen).toHaveBeenCalledTimes(1);

      const nextOff = subscribeDir("D:\\NoEvent", false, () => {});
      try {
        await flush();
        expect(eventMocks.listen).toHaveBeenCalledTimes(2);
        bridgeMocks.fsListDir.mockResolvedValue(listing([{ name: "recovered.txt" }]));
        eventMocks.handlers.get(DIR_CHANGED_EVENT)!({ payload: { path: "D:\\NoEvent" } });
        await flush();
        expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);
        expect(getDirState("D:\\NoEvent", false).listing?.[0].name).toBe("recovered.txt");
      } finally {
        nextOff();
      }
    } finally {
      off();
    }
  });
});
