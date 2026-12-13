//! 缩略图版本缓存与队列边界（2026-12-01 专项）：
//! 同路径不同 mtime/size 换键、乱序返回不覆盖、显式失效、队列满载不悬挂。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({ fsThumbnail: vi.fn() }));

vi.mock("../../../lib/bridge", () => bridgeMocks);

import {
  __resetThumbnailCache,
  invalidateThumbnail,
  invalidateThumbnailDir,
  peekThumbnail,
  requestThumbnail,
} from "./thumbnails";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  __resetThumbnailCache();
  bridgeMocks.fsThumbnail.mockReset();
});

afterEach(() => {
  __resetThumbnailCache();
  vi.restoreAllMocks();
});

describe("缩略图版本缓存键", () => {
  it("同路径不同 mtime 不共享缓存，并各自发起请求", async () => {
    bridgeMocks.fsThumbnail
      .mockResolvedValueOnce("data:v1")
      .mockResolvedValueOnce("data:v2");
    const seen: Array<string | null> = [];

    requestThumbnail("D:\\a.png", 120, (url) => seen.push(url), { modifiedMs: 1, size: 10 });
    requestThumbnail("D:\\a.png", 120, (url) => seen.push(url), { modifiedMs: 2, size: 10 });
    await flush();

    expect(seen).toEqual(["data:v1", "data:v2"]);
    expect(peekThumbnail("D:\\a.png", 120, { modifiedMs: 1, size: 10 })).toBe("data:v1");
    expect(peekThumbnail("D:\\a.png", 120, { modifiedMs: 2, size: 10 })).toBe("data:v2");
    expect(bridgeMocks.fsThumbnail).toHaveBeenCalledTimes(2);
  });

  it("同路径不同 size 同样换键（内容替换但 mtime 精度不足时仍能失效）", async () => {
    bridgeMocks.fsThumbnail
      .mockResolvedValueOnce("data:small")
      .mockResolvedValueOnce("data:large");
    requestThumbnail("D:\\b.png", 120, () => {}, { modifiedMs: 5, size: 1 });
    requestThumbnail("D:\\b.png", 120, () => {}, { modifiedMs: 5, size: 2 });
    await flush();

    expect(peekThumbnail("D:\\b.png", 120, { modifiedMs: 5, size: 1 })).toBe("data:small");
    expect(peekThumbnail("D:\\b.png", 120, { modifiedMs: 5, size: 2 })).toBe("data:large");
  });

  it("同路径新旧请求乱序：旧请求被取消后结果不回调，新版本缓存不受影响", async () => {
    const older = deferred<string | null>();
    const newer = deferred<string | null>();
    bridgeMocks.fsThumbnail
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const seenOld: Array<string | null> = [];
    const seenNew: Array<string | null> = [];

    const cancelOld = requestThumbnail("D:\\c.png", 120, (url) => seenOld.push(url), {
      modifiedMs: 1,
      size: 10,
    });
    requestThumbnail("D:\\c.png", 120, (url) => seenNew.push(url), {
      modifiedMs: 2,
      size: 10,
    });

    newer.resolve("data:new");
    await flush();
    expect(seenNew).toEqual(["data:new"]);

    // 版本切换后旧请求被取消：迟到结果不得回调到卡片。
    cancelOld();
    older.resolve("data:old");
    await flush();
    expect(seenOld).toEqual([]);
    expect(peekThumbnail("D:\\c.png", 120, { modifiedMs: 2, size: 10 })).toBe("data:new");
  });

  it("连续解码失败后，缓存仍淘汰最早的失败结果", async () => {
    bridgeMocks.fsThumbnail.mockRejectedValue(new Error("decode failed"));
    const paths = Array.from({ length: 301 }, (_, i) => "D:\\broken\\image-" + i + ".png");
    for (const path of paths) requestThumbnail(path, 120, () => {});
    await flush();
    expect(bridgeMocks.fsThumbnail).toHaveBeenCalledTimes(301);
    expect(peekThumbnail(paths[0], 120)).toBeUndefined();
    expect(peekThumbnail(paths[300], 120)).toBeNull();
  });

  it("缓存命中不再发起 IPC", async () => {
    bridgeMocks.fsThumbnail.mockResolvedValue("data:cached");
    const first: Array<string | null> = [];
    requestThumbnail("D:\\d.png", 120, (url) => first.push(url), { modifiedMs: 1, size: 1 });
    await flush();

    const second: Array<string | null> = [];
    requestThumbnail("D:\\d.png", 120, (url) => second.push(url), { modifiedMs: 1, size: 1 });
    expect(second).toEqual(["data:cached"]);
    expect(bridgeMocks.fsThumbnail).toHaveBeenCalledTimes(1);
  });
});

describe("缩略图显式失效", () => {
  it("文件被移动/删除后可失效单文件缓存；在途旧请求不得回写", async () => {
    bridgeMocks.fsThumbnail.mockResolvedValue("data:old");
    requestThumbnail("D:\\dir\\e.png", 120, () => {}, { modifiedMs: 1, size: 1 });
    await flush();
    expect(peekThumbnail("D:\\dir\\e.png", 120, { modifiedMs: 1, size: 1 })).toBe("data:old");

    invalidateThumbnail("D:\\dir\\e.png");
    expect(peekThumbnail("D:\\dir\\e.png", 120, { modifiedMs: 1, size: 1 })).toBeUndefined();

    // 失效发生时仍在途的请求：即使返回也不得写回缓存。
    const inflight = deferred<string | null>();
    bridgeMocks.fsThumbnail.mockReturnValueOnce(inflight.promise);
    requestThumbnail("D:\\dir\\e.png", 120, () => {}, { modifiedMs: 1, size: 1 });
    invalidateThumbnail("D:\\dir\\e.png");
    inflight.resolve("data:late");
    await flush();
    expect(peekThumbnail("D:\\dir\\e.png", 120, { modifiedMs: 1, size: 1 })).toBeUndefined();
  });

  it("失效前的结果迟到时，不覆盖缓存也不推给仍挂载的卡片", async () => {
    const path = "D:\\dir\\refresh.png";
    const old = deferred<string | null>();
    const fresh = deferred<string | null>();
    bridgeMocks.fsThumbnail.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const oldView = vi.fn();
    const newView = vi.fn();

    requestThumbnail(path, 120, oldView);
    invalidateThumbnail(path);
    requestThumbnail(path, 120, newView);
    fresh.resolve("data:fresh");
    await flush();
    old.resolve("data:stale");
    await flush();

    expect(newView).toHaveBeenCalledWith("data:fresh");
    expect(oldView).not.toHaveBeenCalled();
    expect(peekThumbnail(path, 120)).toBe("data:fresh");
  });

  it("两个窗格同时请求同一有效版本，两个订阅均收到结果", async () => {
    const path = "D:\\dir\\common.png";
    bridgeMocks.fsThumbnail.mockResolvedValue("data:common");
    const firstView = vi.fn();
    const secondView = vi.fn();
    requestThumbnail(path, 120, firstView);
    requestThumbnail(path, 120, secondView);
    await flush();
    expect(firstView).toHaveBeenCalledWith("data:common");
    expect(secondView).toHaveBeenCalledWith("data:common");
  });

  it("目录失效覆盖子路径但不动兄弟目录", async () => {
    bridgeMocks.fsThumbnail.mockResolvedValue("data:x");
    requestThumbnail("D:\\work\\a.png", 120, () => {}, { modifiedMs: 1, size: 1 });
    requestThumbnail("D:\\work\\sub\\b.png", 120, () => {}, { modifiedMs: 1, size: 1 });
    requestThumbnail("D:\\workshop\\c.png", 120, () => {}, { modifiedMs: 1, size: 1 });
    await flush();

    invalidateThumbnailDir("D:\\work");
    expect(peekThumbnail("D:\\work\\a.png", 120, { modifiedMs: 1, size: 1 })).toBeUndefined();
    expect(peekThumbnail("D:\\work\\sub\\b.png", 120, { modifiedMs: 1, size: 1 })).toBeUndefined();
    // 前缀相似的兄弟目录不能被误删。
    expect(peekThumbnail("D:\\workshop\\c.png", 120, { modifiedMs: 1, size: 1 })).toBe("data:x");
  });
});

describe("缩略图队列满载", () => {
  it("超过队列容量时丢弃最旧未执行任务并回调 null，不写负缓存", async () => {
    const pendingRequests: Array<(value: string | null) => void> = [];
    bridgeMocks.fsThumbnail.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          pendingRequests.push(resolve);
        }),
    );
    const results: Array<string | null> = [];
    // 并发上限 3，其余入队；队列上限 500，多推 6 个必然触发丢弃。
    for (let index = 0; index < 509; index += 1) {
      requestThumbnail(`D:\\bulk\\${index}.png`, 120, (url) => results.push(url), {
        modifiedMs: 1,
        size: index,
      });
    }
    // 被丢弃的任务必须立刻得到 null 终态（不是永久等待）。
    expect(results.filter((value) => value === null).length).toBeGreaterThan(0);

    // 收尾：放走已在执行的 3 个请求，避免影响后续用例。
    for (const resolve of pendingRequests) resolve("data:done");
    await flush();
    __resetThumbnailCache();
  });
});
