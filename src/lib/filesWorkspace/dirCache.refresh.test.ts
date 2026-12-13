//! 目录刷新唯一入口：并发合并、失败保留旧列表、乱序响应裁决。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);

import { DirLoadAbortedError, getDirState, invalidateDirs, loadAllDir, loadDir, loadMore, PAGING_STALLED, refreshDir } from "./dirCache";

type Deferred = { resolve: (value: unknown) => void; reject: (error: unknown) => void };
let pending: Deferred[] = [];

beforeEach(() => {
  pending = [];
  bridgeMocks.fsListDir.mockReset();
  bridgeMocks.fsDirSignature.mockReset();
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridgeMocks.fsListDir.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
});

afterEach(() => {
  for (const item of pending.splice(0)) {
    item.resolve({ path: "x", entries: [], hasMore: false, nextOffset: 0, scanned: 0 });
  }
  vi.restoreAllMocks();
});

function listing(path: string, names: string[]) {
  return {
    path,
    entries: names.map((name) => ({
      name,
      kind: "file" as const,
      ext: "txt",
      size: 1,
      modifiedMs: 1,
      hidden: false,
      category: "text",
    })),
    scanned: names.length,
    nextOffset: names.length,
    hasMore: false,
  };
}

const names = (path: string) => getDirState(path, false).listing?.map((entry) => entry.name);

describe("refreshDir", () => {
  it("移动完成后通过同一 Windows 目录的不同路径写法刷新空列表", async () => {
    const path = "D:\\Desktop\\Downloads";
    const other = "D:\\Desktop\\Downloads-old";
    const first = refreshDir(path, false);
    pending[0].resolve(listing(path, []));
    await first;
    const sibling = refreshDir(other, false);
    pending[1].resolve(listing(other, ["unrelated.txt"]));
    await sibling;

    invalidateDirs(["d:/desktop/downloads/", "D:\\Desktop\\DOWNLOADS"]);
    expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(3);
    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(path, false, 0);
    pending[2].resolve(listing(path, ["群生纪.md"]));
    await vi.waitFor(() => expect(names(path)).toEqual(["群生纪.md"]));
    expect(names(other)).toEqual(["unrelated.txt"]);
  });

  it("移动失效刷新两种隐藏模式，且不能被操作前的空列表回包覆盖", async () => {
    const visiblePath = "D:\\MoveAliasScope";
    const hiddenPath = "d:\\MOVEALIASSCOPE";
    const old = refreshDir(visiblePath, false);
    const hidden = refreshDir(hiddenPath, true);
    pending[1].resolve(listing(hiddenPath, []));
    await hidden;

    invalidateDirs(["D:/movealiasscope/"]);
    expect(bridgeMocks.fsListDir).toHaveBeenNthCalledWith(3, visiblePath, false, 0);
    expect(bridgeMocks.fsListDir).toHaveBeenNthCalledWith(4, hiddenPath, true, 0);
    pending[2].resolve(listing(visiblePath, ["visible.md"]));
    pending[3].resolve(listing(hiddenPath, ["visible.md", "hidden.md"]));
    await vi.waitFor(() => expect(names(visiblePath)).toEqual(["visible.md"]));
    pending[0].resolve(listing(visiblePath, []));
    await expect(old).resolves.toBe(false);
    expect(names(visiblePath)).toEqual(["visible.md"]);
    expect(getDirState(hiddenPath, true).listing?.map((entry) => entry.name)).toEqual(["visible.md", "hidden.md"]);
  });
  it("监听重载取代手动刷新后，再次刷新仍会读取目录", async () => {
    const path = "D:\\refresh-after-event";
    const old = refreshDir(path, false);
    loadDir(path, false, true);
    pending[1].resolve(listing(path, ["event.txt"]));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));
    pending[0].resolve(listing(path, ["old.txt"]));
    await expect(old).resolves.toBe(false);
    const next = refreshDir(path, false);
    expect(pending).toHaveLength(3);
    pending[2].resolve(listing(path, ["latest.txt"]));
    await expect(next).resolves.toBe(true);
    expect(names(path)).toEqual(["latest.txt"]);
  });

  it("分页停滞后全选必须重新读取，不能把部分缓存当完整目录", async () => {
    const path = "D:\\select-after-stall";
    const first = refreshDir(path, false);
    pending[0].resolve({ ...listing(path, ["partial.txt"]), hasMore: true });
    await first;
    loadMore(path, false);
    pending[1].resolve({ ...listing(path, []), hasMore: true, nextOffset: 1 });
    await vi.waitFor(() => expect(getDirState(path, false).error).toBe(PAGING_STALLED));
    const all = loadAllDir(path, false);
    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(path, false, 0);
    pending[2].resolve(listing(path, ["one.txt", "two.txt"]));
    expect((await all).entries.map((entry) => entry.name)).toEqual(["one.txt", "two.txt"]);
  });

  it("过期的全选读取失败不污染已成功刷新的目录", async () => {
    const path = "D:\\select-old-error";
    const old = loadAllDir(path, false);
    const latest = refreshDir(path, false, true);
    pending[1].resolve(listing(path, ["latest.txt"]));
    await latest;
    pending[0].reject(new Error("old request failed"));
    await expect(old).rejects.toBeInstanceOf(DirLoadAbortedError);
    expect(names(path)).toEqual(["latest.txt"]);
    expect(getDirState(path, false).error).toBeNull();
  });

  it("在途目录被 LRU 驱逐后能够重访，迟到响应不能覆盖新请求", async () => {
    const path = "D:\\evicted-in-flight";
    loadDir(path, false);
    const old = pending[0];
    for (let index = 0; index < 33; index++) {
      const other = path + "-" + index;
      const next = refreshDir(other, false);
      pending[index + 1].resolve(listing(other, []));
      await next;
    }
    loadDir(path, false);
    expect(pending).toHaveLength(35);
    old.resolve(listing(path, ["stale.txt"]));
    await Promise.resolve();
    expect(getDirState(path, false).listing).toBeNull();
    expect(getDirState(path, false).loading).toBe(true);
    pending[34].resolve(listing(path, ["current.txt"]));
    await vi.waitFor(() => expect(names(path)).toEqual(["current.txt"]));
  });

  it("立即进入 loading，成功后结束 loading 并更新列表", async () => {
    const path = "D:\\refresh-ok";
    const promise = refreshDir(path, false);
    // 同步阶段就必须能看到「正在刷新」，UI 旋转图标依赖这一点。
    expect(getDirState(path, false).loading).toBe(true);
    expect(getDirState(path, false).error).toBeNull();

    pending[0].resolve(listing(path, ["a.txt", "b.txt"]));
    await expect(promise).resolves.toBe(true);

    expect(getDirState(path, false).loading).toBe(false);
    expect(names(path)).toEqual(["a.txt", "b.txt"]);
  });

  it("失败时保留上一次成功列表，只写 error（不变空目录）", async () => {
    const path = "D:\\refresh-fail";
    const first = refreshDir(path, false);
    pending[0].resolve(listing(path, ["keep.txt"]));
    await first;

    const second = refreshDir(path, false);
    pending[1].reject(new Error("磁盘不可用"));
    await expect(second).resolves.toBe(false);

    expect(names(path)).toEqual(["keep.txt"]);
    expect(getDirState(path, false).error).toContain("磁盘不可用");
    expect(getDirState(path, false).loading).toBe(false);
  });

  it("同一路径并发刷新合并为同一个 Promise，只发一次 IPC", async () => {
    const path = "D:\\refresh-merge";
    const first = refreshDir(path, false);
    const second = refreshDir(path, false);
    expect(second).toBe(first);
    expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(1);

    pending[0].resolve(listing(path, ["only.txt"]));
    await expect(first).resolves.toBe(true);
    expect(names(path)).toEqual(["only.txt"]);
  });

  it("不同隐藏态是两份缓存，互不合并", async () => {
    const path = "D:\\refresh-hidden";
    const visible = refreshDir(path, false);
    const hidden = refreshDir(path, true);
    expect(visible).not.toBe(hidden);
    expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);

    pending[1].resolve(listing(path, ["h.txt"]));
    pending[0].resolve(listing(path, ["v.txt"]));
    await Promise.all([visible, hidden]);
    expect(names(path)).toEqual(["v.txt"]);
    expect(getDirState(path, true).listing?.map((entry) => entry.name)).toEqual(["h.txt"]);
  });

  it("旧刷新晚到不覆盖新刷新结果（序号裁决）", async () => {
    const path = "D:\\refresh-order";
    const older = refreshDir(path, false);
    const newer = refreshDir(path, false, true);
    expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2);

    pending[1].resolve(listing(path, ["new.txt"]));
    await expect(newer).resolves.toBe(true);
    pending[0].resolve(listing(path, ["old.txt"]));
    await expect(older).resolves.toBe(false);

    expect(names(path)).toEqual(["new.txt"]);
    expect(getDirState(path, false).loading).toBe(false);
  });

  it("并发合并完成后可以再次刷新（映射不残留）", async () => {
    const path = "D:\\refresh-again";
    const first = refreshDir(path, false);
    pending[0].resolve(listing(path, ["one.txt"]));
    await first;

    const second = refreshDir(path, false);
    expect(second).not.toBe(first);
    pending[1].resolve(listing(path, ["two.txt"]));
    await expect(second).resolves.toBe(true);
    expect(names(path)).toEqual(["two.txt"]);
  });
});
