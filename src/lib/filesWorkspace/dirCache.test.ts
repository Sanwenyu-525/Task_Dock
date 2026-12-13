//! 目录缓存单测：乱序响应裁决（P0：强制刷新期间旧响应覆盖新响应）、
//! LRU 不驱逐订阅中的目录（P0：活跃视图永远收不到更新）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);

import {
  DIR_LOAD_LIMIT,
  DIR_WATCH_PAGING_OVERLAP,
  ensureDir,
  getDirState,
  loadDir,
  loadMore,
  loadAllDir,
  refreshDir,
  reloadIfChanged,
  subscribeDir,
  invalidateDirs,
  DirLoadAbortedError,
  DirLoadLimitError,
  PAGING_STALLED,
} from "./dirCache";

/** 受控的 fsListDir promise（测试手动 resolve/reject 模拟乱序）。 */
let pending: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];

beforeEach(() => {
  pending = [];
  bridgeMocks.fsListDir.mockImplementation(() => {
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  });
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
});

afterEach(() => {
  // 放走挂起请求，防未处理拒绝。
  for (const p of pending.splice(0)) p.resolve({ path: "x", truncated: false, entries: [] });
  vi.restoreAllMocks();
});

function entry(name: string) {
  return {
    name,
    kind: "file" as const,
    ext: "txt",
    size: 1,
    modifiedMs: 1,
    hidden: false,
    category: "text",
  };
}

function listing(path: string, names: string[], hasMore = false, nextOffset?: number) {
  const scanned = nextOffset ?? names.length;
  return {
    path,
    entries: names.map(entry),
    scanned,
    nextOffset: scanned,
    hasMore,
  };
}

describe("loadDir 乱序裁决", () => {  it("force 重载后旧响应后到不覆盖新列表（P0 乱序钉）", async () => {
    const path = "D:\\order-test";
    loadDir(path, false);
    expect(pending).toHaveLength(1);
    pending[0].resolve(listing(path, ["old-v1"]));
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["old-v1"]));

    // 外部变化触发强制重载；旧 promise 缓慢返回陈旧列表。
    loadDir(path, false, true);
    expect(pending).toHaveLength(2);
    // 先返回第 2 个（新请求，内容新）。
    pending[1].resolve(listing(path, ["new-v2"]));
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["new-v2"]));
    // 再返回第 1 个（旧请求，内容陈旧）→ 必须被序号裁决丢弃。
    pending[0].resolve(listing(path, ["old-v1"]));
    await Promise.resolve();
    expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["new-v2"]);
  });

  it("错误响应同样按序号裁决", async () => {
    const path = "D:\\order-err";
    loadDir(path, false);
    loadDir(path, false, true);
    expect(pending).toHaveLength(2);
    pending[1].resolve(listing(path, ["good"]));
    await vi.waitFor(() => expect(getDirState(path, false).error).toBeNull());
    pending[0].reject(new Error("stale failure"));
    await Promise.resolve();
    // 旧请求的错误不影响已落地的最新列表。
    expect(getDirState(path, false).listing?.length).toBe(1);
    expect(getDirState(path, false).error).toBeNull();
  });
});

describe("LRU 与订阅", () => {
  it("订阅中的目录不被驱逐（P0：活跃视图卡死钉）", async () => {
    const paths = Array.from({ length: 40 }, (_, i) => `D:\\lru-${i}`);
    // 先加载并订阅最早的目录，再灌其余条目挤缓存（真实场景：活跃视图先存在）。
    loadDir(paths[0], false);
    pending.shift()!.resolve(listing(paths[0], [paths[0]]));
    await vi.waitFor(() => expect(getDirState(paths[0], false).listing).not.toBeNull());
    const seen: Array<string | null> = [];
    const unsub = subscribeDir(paths[0], false, (state) => seen.push(state.listing?.[0]?.name ?? null));
    for (let i = 1; i < paths.length; i += 1) {
      loadDir(paths[i], false);
      pending.shift()!.resolve(listing(paths[i], [paths[i]]));
    }
    await vi.waitFor(() => expect(pending).toHaveLength(0));
    // 订阅中的最早目录仍在缓存并可收到刷新通知。
    seen.length = 0;
    invalidateDirs([paths[0]]);
    pending[0]!.resolve(listing(paths[0], ["refreshed"]));
    await vi.waitFor(() => expect(seen).toContain("refreshed"));
    unsub();
  });

  it("无订阅条目正常按 LRU 驱逐", async () => {
    for (let i = 0; i < 40; i += 1) {
      const p = `D:\\lru-pure-${i}`;
      loadDir(p, false);
      pending.shift()!.resolve(listing(p, [p]));
    }
    await vi.waitFor(() => expect(pending).toHaveLength(0));
    // 最早的条目已被挤出（上限 32，灌 40 条后第一条不在）。
    expect(getDirState("D:\\lru-pure-0", false).listing).toBeNull();
  });
});

describe("目录签名轮询去重", () => {
  it("旧轮询报告目录缺失时，不覆盖其后成功刷新的列表", async () => {
    const path = "D:\\poll-old-missing";
    loadDir(path, false);
    pending.shift()!.resolve(listing(path, ["before"]));
    await vi.waitFor(() => expect(getDirState(path, false).signatureModifiedMs).toBe(1));

    let finishProbe!: (value: unknown) => void;
    bridgeMocks.fsDirSignature.mockImplementationOnce(() => new Promise(resolve => { finishProbe = resolve; }));
    reloadIfChanged(path, false);

    loadDir(path, false, true);
    pending.shift()!.resolve(listing(path, ["recreated"]));
    await vi.waitFor(() => expect(getDirState(path, false).listing?.[0]?.name).toBe("recreated"));
    finishProbe({ exists: false, isDir: false, modifiedMs: null });
    await Promise.resolve();
    expect(getDirState(path, false).error).toBeNull();
  });

  it("同一列表下，新探测先返回后不采纳迟到的初始目录签名", async () => {
    const path = "D:\\signature-out-of-order";
    let finishOld!: (value: unknown) => void;
    bridgeMocks.fsDirSignature.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    loadDir(path, false);
    pending.shift()!.resolve(listing(path, ["current"]));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));
    expect(finishOld).toBeTypeOf("function");
    expect(getDirState(path, false).signatureModifiedMs).toBeNull();

    bridgeMocks.fsDirSignature.mockResolvedValueOnce({ exists: true, isDir: true, modifiedMs: 9 });
    reloadIfChanged(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).signatureModifiedMs).toBe(9));
    finishOld({ exists: false, isDir: false, modifiedMs: null });
    await Promise.resolve();
    expect(getDirState(path, false)).toMatchObject({ signatureModifiedMs: 9, error: null });
  });

  it("当前轮询确认目录缺失时仍报告错误", async () => {
    const path = "D:\\poll-current-missing";
    loadDir(path, false);
    pending.shift()!.resolve(listing(path, ["before"]));
    await vi.waitFor(() => expect(getDirState(path, false).signatureModifiedMs).toBe(1));
    bridgeMocks.fsDirSignature.mockResolvedValueOnce({ exists: false, isDir: false, modifiedMs: null });
    reloadIfChanged(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).error).toBe("DIR_MISSING"));
  });


  it("轮询读取失败后，同一新签名仍可重试并更新列表", async () => {
    const path = "D:\\poll-retry-same-signature";
    const clock = vi.spyOn(Date, "now").mockReturnValue(4000);
    loadDir(path, false);
    pending.shift()!.resolve(listing(path, ["before"]));
    await vi.waitFor(() => expect(getDirState(path, false).signatureModifiedMs).toBe(1));

    bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 9 });
    reloadIfChanged(path, false);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect(getDirState(path, false).signatureModifiedMs).toBe(1);
    pending.shift()!.reject(new Error("transient listing failure"));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));
    expect(getDirState(path, false).error).toBe("transient listing failure");
    expect(getDirState(path, false).listing?.[0]?.name).toBe("before");
    expect(getDirState(path, false).signatureModifiedMs).toBe(1);

    clock.mockReturnValue(7001);
    reloadIfChanged(path, false);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()!.resolve(listing(path, ["after"]));
    await vi.waitFor(() => expect(getDirState(path, false)).toMatchObject({
      signatureModifiedMs: 9,
      error: null,
      listing: [{ name: "after" }],
    }));
  });

  it("目录以原签名恢复后，即使首次重读失败也继续重试", async () => {
    const path = "D:\\poll-missing-same-signature";
    const clock = vi.spyOn(Date, "now").mockReturnValue(4000);
    loadDir(path, false);
    pending.shift()!.resolve(listing(path, ["before"]));
    await vi.waitFor(() => expect(getDirState(path, false).signatureModifiedMs).toBe(1));

    bridgeMocks.fsDirSignature.mockResolvedValueOnce({ exists: false, isDir: false, modifiedMs: null });
    reloadIfChanged(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).error).toBe("DIR_MISSING"));
    expect(pending).toHaveLength(0);

    clock.mockReturnValue(7001);
    reloadIfChanged(path, false);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()!.reject(new Error("transient recovery failure"));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));
    expect(getDirState(path, false).error).toBe("transient recovery failure");
    expect(getDirState(path, false).listing?.[0]?.name).toBe("before");

    clock.mockReturnValue(10002);
    reloadIfChanged(path, false);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()!.resolve(listing(path, ["after"]));
    await vi.waitFor(() => expect(getDirState(path, false)).toMatchObject({
      signatureModifiedMs: 1, error: null, listing: [{ name: "after" }],
    }));

    clock.mockReturnValue(13003);
    reloadIfChanged(path, false);
    await Promise.resolve();
    expect(pending).toHaveLength(0);
  });

  it("同一目录 3 秒内的重复探测只发一次 IPC", async () => {
    const path = "D:\\poll-dedupe";
    loadDir(path, false);
    pending.shift()!.resolve(listing(path, ["a"]));
    await vi.waitFor(() => expect(getDirState(path, false).listing).not.toBeNull());
    // 等首次签名回填完成，避免把「首次记录签名」算进本轮探测。
    await vi.waitFor(() => expect(getDirState(path, false).signatureModifiedMs).not.toBeNull());
    const before = bridgeMocks.fsDirSignature.mock.calls.length;
    // 多分栏 + 可见性回调在同一时刻触发：只允许一次探测。
    reloadIfChanged(path, false);
    reloadIfChanged(path, false);
    reloadIfChanged(path, false);
    await Promise.resolve();
    expect(bridgeMocks.fsDirSignature.mock.calls.length - before).toBe(1);
  });
});

describe("loadMore 翻页契约（nextOffset + 停滞保护）", () => {
  it("连续三页按 nextOffset 翻页，最终条目不重不漏、hasMore 收敛", async () => {
    const path = "D:\\multi-page";
    const plan: Record<number, { names: string[]; nextOffset: number; hasMore: boolean }> = {
      0: { names: ["a", "b"], nextOffset: 2, hasMore: true },
      2: { names: ["c", "d"], nextOffset: 4, hasMore: true },
      4: { names: ["e"], nextOffset: 5, hasMore: false },
    };
    bridgeMocks.fsListDir.mockImplementation(async (_p: string, _h: boolean, offset: number) => {
      const page = plan[offset];
      return listing(path, page.names, page.hasMore, page.nextOffset);
    });

    loadDir(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["a", "b"]));
    expect(bridgeMocks.fsListDir).toHaveBeenNthCalledWith(1, path, false, 0);

    loadMore(path, false);
    await vi.waitFor(() =>
      expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["a", "b", "c", "d"]),
    );
    expect(bridgeMocks.fsListDir).toHaveBeenNthCalledWith(2, path, false, 2);

    loadMore(path, false);
    await vi.waitFor(() =>
      expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["a", "b", "c", "d", "e"]),
    );
    expect(bridgeMocks.fsListDir).toHaveBeenNthCalledWith(3, path, false, 4);

    const state = getDirState(path, false);
    expect(state.hasMore).toBe(false);
    expect(state.diskScanned).toBe(5);
  });

  it("终页同名重叠不标完整，保留旧清单并从刷新后的偏移重新分页", async () => {
    const path = "D:\\manual-overlap";
    let refreshed = false;
    bridgeMocks.fsListDir.mockImplementation(async (_p: string, _h: boolean, offset: number) => {
      if (!refreshed) {
        return offset === 0
          ? listing(path, ["a", "b"], true, 2)
          : listing(path, ["b", "c"], false, 4);
      }
      return offset === 0
        ? listing(path, ["new", "a", "b"], true, 3)
        : listing(path, ["B", "c"], false, 5);
    });

    loadDir(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["a", "b"]));
    loadMore(path, false);
    await vi.waitFor(() => expect(getDirState(path, false)).toMatchObject({
      error: DIR_WATCH_PAGING_OVERLAP,
      truncated: true,
      hasMore: false,
      diskScanned: 2,
    }));
    expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["a", "b"]);

    const calls = bridgeMocks.fsListDir.mock.calls.length;
    loadMore(path, false);
    expect(bridgeMocks.fsListDir.mock.calls).toHaveLength(calls);

    refreshed = true;
    loadDir(path, false, true);
    await vi.waitFor(() => expect(getDirState(path, false)).toMatchObject({
      error: null,
      watchPagingInvalidated: false,
      hasMore: true,
      diskScanned: 3,
    }));
    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(path, false, 0);
    loadMore(path, false);
    await vi.waitFor(() => expect(getDirState(path, false)).toMatchObject({
      error: null,
      truncated: false,
      hasMore: false,
      diskScanned: 5,
    }));
    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(path, false, 3);
    expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["new", "a", "b", "B", "c"]);
  });

  it.each([true, false])("空可见页主动刷新遵循磁盘偏移（还有后续：%s）", async (hasMore) => {
    const path = "D:\\empty-visible-refresh-" + hasMore;
    const scanned = hasMore ? 16_000 : 0;
    bridgeMocks.fsListDir
      .mockResolvedValueOnce(listing(path, ["old.txt"], false, 1))
      .mockResolvedValueOnce(listing(path, [], hasMore, scanned));
    loadDir(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["old.txt"]));

    await expect(refreshDir(path, false, true)).resolves.toBe(true);
    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(path, false, 0);
    expect(getDirState(path, false)).toMatchObject({
      listing: [],
      hasMore,
      truncated: hasMore,
      diskScanned: scanned,
      error: null,
    });

    const before = bridgeMocks.fsListDir.mock.calls.length;
    if (hasMore) bridgeMocks.fsListDir.mockResolvedValueOnce(listing(path, ["visible.txt"], false, scanned + 1));
    loadMore(path, false);
    if (!hasMore) {
      expect(bridgeMocks.fsListDir.mock.calls).toHaveLength(before);
      return;
    }

    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(path, false, scanned);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["visible.txt"]));
    expect(getDirState(path, false)).toMatchObject({
      hasMore: false,
      truncated: false,
      diskScanned: scanned + 1,
    });
  });

  it("跨 8000/16000/24000 边界的多页并集不重不漏", async () => {
    const path = "D:\\big-dir";
    const plan: Record<number, { names: string[]; nextOffset: number; hasMore: boolean }> = {
      0: { names: ["f0000"], nextOffset: 8000, hasMore: true },
      8000: { names: ["f8000"], nextOffset: 16000, hasMore: true },
      16000: { names: ["f16000"], nextOffset: 24000, hasMore: true },
      24000: { names: ["f24000"], nextOffset: 24001, hasMore: false },
    };
    bridgeMocks.fsListDir.mockImplementation(async (_p: string, _h: boolean, offset: number) => {
      const page = plan[offset];
      return listing(path, page.names, page.hasMore, page.nextOffset);
    });
    loadDir(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["f0000"]));
    loadMore(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toContain("f8000"));
    loadMore(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toContain("f16000"));
    loadMore(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toContain("f24000"));
    const names = getDirState(path, false).listing!.map((e) => e.name);
    expect(names).toEqual(["f0000", "f8000", "f16000", "f24000"]);
    expect(getDirState(path, false).hasMore).toBe(false);
  });

  it("分页停滞（hasMore 但 nextOffset 未推进）置错误且不再发请求", async () => {
    const path = "D:\\stall";
    bridgeMocks.fsListDir.mockImplementation(async (_p: string, _h: boolean, _offset: number | undefined) => {
      // 首页正常；次页声明还有更多，但 nextOffset 停在 1（停滞）。
      return listing(path, ["a"], true, 1);
    });
    loadDir(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["a"]));

    loadMore(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).error).toBe(PAGING_STALLED));
    const state = getDirState(path, false);
    expect(state.hasMore).toBe(false);
    expect(state.listing?.map((e) => e.name)).toEqual(["a"]);

    const calls = bridgeMocks.fsListDir.mock.calls.length;
    loadMore(path, false);
    await Promise.resolve();
    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(calls);
  });
});

describe("loadAllDir（Ctrl+A 全目录）", () => {
  it("缓存含漏读时不冒充全选，重新读取完整后才返回选择", async () => {
    const path = "D:\\partial-select";
    bridgeMocks.fsListDir.mockResolvedValue({ ...listing(path, ["a.txt"], false, 2), skippedUnreadable: 1 });
    loadDir(path, false);
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));

    await expect(loadAllDir(path, false)).rejects.toThrow("未执行全选");
    expect(getDirState(path, false)).toMatchObject({ hasMore: false, truncated: true, error: null });
    expect(getDirState(path, false).listing?.map((entry) => entry.name)).toEqual(["a.txt"]);

    bridgeMocks.fsListDir.mockResolvedValue(listing(path, ["a.txt", "b.txt"], false, 2));
    expect((await loadAllDir(path, false)).paths).toEqual(["D:\\partial-select\\a.txt", "D:\\partial-select\\b.txt"]);
    expect(getDirState(path, false).truncated).toBe(false);
  });

  it("根目录 C:\\ 的路径键由 joinPath 生成，不拼接双反斜杠", async () => {
    bridgeMocks.fsListDir.mockResolvedValue(listing("C:\\", ["a.txt", "dir"], false, 2));
    const result = await loadAllDir("C:\\", false);
    expect(result.paths).toEqual(["C:\\a.txt", "C:\\dir"]);
  });

  it("UNC 目录保持共享根形式", async () => {
    const path = "\\\\server\\share\\folder";
    bridgeMocks.fsListDir.mockResolvedValue(listing(path, ["x.txt"], false, 1));
    const result = await loadAllDir(path, false);
    expect(result.paths).toEqual(["\\\\server\\share\\folder\\x.txt"]);
  });

  it("多页按 nextOffset 全部加载，去重且缓存收敛为完整列表", async () => {
    const path = "D:\\multi-select";
    const plan: Record<number, { names: string[]; nextOffset: number; hasMore: boolean }> = {
      0: { names: ["a", "b"], nextOffset: 2, hasMore: true },
      2: { names: ["c", "b"], nextOffset: 4, hasMore: true },
      4: { names: ["d"], nextOffset: 5, hasMore: false },
    };
    bridgeMocks.fsListDir.mockImplementation(async (_p: string, _h: boolean, offset: number) => {
      const page = plan[offset];
      return listing(path, page.names, page.hasMore, page.nextOffset);
    });
    const progress: number[] = [];
    const result = await loadAllDir(path, false, {
      onProgress: (p) => progress.push(p.loaded),
    });
    expect(result.paths).toEqual(["D:\\multi-select\\a", "D:\\multi-select\\b", "D:\\multi-select\\c", "D:\\multi-select\\d"]);
    expect(result.pages).toBe(3);
    expect(progress).toEqual([2, 3, 4]);
    const state = getDirState(path, false);
    expect(state.hasMore).toBe(false);
    expect(state.diskScanned).toBe(5);
  });

  it("取消后抛可识别错误，保留已加载分页且不伪造完整列表", async () => {
    const path = "D:\\cancel-select";
    const controller = new AbortController();
    bridgeMocks.fsListDir.mockImplementation(async (_p: string, _h: boolean, offset: number) => {
      if (offset === 0) {
        // 第一页返回后立刻取消：下一轮页边界检查必须停止。
        controller.abort();
        return listing(path, ["a"], true, 1);
      }
      return listing(path, ["b"], false, 2);
    });
    await expect(loadAllDir(path, false, { signal: controller.signal })).rejects.toBeInstanceOf(
      DirLoadAbortedError,
    );
    const state = getDirState(path, false);
    expect(state.listing?.map((e) => e.name)).toEqual(["a"]);
    expect(state.hasMore).toBe(true);
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
  });

  it("超过上限时抛明确错误，不返回部分列表冒充全选", async () => {
    const path = "D:\\too-many";
    bridgeMocks.fsListDir.mockResolvedValue(listing(path, ["a", "b", "c", "d"], false, 4));
    await expect(loadAllDir(path, false, { maxEntries: 3 })).rejects.toBeInstanceOf(
      DirLoadLimitError,
    );
  });

  it("目录读取失败向上抛错并保留错误态，不返回空全选", async () => {
    const path = "D:\\read-fail";
    bridgeMocks.fsListDir.mockRejectedValue(new Error("access denied"));
    await expect(loadAllDir(path, false)).rejects.toThrow("access denied");
    expect(getDirState(path, false).error).toBe("access denied");
    expect(getDirState(path, false).listing).toBeNull();
  });
});

/** 等微任务/一次宏任务，让 promise 链（then/catch/finally）全部走完。 */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 先落地一页有 hasMore 的列表，作为后续竞态测试的基线。 */
async function seedFirstPage(path: string, hasMore = true, nextOffset = 1): Promise<void> {
  loadDir(path, false);
  pending.shift()!.resolve(listing(path, ["seed"], hasMore, nextOffset));
  await vi.waitFor(() => expect(getDirState(path, false).listing).not.toBeNull());
}

describe("请求进行期间的状态裁决（2026-12-01 专项）", () => {
  it("A 在途时 B 强制刷新，A 先返回不得清掉 B 的 loading/inflight，loadMore 不发第三个请求", async () => {
    const path = "D:\\race-inflight";
    await seedFirstPage(path);

    loadDir(path, false, true); // A
    loadDir(path, false, true); // B
    expect(pending).toHaveLength(2);

    // A 先返回：列表与加载态都必须仍属于 B。
    pending[0].resolve(listing(path, ["stale-a"], true, 2));
    await flush();
    const state = getDirState(path, false);
    expect(state.loading).toBe(true);
    expect(state.listing?.map((e) => e.name)).toEqual(["seed"]);

    // B 仍在途：不允许再发起分页请求。
    const calls = bridgeMocks.fsListDir.mock.calls.length;
    loadMore(path, false);
    await flush();
    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(calls);

    // B 完成才更新列表并结束 loading。
    pending[1].resolve(listing(path, ["fresh-b"], false));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));
    expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["fresh-b"]);
  });

  it("旧 loadMore 晚于新 refresh 返回，不清除新 refresh 的 loading 与列表", async () => {
    const path = "D:\\race-loadmore-refresh";
    await seedFirstPage(path, true, 1);

    loadMore(path, false); // 旧分页请求
    expect(pending).toHaveLength(1);
    loadDir(path, false, true); // 新刷新
    expect(pending).toHaveLength(2);

    // 旧分页先回：既不能追加条目，也不能清 loading。
    pending[0].resolve(listing(path, ["stale-page"], true, 2));
    await flush();
    const state = getDirState(path, false);
    expect(state.loading).toBe(true);
    expect(state.listing?.map((e) => e.name)).toEqual(["seed"]);

    pending[1].resolve(listing(path, ["fresh"], false));
    await vi.waitFor(() => expect(state.loading).toBe(false));
    expect(state.listing?.map((e) => e.name)).toEqual(["fresh"]);
  });

  it("连续多次强制刷新只由最新请求决定最终状态", async () => {
    const path = "D:\\race-many-force";
    await seedFirstPage(path);

    loadDir(path, false, true); // 旧 1
    loadDir(path, false, true); // 旧 2
    loadDir(path, false, true); // 最新
    expect(pending).toHaveLength(3);

    // 中间请求先回：被序号丢弃。
    pending[1].resolve(listing(path, ["middle"], false));
    await flush();
    expect(getDirState(path, false).loading).toBe(true);
    expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["seed"]);

    // 最新请求落地。
    pending[2].resolve(listing(path, ["latest"], false));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));
    expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["latest"]);

    // 最早请求最后回来：不得覆盖，也不得重新打开 loading。
    pending[0].resolve(listing(path, ["oldest"], true, 9));
    await flush();
    expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["latest"]);
    expect(getDirState(path, false).loading).toBe(false);
  });

  it("强制刷新失败保留已有列表，只写错误（不清空、不进入空目录）", async () => {
    const path = "D:\\force-refresh-fail";
    await seedFirstPage(path);

    loadDir(path, false, true);
    pending[0].reject(new Error("磁盘暂时不可用"));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));

    const state = getDirState(path, false);
    expect(state.listing?.map((e) => e.name)).toEqual(["seed"]);
    expect(state.error).toContain("磁盘暂时不可用");
    expect(state.hasMore).toBe(true);
  });

  it("loadMore 同步进入 loading 并通知订阅者，失败保留已加载条目", async () => {
    const path = "D:\\loadmore-sync";
    await seedFirstPage(path, true, 1);

    const loadingSeen: boolean[] = [];
    const unsub = subscribeDir(path, false, (state) => loadingSeen.push(state.loading));
    loadMore(path, false);
    // 请求发出前（同步阶段）就应可观察：UI 的加载态不依赖响应回包。
    expect(getDirState(path, false).loading).toBe(true);
    expect(loadingSeen).toContain(true);

    pending[0].reject(new Error("access denied"));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));

    const state = getDirState(path, false);
    expect(state.listing?.map((e) => e.name)).toEqual(["seed"]);
    expect(state.error).toContain("access denied");
    unsub();
  });

  it("ensureDir 在 TTL 内复用已加载分页，不重新请求第一页", async () => {
    const path = "D:\\ensure-reuse";
    loadDir(path, false);
    pending.shift()!.resolve(listing(path, ["a"], true, 1));
    await vi.waitFor(() => expect(getDirState(path, false).listing?.length).toBe(1));
    loadMore(path, false);
    pending.shift()!.resolve(listing(path, ["b"], false, 2));
    await vi.waitFor(() => expect(getDirState(path, false).listing?.length).toBe(2));

    const calls = bridgeMocks.fsListDir.mock.calls.length;
    ensureDir(path, false);
    await flush();
    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(calls);
    expect(getDirState(path, false).listing?.map((e) => e.name)).toEqual(["a", "b"]);
  });

  it("达到前端安全上限后停止翻页、保留已加载条目并给出明确错误码", async () => {
    const path = "D:\\load-limit";
    await seedFirstPage(path, true, 2);

    // 上限注入为 2：本页 2 条只接收 1 条，其余不静默丢弃而是停止并提示。
    loadMore(path, false, 2);
    pending[0].resolve(listing(path, ["b", "c"], true, 4));
    await vi.waitFor(() => expect(getDirState(path, false).loading).toBe(false));

    const state = getDirState(path, false);
    expect(state.listing?.map((e) => e.name)).toEqual(["seed", "b"]);
    expect(state.limitReached).toBe(true);
    expect(state.error).toBe(DIR_LOAD_LIMIT);
    expect(state.hasMore).toBe(true);

    const calls = bridgeMocks.fsListDir.mock.calls.length;
    loadMore(path, false, 2);
    await flush();
    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(calls);
  });
});
