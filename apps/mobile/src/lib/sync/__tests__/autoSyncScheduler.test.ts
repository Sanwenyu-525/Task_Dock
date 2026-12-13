// 前台自动同步调度器的定时器生命周期（fake timer）。
//
// 覆盖用户明确要求的 7 个行为：
// 1. 失败后创建重试计时；
// 2. 退避时间到期真正触发一次请求（不是只写 next_attempt_at）；
// 3. 退后台取消待执行计时；
// 4. 回到前台按持久化的 next_attempt_at 重新排；
// 5. 关闭自动同步后取消；
// 6. 成功后清除失败计数与 next_attempt_at；
// 7. 多次前台/后台切换不产生多个计时器（到期只触发一次）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let kv: typeof import("../../../db/kv");
/** 依次决定每次 syncNow 成功/失败；用队列而不是 mockResolvedValueOnce，避免残留实现干扰。 */
let syncSteps: Array<"ok" | "fail"> = [];
const syncCalls: number[] = [];
/** 待发送 outbox 条数：回到前台时据此判断是否补一次同步 */
let pendingOps = 0;
/** 让 syncNow 在虚拟时间里挂起指定毫秒：用于验证「请求在途时退后台」 */
let syncDelayMs = 0;

vi.mock("../../../db/attachments", () => ({
  countAttachmentsForTransfer: vi.fn(async () => 0),
}));

vi.mock("../../../db/sync", () => ({
  countPendingSyncOps: vi.fn(async () => pendingOps),
  countSyncConflicts: vi.fn(async () => 0),
  loadSyncResult: vi.fn(async () => null),
  saveSyncCursor: vi.fn(async () => undefined),
}));

vi.mock("../engine", () => ({
  isSyncing: vi.fn(() => false),
  syncNow: vi.fn(async () => {
    syncCalls.push(Date.now());
    if (syncDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, syncDelayMs));
    }
    const step = syncSteps.shift() ?? "ok";
    if (step === "fail") throw new Error("网络中断");
    return { applied: 1, pushed: 0 };
  }),
}));

vi.mock("../connectionState", () => ({
  isLegacyConnection: vi.fn(() => false),
}));

vi.mock("../../net/network", () => ({
  probeNetworkMetering: vi.fn(() => "unmetered"),
}));

vi.mock("../localChange", () => ({
  subscribeLocalChange: vi.fn(() => () => undefined),
}));

async function pair(instanceId: string) {
  const { saveConnection } = await import("../../../db/syncConnection");
  await saveConnection({
    token: "a".repeat(64),
    meta: {
      instanceId, host: "192.0.2.1", port: 47899, baseUrl: "https://192.0.2.1:47899",
      serverName: "desktop", deviceId: "device", platform: "android", fingerprint: "",
      tlsFingerprint: "a".repeat(64), pairedAt: "2026-12-12T00:00:00Z",
    },
  });
}

async function loadModule() {
  const { openDatabase } = await import("../../../db/database");
  await openDatabase();
  kv = await import("../../../db/kv");
  await pair("A");
  return import("../autoSync");
}

afterEach(async () => {
  const { closeDatabase } = await import("../../../db/database");
  await closeDatabase();
  vi.useRealTimers();
});

describe("autoSync 前台重试定时器", () => {
  beforeEach(() => {
    syncSteps = [];
    syncCalls.length = 0;
    pendingOps = 0;
    syncDelayMs = 0;
    // 每个用例拿到全新的模块实例：调度器持有 foreground / 待补标记等模块级状态，
    // 共享实例会让「前一个用例退过后台」污染下一个用例。
    vi.resetModules();
    vi.useFakeTimers();
  });

  it("失败后按 30s 退避创建计时，到期真正再发一次请求", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail", "fail"];

    await mod.runAutoSync("foreground");
    expect(syncCalls.length).toBe(1);
    expect(await kv.getSetting("sync.auto.failures")).toBe("1");
    const next = Number(await kv.getSetting("sync.auto.next_attempt_at"));
    expect(next).toBeGreaterThan(Date.now());

    // 到期前不触发
    await vi.advanceTimersByTimeAsync(29_000);
    expect(syncCalls.length).toBe(1);

    // 到期后触发第二次请求，并进入第二档退避
    await vi.advanceTimersByTimeAsync(1_500);
    expect(syncCalls.length).toBe(2);
    expect(await kv.getSetting("sync.auto.failures")).toBe("2");

    mod.cancelAutoSync();
  });

  it("退避期间新增编辑不会取消原本到期的重试", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail", "ok"];
    await mod.runAutoSync("foreground");
    await vi.advanceTimersByTimeAsync(1_000);
    pendingOps = 1;
    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(28_999);
    expect(syncCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(syncCalls).toHaveLength(2);
    expect(await kv.getSetting("sync.auto.next_attempt_at")).toBe("0");
  });

  it.each(["ok", "fail"] as const)("换配后旧请求 %s 不写状态、不广播、不再重试", async (step) => {
    const mod = await loadModule();
    const completed = vi.fn();
    mod.subscribeSyncCompleted(completed);
    mod.setAutoSyncForeground(true);
    syncSteps = [step];
    syncDelayMs = 5_000;
    const old = mod.runAutoSync("foreground");
    await vi.advanceTimersByTimeAsync(10);
    expect(syncCalls).toHaveLength(1);
    await pair("B");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await old).toMatchObject({ ran: false, reason: "cancelled" });
    expect(completed).not.toHaveBeenCalled();
    expect(await kv.getSetting("sync.auto.last_success_at")).toBeNull();
    expect(await kv.getSetting("sync.auto.next_attempt_at")).toBeNull();
    expect(await kv.getSetting("sync.auto.failures")).toBeNull();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(syncCalls).toHaveLength(1);
  });

  it("新配对可以单独触发，旧轮次收尾不能清掉新轮次的单飞", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncDelayMs = 5_000;
    const old = mod.runAutoSync("foreground");
    await vi.advanceTimersByTimeAsync(2_000);
    await pair("B");
    const current = mod.runAutoSync("foreground");
    await vi.advanceTimersByTimeAsync(3_100);
    await old;
    const shared = mod.runAutoSync("foreground");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await current).toMatchObject({ ran: true, reason: "ok" });
    expect(await shared).toEqual(await current);
    expect(syncCalls).toHaveLength(2);
  });

  it.each(["local_change", "retry"] as const)("旧配对排定的 %s 不触发新配对", async (reason) => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    if (reason === "retry") {
      syncSteps = ["fail"];
      await mod.runAutoSync("foreground");
    } else {
      mod.requestAutoSync(reason);
      await vi.advanceTimersByTimeAsync(1);
    }
    const calls = syncCalls.length;
    await pair("B");
    await vi.advanceTimersByTimeAsync(31_000);
    expect(syncCalls).toHaveLength(calls);
  });

  it.each(["ok", "fail"] as const)("前台恢复后不继承旧配对的 %s 节流或退避", async (step) => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = [step];
    await mod.runAutoSync("foreground");
    mod.setAutoSyncForeground(false);
    const stored = await kv.getSetting("sync.auto.next_attempt_at");
    await pair("B");
    await pair("A");
    expect(mod.getCachedSyncStatus()).toBeNull();
    const listener = vi.fn();
    mod.subscribeSyncStatus(listener);
    expect(listener).not.toHaveBeenCalled();
    expect(await kv.getSetting("sync.auto.next_attempt_at")).toBe(stored);
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(syncCalls).toHaveLength(1);
    expect(await mod.loadSyncStatus()).toMatchObject({ lastSuccessAt: 0, lastAutoNote: null });
    await expect(mod.runAutoSync("foreground")).resolves.toMatchObject({ ran: true, reason: "ok" });
    expect(syncCalls).toHaveLength(2);
  });

  it("旧版无归属的计时仍生效，实际重试后写入当前归属", async () => {
    const mod = await loadModule();
    await kv.setSetting("sync.auto.next_attempt_at", String(Date.now() + 10_000));
    await kv.setSetting("sync.auto.failures", "1");
    syncSteps = ["fail"];
    mod.setAutoSyncForeground(true);
    await expect(mod.runAutoSync("foreground")).resolves.toMatchObject({ reason: "backoff" });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(await kv.getSetting("sync.auto.failures")).toBe("2");
    const { loadConnection } = await import("../../../db/syncConnection");
    expect(await kv.getSetting("sync.auto.pairing_id")).toBe((await loadConnection())?.pairingId);
  });

  it("退后台取消待执行计时，回前台按 next_attempt_at 重新排", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail"];
    await mod.runAutoSync("foreground");
    expect(syncCalls.length).toBe(1);

    // 退后台：计时被取消，到期也不会发请求
    mod.setAutoSyncForeground(false);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(syncCalls.length).toBe(1);

    // 回前台：退避已过期 → 立即请求；请求本身仍受 8s 防抖约束
    syncSteps = ["ok"];
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls.length).toBe(2);
  });

  it("关闭自动同步后取消计时", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail"];
    await mod.runAutoSync("foreground");
    expect(syncCalls.length).toBe(1);

    await mod.saveAutoSyncSettings({ enabled: false });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(syncCalls.length).toBe(1);
  });

  it("成功后清除失败计数与下次尝试时间，不再重试", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail", "ok"];
    await mod.runAutoSync("foreground");
    expect(await kv.getSetting("sync.auto.failures")).toBe("1");

    await vi.advanceTimersByTimeAsync(31_000);
    expect(syncCalls.length).toBe(2);
    expect(await kv.getSetting("sync.auto.failures")).toBe("0");
    expect(await kv.getSetting("sync.auto.next_attempt_at")).toBe("0");

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(syncCalls.length).toBe(2);
  });

  it("多次前台/后台切换不会叠加计时器（到期只触发一次）", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail", "ok"];
    await mod.runAutoSync("foreground");

    for (let index = 0; index < 3; index += 1) {
      mod.setAutoSyncForeground(false);
      mod.setAutoSyncForeground(true);
    }
    await vi.advanceTimersByTimeAsync(31_000);
    // 首次失败 1 次 + 到期重试 1 次 = 2；若计时器叠加会多于 2
    expect(syncCalls.length).toBe(2);
  });
});

// 任务 B 的边界用例：后台绝不发请求，前台绝不因为取消计时器而漏掉待同步数据。
describe("autoSync 前后台边界", () => {
  beforeEach(() => {
    syncSteps = [];
    syncCalls.length = 0;
    pendingOps = 0;
    syncDelayMs = 0;
    vi.resetModules();
    vi.useFakeTimers();
  });

  it("保存数据后 8 秒内进入后台：防抖被取消，回前台补同步", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    pendingOps = 1;
    mod.requestAutoSync("local_change");

    // 3 秒后切后台：8 秒防抖计时必须一起取消
    await vi.advanceTimersByTimeAsync(3_000);
    mod.setAutoSyncForeground(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncCalls.length).toBe(0);

    syncSteps = ["ok"];
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls.length).toBe(1);
  });

  it("后台期间产生本地变更：只记录待同步，回前台补一次", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    mod.setAutoSyncForeground(false);
    pendingOps = 0;

    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(syncCalls.length).toBe(0);

    syncSteps = ["ok"];
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls.length).toBe(1);
  });

  it("后台期间 retry 到期不发请求，回前台按持久化退避补一次", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail"];
    await mod.runAutoSync("foreground");
    expect(syncCalls.length).toBe(1);

    mod.setAutoSyncForeground(false);
    // 退避早已到期，但后台没有任何计时器
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(syncCalls.length).toBe(1);

    syncSteps = ["ok"];
    mod.setAutoSyncForeground(true);
    // 退避已过：直接请求，不再等 8 秒防抖
    await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls.length).toBe(2);
  });

  it("冷启动后已有 pending outbox：前台检查自动补一次", async () => {
    pendingOps = 3;
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls.length).toBe(1);
  });

  it("自动同步关闭时发生数据修改：不排任何请求", async () => {
    const mod = await loadModule();
    await kv.setSetting("sync.auto.enabled", "0");
    mod.setAutoSyncForeground(true);
    pendingOps = 2;
    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(syncCalls.length).toBe(0);
  });

  it("同一批多个本地写入只产生一次请求", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    pendingOps = 4;
    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(1_000);
    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(1_000);
    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(1_000);

    syncSteps = ["ok"];
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls.length).toBe(1);
  });

  it("网络请求尚未完成时再次触发：复用同一个在途请求", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    pendingOps = 1;
    syncSteps = ["ok"];
    syncDelayMs = 5_000;

    const first = mod.runAutoSync("foreground");
    await vi.advanceTimersByTimeAsync(10);
    expect(syncCalls.length).toBe(1);
    // 第二个触发在途：不得再发一个请求
    const second = mod.runAutoSync("foreground");
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all([first, second]);
    expect(syncCalls.length).toBe(1);
  });

  it("请求在途时退后台：请求照常完成，但不会再排新的重试", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail"];
    syncDelayMs = 5_000;

    const inflight = mod.runAutoSync("foreground");
    // 判定已完成、请求已发出（syncCalls=1），此时用户切到后台
    await vi.advanceTimersByTimeAsync(10);
    expect(syncCalls.length).toBe(1);
    mod.setAutoSyncForeground(false);

    await vi.advanceTimersByTimeAsync(5_100);
    await inflight;
    expect(await kv.getSetting("sync.auto.failures")).toBe("1");

    // 后台不允许排重试计时：10 分钟过去也不能出现第二个请求
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(syncCalls.length).toBe(1);
  });
});
