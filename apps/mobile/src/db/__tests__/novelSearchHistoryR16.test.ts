// R16 proposal: real isolated SQLite fixture. Pause only the result delivery of
// one real search-history SELECT, never a fake database or fake pairing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";
import { addNovelSearchHistory, clearNovelSearchHistory, getNovelSearchHistory, NOVEL_SEARCH_HISTORY_KEY } from "../novels";
import { connectionSignal, saveConnection } from "../syncConnection";

const A = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "A",
  deviceId: "dev-a", platform: "android", instanceId: "instance-a", fingerprint: "01234567",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-25T00:00:00Z",
};
const B = { ...A, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "d".repeat(64) };

async function pair(meta: typeof A) {
  await saveConnection({ token: "a".repeat(64), meta });
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

// Spy on both existing and independent SQLite handles through their shared
// test driver's prototype. SQL executes first; only delivery of its old result
// to the caller is suspended. All other SQL calls pass through untouched.
function pauseNextHistoryRead() {
  type Reader = { getFirstAsync(sql: string, params?: unknown[]): Promise<unknown> };
  const prototype = Object.getPrototypeOf(getDatabase()) as Reader;
  const real = prototype.getFirstAsync;
  const entered = deferred();
  const release = deferred();
  let armed = true;
  const spy = vi.spyOn(prototype, "getFirstAsync").mockImplementation(async function (
    this: Reader, sql: string, params?: unknown[],
  ) {
    const row = await real.call(this, sql, params);
    if (armed && params?.[0] === NOVEL_SEARCH_HISTORY_KEY) {
      armed = false;
      entered.resolve();
      await release.promise;
    }
    return row;
  });
  return { entered: entered.promise, release: release.resolve, restore: () => spy.mockRestore() };
}

async function nextTask(): Promise<void> {
  // The harness uses node:sqlite synchronously behind promise-shaped APIs.
  // Allow queued microtasks to drain, without waiting for a correctly serialized
  // mutation that is blocked behind the paused old read.
  await new Promise(resolve => setTimeout(resolve, 0));
}

beforeEach(async () => { await closeDatabase(); await openDatabase(); });
afterEach(async () => { vi.restoreAllMocks(); await closeDatabase(); });

describe("R16 搜索历史真实写入顺序及来源边界", () => {
  it("A 迟到的历史写入不能在 B 重配清空后复活旧词或覆盖 B 新词", async () => {
    await pair(A);
    await addNovelSearchHistory("A-seed");
    const source = connectionSignal();
    const barrier = pauseNextHistoryRead();
    const oldWrite = addNovelSearchHistory("A-delayed").then(
      value => ({ value }), error => ({ error }),
    );
    try {
      await barrier.entered;
      const newer = (async () => {
        await pair(B);
        await addNovelSearchHistory("B-current");
      })();
      try {
        expect(source.aborted).toBe(true);
        await nextTask();
      } finally {
        barrier.release();
        await Promise.all([oldWrite, newer]);
      }
      expect(await getNovelSearchHistory()).toEqual(["B-current"]);
      expect(await oldWrite).toMatchObject({ error: { kind: "validation", code: "cancelled" } });
    } finally {
      barrier.release();
      await oldWrite;
      barrier.restore();
    }
  });

  it("同源先记录、随后明确清空，不允许迟到的读改写复活历史", async () => {
    await pair(A);
    await addNovelSearchHistory("seed");
    const barrier = pauseNextHistoryRead();
    const pendingAdd = addNovelSearchHistory("late").then(value => ({ value }), error => ({ error }));
    try {
      await barrier.entered;
      const clearing = clearNovelSearchHistory();
      try { await nextTask(); } finally {
        barrier.release();
        await Promise.all([pendingAdd, clearing]);
      }
      expect(await pendingAdd).toMatchObject({ value: ["late", "seed"] });
      expect(await getNovelSearchHistory()).toEqual([]);
    } finally {
      barrier.release();
      await pendingAdd;
      barrier.restore();
    }
  });

  it("同源并发追加保留两条新记录以及原有记录，不能发生读取覆盖", async () => {
    await pair(A);
    await addNovelSearchHistory("seed");
    const opaque = '{"version":17,"unknown":[1,{"preserve":true}]}';
    await setSetting("novel.future-opaque-record", opaque);
    await Promise.all([addNovelSearchHistory("first"), addNovelSearchHistory("second")]);
    const history = await getNovelSearchHistory();
    expect(history).toHaveLength(3);
    expect(new Set(history)).toEqual(new Set(["seed", "first", "second"]));
    expect(await getSetting("novel.future-opaque-record")).toBe(opaque);
  });
});
