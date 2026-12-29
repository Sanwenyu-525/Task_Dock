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
import type { SyncLastResult } from "../../../db/sync";

let kv: typeof import("../../../db/kv");
/** 依次决定每次 syncNow 成功/失败；用队列而不是 mockResolvedValueOnce，避免残留实现干扰。 */
let syncSteps: Array<"ok" | "fail" | "partial" | "unauthorized"> = [];
let lastSyncResult: SyncLastResult | null = null;
const syncCalls: number[] = [];
let externalRound: Promise<SyncLastResult> | null = null;
function holdExternalRound() {
  let finish!: (value: SyncLastResult) => void;
  externalRound = new Promise(resolve => { finish = resolve; });
  return () => {
    externalRound = null;
    lastSyncResult = {at:Date.now(),pulled:0,applied:0,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0,pullComplete:true};
    finish(lastSyncResult);
  };
}
/** 待发送 outbox 条数：回到前台时据此判断是否补一次同步 */
let pendingOps = 0;
let annotationSendable = 0;
let annotationReadbackPending = 0;
let annotationConflicts = 0;
let annotationKindBlocked=0;
let annotationVerified=true;
type TestKindCapability = "unknown"|"unsupported"|"supported";
let annotationKindCapability: TestKindCapability="unknown";
let protectedDrafts = 0;
let annotationAfter: Array<{sendable:number;readback:number;blockedKind?:number;kindCapability?:TestKindCapability}> = [];
/** 让 syncNow 在虚拟时间里挂起指定毫秒：用于验证「请求在途时退后台」 */
let syncDelayMs = 0;
let strictWifi = true;
let syncCursor="";
let cursorAfterSync:string|null=null;
let cursorAfterRounds:Array<string|null>=[];
let eventWaitImpl: (cursor:string,signal:AbortSignal)=>Promise<import("../novelEventWait").NovelChangeWaitOutcome> = async()=>"unsupported";
const eventWaitCalls:string[]=[];
let pendingWorkGate:Promise<void>|null=null;
let pendingWorkGateEntered=false;
let pendingSyncSubscriber:(()=>void)|null=null;

vi.mock("../../../db/attachments", () => ({
  countAttachmentsForTransfer: vi.fn(async () => 0),
}));

vi.mock("../../../db/sync", () => ({
  countPendingSyncOps: vi.fn(async () => pendingOps + annotationSendable),
  countPendingSyncWork: vi.fn(async () => {
    if(pendingWorkGate){pendingWorkGateEntered=true;await pendingWorkGate;}
    return {pendingOps:pendingOps+annotationSendable,annotationSendable,annotationReadbackPending,annotationVerified,annotationConflicts,annotationKindBlocked,annotationKindCapability,protectedDrafts};
  }),
  countSyncConflicts: vi.fn(async () => 0),
  loadSyncResult: vi.fn(async () => lastSyncResult),
  loadSyncCursor: vi.fn(async()=>syncCursor),
  saveSyncCursor: vi.fn(async () => undefined),
  // R14：syncConnection 配对切换时持住旧小说队列；调度器测试不涉及数据库。
  holdNovelScopeQueue: vi.fn(async () => undefined),
  resetNovelMirrorForDestination: vi.fn(async () => undefined),
  resetSyncState: vi.fn(async () => undefined),
}));

vi.mock("../engine", () => ({
  isSyncing: vi.fn(() => externalRound !== null),
  observeSyncRound: vi.fn(() => externalRound),
  syncNow: vi.fn(async () => {
    syncCalls.push(Date.now());
    if (syncDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, syncDelayMs));
    }
    const step = syncSteps.shift() ?? "ok";
    if (step === "fail") throw new Error("网络中断");
    if (step === "unauthorized") {
      const { connectionSignal, loadConnection } = await import("../../../db/syncConnection");
      const { reportSyncAuthInvalid } = await import("../linkState");
      await reportSyncAuthInvalid(connectionSignal(),(await loadConnection())!,"HTTP401");
      const { AppError } = await import("../../errors");
      throw new AppError("validation","HTTP401",undefined,"unauthorized");
    }
    const after=annotationAfter.shift();
    if(after){annotationSendable=after.sendable;annotationReadbackPending=after.readback;annotationKindBlocked=after.blockedKind??annotationKindBlocked;annotationKindCapability=after.kindCapability??annotationKindCapability;}
    if(cursorAfterRounds.length){const next=cursorAfterRounds.shift();if(next!=null)syncCursor=next;}
    else if(cursorAfterSync!==null){syncCursor=cursorAfterSync;cursorAfterSync=null;}
    lastSyncResult = {at:Date.now(),pulled:1,applied:1,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0,pullComplete:step!=="partial"};
    return lastSyncResult;
  }),
}));

vi.mock("../novelEventWait",()=>({waitForNovelChange:vi.fn(async(_connection:unknown,_token:string,cursor:string,signal:AbortSignal)=>{
  eventWaitCalls.push(cursor);return eventWaitImpl(cursor,signal);
})}));

// Keep the real connection predicates: the event wait must never start for
// an ineligible endpoint, even with a valid synthetic pairing.

vi.mock("../../net/network", () => ({
  probeNetworkMetering: vi.fn(() => "unmetered"),
  probeUnmeteredWifi: vi.fn(() => strictWifi),
}));

vi.mock("../localChange", () => ({
  subscribeLocalChange: vi.fn(() => () => undefined),
  subscribeLocalSyncPending: vi.fn((listener:()=>void) => {
    pendingSyncSubscriber=listener;
    return ()=>{if(pendingSyncSubscriber===listener)pendingSyncSubscriber=null;};
  }),
}));

async function pair(instanceId: string, host="192.0.2.1") {
  const { saveConnection } = await import("../../../db/syncConnection");
  await saveConnection({
    token: "a".repeat(64),
    meta: {
      instanceId, host, port: 47899, baseUrl: `https://${host}:47899`,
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
  externalRound = null;
  pendingSyncSubscriber = null;
  annotationConflicts = protectedDrafts = annotationKindBlocked = 0;
  annotationKindCapability="unknown";
  annotationVerified=true;
  cursorAfterRounds = [];
  const { closeDatabase } = await import("../../../db/database");
  await closeDatabase();
  vi.clearAllTimers();
  eventWaitCalls.length = 0;
  vi.useRealTimers();
});

describe("autoSync 前台重试定时器", () => {
  it("页限未确认终点不刷新完全同步时间/不虚增本机pending；后续前台触发仍可继续", async()=>{
    const mod=await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps=["ok","partial","ok"];
    const completed=vi.fn();
    const unsubscribe=mod.subscribeSyncCompleted(completed);
    try{
      expect(await mod.runAutoSync("foreground")).toMatchObject({ran:true,result:{pullComplete:true}});
      const fullAt=Number(await kv.getSetting("sync.auto.last_success_at"));
      expect(fullAt).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(1);
      pendingOps=1; // local write bypasses throttling; remote backlog can still cap.
      expect(await mod.runAutoSync("local_change")).toMatchObject({ran:true,result:{pullComplete:false}});
      pendingOps=0;
      expect(Number(await kv.getSetting("sync.auto.last_success_at"))).toBe(fullAt);
      expect(await mod.loadSyncStatus()).toMatchObject({phase:"pending",pendingOps:0,lastResult:{pullComplete:false},lastSuccessAt:fullAt});
      expect(completed).toHaveBeenCalledTimes(2);
      // No high-speed/indefinite continuation timer just because a round capped.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(syncCalls).toHaveLength(2);
      // Existing foreground opportunity (no new recurring timer) schedules exactly one debounced continuation.
      mod.setAutoSyncForeground(false);
      mod.setAutoSyncForeground(true);
      await vi.advanceTimersByTimeAsync(8_100);
      expect(syncCalls).toHaveLength(3);
      expect(Number(await kv.getSetting("sync.auto.last_success_at"))).toBeGreaterThan(fullAt);
      expect(await mod.loadSyncStatus()).toMatchObject({phase:"idle",pendingOps:0,lastResult:{pullComplete:true}});
      expect(completed).toHaveBeenCalledTimes(3);
      expect(await mod.runAutoSync("foreground")).toMatchObject({ran:false,reason:"too_soon"});
      expect(syncCalls).toHaveLength(3);
    } finally { unsubscribe(); }
  });

  beforeEach(() => {
    syncSteps = [];
    lastSyncResult = null;
    syncCalls.length = 0;
    pendingOps = 0;
    annotationSendable = annotationReadbackPending = 0;
    annotationAfter = [];
    syncDelayMs = 0;
    strictWifi = true;
    syncCursor="";cursorAfterSync=null;eventWaitImpl=async()=>"unsupported";eventWaitCalls.length=0;
    pendingWorkGate=null;pendingWorkGateEntered=false;
    // 每个用例拿到全新的模块实例：调度器持有 foreground / 待补标记等模块级状态，
    // 共享实例会让「前一个用例退过后台」污染下一个用例。
    vi.resetModules();
    vi.useFakeTimers();
  });

  it("a transport-only reading progress queue commit wakes foreground delivery without another UI event",async()=>{
    const mod=await loadModule();
    expect(pendingSyncSubscriber).not.toBeNull();
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(10);
    pendingOps=1;
    pendingSyncSubscriber!();pendingSyncSubscriber!();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(syncCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(101);
    expect(syncCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncCalls).toHaveLength(1);
  });

  it.each(["disabled", "background", "re-paired"] as const)("transport-only queue honors %s before debounce sends",async(boundary)=>{
    const mod=await loadModule();
    expect(pendingSyncSubscriber).not.toBeNull();
    mod.setAutoSyncForeground(true);await vi.advanceTimersByTimeAsync(10);
    pendingOps=1;pendingSyncSubscriber!();await vi.advanceTimersByTimeAsync(100);
    if(boundary==="disabled")await mod.saveAutoSyncSettings({enabled:false});
    else if(boundary==="background")mod.setAutoSyncForeground(false);
    else {await pair("B");pendingOps=0;}
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncCalls).toHaveLength(0);
    if(boundary==="background"){
      mod.setAutoSyncForeground(true);await vi.advanceTimersByTimeAsync(8_100);
      expect(syncCalls).toHaveLength(1);
    }
  });

  it("same-source slow pre-ACK status cannot overwrite a newer published queue state",async()=>{
    const mod=await loadModule();
    const db=await import("../../../db/sync");
    let release!:(value:Awaited<ReturnType<typeof db.countPendingSyncWork>>)=>void;
    const gate=new Promise<Awaited<ReturnType<typeof db.countPendingSyncWork>>>(resolve=>{release=resolve;});
    vi.mocked(db.countPendingSyncWork).mockReturnValueOnce(gate);
    const observed:Array<{pendingOps:number;annotationReadbackPending:number}>=[];
    const stop=mod.subscribeSyncStatus(snapshot=>observed.push(snapshot));
    try{
      const old=mod.loadSyncStatus();await vi.advanceTimersByTimeAsync(1);
      const current=await mod.loadSyncStatus();expect(current.pendingOps).toBe(0);
      const emissions=observed.length;
      release({pendingOps:1,annotationSendable:1,annotationReadbackPending:0,annotationVerified:true,annotationConflicts:0,annotationKindBlocked:0,annotationKindCapability:"unknown",protectedDrafts:0});
      expect(await old).toEqual(current);
      expect(observed).toHaveLength(emissions);
      expect(mod.getCachedSyncStatus()).toEqual(current);
    }finally{stop();}
  });

  it("persisted scoped annotation conflict/protected draft cannot appear completely idle",async()=>{
    const mod=await loadModule();annotationConflicts=2;protectedDrafts=1;
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"conflict",pendingOps:0,annotationConflictCount:2,protectedDrafts:1,queueCountsVerified:true});
    annotationConflicts=0;
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"pending",pendingOps:0,protectedDrafts:1});
    protectedDrafts=0;
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"idle",pendingOps:0,protectedDrafts:0});
  });

  it("annotation-only local change bypasses recent-success throttle; ACK readback never counted as sendable",async()=>{
    const mod=await loadModule();
    mod.setAutoSyncForeground(true);
    expect((await mod.runAutoSync("foreground")).ran).toBe(true);
    expect(await mod.runAutoSync("local_change")).toMatchObject({ran:false,reason:"too_soon"});
    annotationSendable=1;
    annotationAfter=[{sendable:0,readback:1}];
    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(2);
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"pending",pendingOps:0,annotationReadbackPending:1});
    mod.setAutoSyncForeground(false);
    mod.setAutoSyncForeground(true);
    annotationAfter=[{sendable:0,readback:0}];
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(3);
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"idle",pendingOps:0,annotationReadbackPending:0});
  });

  it("an unknown typed queue earns one capability probe; known old host keeps it local without spin or blocking ordinary queued work",async()=>{
    const mod=await loadModule();
    mod.setAutoSyncForeground(true);
    expect((await mod.runAutoSync("foreground")).ran).toBe(true);
    annotationKindBlocked=58;annotationKindCapability="unknown";
    annotationAfter=[{sendable:0,readback:0,blockedKind:58,kindCapability:"unsupported"}];
    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(2);
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"pending",pendingOps:0,annotationKindBlocked:58,annotationKindCapability:"unsupported"});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncCalls).toHaveLength(2);
    // Legacy annotation can still send after 58 typed records were parked.
    annotationSendable=1;
    annotationAfter=[{sendable:0,readback:0}];
    mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(3);
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"pending",pendingOps:0,annotationKindBlocked:58,annotationKindCapability:"unsupported"});
    await vi.advanceTimersByTimeAsync(10*60_000);
    expect(syncCalls).toHaveLength(3);
  });

  it("fresh successful typed support can drain actual progress within the existing annotation continuation budget",async()=>{
    const mod=await loadModule();
    annotationKindBlocked=101;annotationKindCapability="unsupported";
    annotationAfter=[{sendable:51,readback:0,blockedKind:0,kindCapability:"supported"},
      {sendable:1,readback:0},{sendable:0,readback:0}];
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(8_100*4);
    expect(syncCalls).toHaveLength(3);
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"idle",pendingOps:0,annotationKindBlocked:0,annotationKindCapability:"supported"});
  });

  it("cold foreground annotation backlog drains bounded progress-only continuation; unchanged stops",async()=>{
    const mod=await loadModule();
    annotationSendable=201;
    annotationAfter=[{sendable:151,readback:0},{sendable:101,readback:0},
      {sendable:51,readback:0},{sendable:1,readback:0},{sendable:1,readback:0}];
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(8_100*5);
    expect(syncCalls).toHaveLength(4); // initial + maximum three successful followups
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"pending",pendingOps:1});
    mod.setAutoSyncForeground(false);mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(8_100*3);
    expect(syncCalls).toHaveLength(5); // no actual decrease/old server, no endless timer
  });

  it("known valid annotation batches continue even when a separate corrupt row makes full queue verification false",async()=>{
    const mod=await loadModule();annotationVerified=false;annotationSendable=51;
    annotationAfter=[{sendable:1,readback:0},{sendable:0,readback:0}];
    mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(8_100*4);
    expect(syncCalls).toHaveLength(2);
    expect(await mod.loadSyncStatus()).toMatchObject({phase:"pending",pendingOps:0,annotationVerified:false});
  });

  it("partial/unknown result never starts a progress continuation timer",async()=>{
    const mod=await loadModule();
    mod.setAutoSyncForeground(true);
    // Let the independent empty foreground inspection finish before this
    // test's deliberate local-change opportunity; it must schedule no timer.
    await vi.advanceTimersByTimeAsync(1);
    expect(syncCalls).toHaveLength(0);
    annotationSendable=2;
    syncSteps=["partial"];
    annotationAfter=[{sendable:1,readback:0}];
    expect(await mod.runAutoSync("local_change")).toMatchObject({ran:true,result:{pullComplete:false}});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(syncCalls).toHaveLength(1);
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

  it("401 stops automatic retry timers, foreground and local-change attempts until new pairing",async()=>{
    const mod=await loadModule();
    mod.setAutoSyncForeground(true); pendingOps=1; syncSteps=["unauthorized","ok"];
    expect(await mod.runAutoSync("foreground")).toMatchObject({ran:true,reason:"auth_invalid"});
    expect(syncCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10*60_000);
    mod.requestAutoSync("local_change"); mod.setAutoSyncForeground(false); mod.setAutoSyncForeground(true);
    await vi.advanceTimersByTimeAsync(10*60_000);
    expect(await mod.runAutoSync("retry")).toMatchObject({ran:false,reason:"auth_invalid"});
    expect(syncCalls).toHaveLength(1);
    await pair("B");
    expect(await mod.runAutoSync("local_change")).toMatchObject({ran:true,reason:"ok"});
    expect(syncCalls).toHaveLength(2);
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
    lastSyncResult = null;
    syncCalls.length = 0;
    pendingOps = 0;
    annotationSendable = annotationReadbackPending = 0;
    annotationAfter = [];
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

  function idleWait(signal:AbortSignal):Promise<"idle"|"cancelled">{
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{signal.removeEventListener("abort",cancel);resolve("idle");},12_000);
      const cancel=()=>{clearTimeout(timer);resolve("cancelled");};
      signal.addEventListener("abort",cancel,{once:true});
    });
  }

  it("healthy held notifications do not run a 60s data query while desktop is unchanged",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");eventWaitImpl=(_cursor,signal)=>idleWait(signal);
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(0);expect(eventWaitCalls.length).toBeGreaterThan(1);
    mod.setNovelFreshnessActive(false);const count=eventWaitCalls.length;
    await vi.advanceTimersByTimeAsync(120_000);expect(eventWaitCalls).toHaveLength(count);
  });

  it("server notification pulls immediately using the durable cursor and then waits at the committed cursor",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");syncCursor="3";cursorAfterSync="9";
    eventWaitImpl=(cursor,signal)=>cursor==="3"?Promise.resolve("changed"):idleWait(signal);
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(100);expect(syncCalls).toHaveLength(1);expect(eventWaitCalls).toEqual(["3","9"]);
    await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(1);
    mod.setNovelFreshnessActive(false);
  });

  it.each(["already-covered", "after-last-pull"] as const)("hint joined older complete scheduler round: %s",async scenario=>{
    const mod=await loadModule();await pair("A","192.168.0.103");syncCursor="3";
    let releaseHint!:(value:"changed")=>void;
    eventWaitImpl=(cursor,signal)=>cursor==="3"?new Promise(resolve=>{releaseHint=resolve;}):idleWait(signal);
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(100);
    expect(eventWaitCalls).toEqual(["3"]);
    syncDelayMs=12_000;
    cursorAfterRounds=scenario==="already-covered"?["9"]:[null,"9"];
    const older=mod.runAutoSync("foreground");await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(1);
    // A CLI commit occurs while the old round is completing. In the second
    // scenario its final pull was before that commit; this hint is not covered.
    releaseHint("changed");await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(1);syncDelayMs=0;
    await vi.advanceTimersByTimeAsync(12_000);await older;
    expect(syncCalls).toHaveLength(scenario==="already-covered"?1:2);
    expect(eventWaitCalls).toEqual(["3","9"]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(syncCalls).toHaveLength(scenario==="already-covered"?1:2);
    mod.setNovelFreshnessActive(false);
  });

  it("an external round's live incomplete marker resumes the waiter on completion without fallback delay",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");syncCursor="3";
    eventWaitImpl=(_cursor,signal)=>idleWait(signal);
    mod.setAutoSyncForeground(true);await vi.advanceTimersByTimeAsync(10);
    const finish=holdExternalRound();
    lastSyncResult={at:Date.now(),pulled:0,applied:0,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0,pullComplete:false};
    mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(100);
    expect(eventWaitCalls).toEqual([]);expect(syncCalls).toHaveLength(0);
    syncCursor="9";finish();await vi.advanceTimersByTimeAsync(100);
    expect(eventWaitCalls).toEqual(["9"]);expect(syncCalls).toHaveLength(0);
    mod.setNovelFreshnessActive(false);
  });

  it("hint overlapping an external engine round waits and rechecks immediately if cursor is still old",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");syncCursor="3";
    let releaseHint!:(value:"changed")=>void;
    eventWaitImpl=(cursor,signal)=>cursor==="3"?new Promise(resolve=>{releaseHint=resolve;}):idleWait(signal);
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(100);
    const finish=holdExternalRound();releaseHint("changed");await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(0);
    cursorAfterRounds=["9"];finish();await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(1);expect(eventWaitCalls).toEqual(["3","9"]);
    await vi.advanceTimersByTimeAsync(20_000);expect(syncCalls).toHaveLength(1);
    mod.setNovelFreshnessActive(false);
  });

  it("re-pair aborts one held wait and a late old hint cannot trigger a new-sync request",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");
    let oldSignal:AbortSignal|undefined;let release!:(value:"changed")=>void;
    eventWaitImpl=(_cursor,signal)=>{oldSignal=signal;return new Promise(r=>{release=r;});};
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(100);
    expect(eventWaitCalls).toHaveLength(1);await pair("B","192.168.0.104");expect(oldSignal?.aborted).toBe(true);
    eventWaitImpl=(_cursor,signal)=>idleWait(signal);mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(100);
    expect(eventWaitCalls).toHaveLength(1);release("changed");await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(0);expect(eventWaitCalls).toHaveLength(2);mod.setNovelFreshnessActive(false);
  });

  it("no-progress change notifications back off instead of a hot sync loop",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");syncCursor="3";eventWaitImpl=async()=>"changed";
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(1);expect(eventWaitCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20_000);expect(syncCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);expect(syncCalls).toHaveLength(2);
    mod.setNovelFreshnessActive(false);
  });

  it("authenticated event authorization rejection records scoped revoke and never starts fallback",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");eventWaitImpl=async()=>"unauthorized";
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(0);expect(eventWaitCalls).toHaveLength(1);
    expect(await mod.runAutoSync("foreground")).toMatchObject({ran:false,reason:"auth_invalid"});
    mod.setNovelFreshnessActive(false);
  });

  it.each(["idle","changed"] as const)("healthy %s reconnect supersedes already-started fallback preflight",async hint=>{
    const mod=await loadModule();await pair("A","192.168.0.103");syncCursor="3";
    let releaseHint!:(value:"idle"|"changed")=>void;let calls=0;
    eventWaitImpl=(_cursor,signal)=>{calls++;
      if(calls===1)return Promise.resolve("unavailable");
      if(calls===2)return new Promise(resolve=>{releaseHint=resolve;});
      return idleWait(signal);
    };
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(30_100);expect(eventWaitCalls).toHaveLength(2);
    let releaseGate!:()=>void;pendingWorkGate=new Promise(resolve=>{releaseGate=resolve;});
    await vi.advanceTimersByTimeAsync(30_000);expect(pendingWorkGateEntered).toBe(true);expect(syncCalls).toHaveLength(0);
    if(hint==="changed")cursorAfterSync="9";releaseHint(hint);await vi.advanceTimersByTimeAsync(100);
    pendingWorkGate=null;releaseGate();await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(hint==="changed"?1:0);
    if(hint==="changed")expect(eventWaitCalls.at(-1)).toBe("9");
    await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(hint==="changed"?1:0);
    mod.setNovelFreshnessActive(false);
  });

  it("temporary event failure falls back, then healthy reconnect cancels fallback",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");
    eventWaitImpl=async()=>"rate_limited";mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(100);expect(eventWaitCalls).toHaveLength(1);
    eventWaitImpl=(_cursor,signal)=>idleWait(signal);await vi.advanceTimersByTimeAsync(120_000);
    expect(eventWaitCalls.length).toBeGreaterThan(1);expect(syncCalls).toHaveLength(0);mod.setNovelFreshnessActive(false);
  });

  it.each(["stay","leave"] as const)("legacy event host: re-entered lease survives old cancelled preflight only while still visible (%s)",async finalView=>{
    const mod=await loadModule();await pair("A","192.168.0.103");
    eventWaitImpl=async()=>"unsupported";
    mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(eventWaitCalls).toHaveLength(1);
    let release!:()=>void;pendingWorkGate=new Promise(resolve=>{release=resolve;});
    // Original fallback tick awaits DB; leaving the page invalidates its
    // lease, not the pairing. The replacement lease discovers the same
    // unsupported route and its own tick joins that old scheduler task.
    await vi.advanceTimersByTimeAsync(60_100);
    expect(pendingWorkGateEntered).toBe(true);expect(syncCalls).toHaveLength(0);
    mod.setNovelFreshnessActive(false);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(60_100);
    expect(eventWaitCalls).toHaveLength(2);expect(syncCalls).toHaveLength(0);
    if(finalView==="leave")mod.setNovelFreshnessActive(false);
    pendingWorkGate=null;release();await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(0); // cancellation is not an immediate retry
    await vi.advanceTimersByTimeAsync(59_000);expect(syncCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(syncCalls).toHaveLength(finalView==="stay"?1:0);
    mod.setNovelFreshnessActive(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(syncCalls).toHaveLength(finalView==="stay"?1:0);
  });

  it("visible novel catalog refreshes at 60s without weakening the ordinary five-minute throttle", async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");mod.setAutoSyncForeground(true);
    expect((await mod.runAutoSync("foreground")).ran).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(1);
    expect(await mod.runAutoSync("foreground")).toMatchObject({ran:false,reason:"too_soon"});
    mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(59_999);expect(syncCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);expect(syncCalls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(3);
    mod.setNovelFreshnessActive(false);await vi.advanceTimersByTimeAsync(180_000);expect(syncCalls).toHaveLength(3);
  });

  it("novel freshness stops in background or on re-pairing; same-signal foreground resumes once",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(30_000);mod.setAutoSyncForeground(false);
    await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(0);
    mod.setAutoSyncForeground(true);await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(1);
    await pair("B","192.168.0.104");await vi.advanceTimersByTimeAsync(180_000);expect(syncCalls).toHaveLength(1);
    mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(2);
  });

  it("periodic freshness fails closed for non-WiFi or public endpoint even with wifiOnly disabled",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");await mod.saveAutoSyncSettings({wifiOnly:false});
    strictWifi=false;mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(0);
    strictWifi=true;await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(1);
    mod.setNovelFreshnessActive(false);await pair("B","192.0.2.1");mod.setNovelFreshnessActive(true);
    await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(1);
  });

  it("disabling auto sync invalidates even the currently visible freshness lease",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    syncDelayMs=12_000;await vi.advanceTimersByTimeAsync(60_010);expect(syncCalls).toHaveLength(1);
    await mod.saveAutoSyncSettings({enabled:false});await vi.advanceTimersByTimeAsync(180_000);expect(syncCalls).toHaveLength(1);
    // The old authorized route is invalidated; explicit activation of a new
    // catalog opportunity is required and still observes the current setting.
    await mod.saveAutoSyncSettings({enabled:true});syncDelayMs=0;
    await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(1);
    mod.setNovelFreshnessActive(true);await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(2);
  });

  it("periodic failure persists backoff but leaving catalog does not create a global retry",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    syncSteps=["fail"];await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(1);
    expect(Number(await kv.getSetting("sync.auto.next_attempt_at"))).toBeGreaterThan(Date.now());
    mod.setNovelFreshnessActive(false);await vi.advanceTimersByTimeAsync(180_000);expect(syncCalls).toHaveLength(1);
  });

  it("long novel freshness round is single-flight and leaving while it runs prevents another tick",async()=>{
    const mod=await loadModule();await pair("A","192.168.0.103");mod.setAutoSyncForeground(true);mod.setNovelFreshnessActive(true);
    syncDelayMs=90_000;await vi.advanceTimersByTimeAsync(120_000);expect(syncCalls).toHaveLength(1);
    mod.setNovelFreshnessActive(false);await vi.advanceTimersByTimeAsync(180_000);expect(syncCalls).toHaveLength(1);
  });

  it.each(["foreground", "background then resume"] as const)(
    "a paired regular outbox write after the push snapshot gets one trailing opportunity: %s",
    async (when) => {
      const mod = await loadModule();
      mod.setAutoSyncForeground(true);
      syncDelayMs = 12_000;
      const first = mod.runAutoSync("foreground");
      await vi.advanceTimersByTimeAsync(10);
      expect(syncCalls).toHaveLength(1);
      if (when !== "foreground") mod.setAutoSyncForeground(false);
      pendingOps = 1; // eligible draft/progress; no annotation work
      mod.requestAutoSync("local_change");
      if (when !== "foreground") mod.setAutoSyncForeground(true);
      await vi.advanceTimersByTimeAsync(8_100);
      expect(syncCalls).toHaveLength(1); // debounce elapsed before original round finished
      await vi.advanceTimersByTimeAsync(4_000);
      await first;
      syncDelayMs = 0;
      await vi.advanceTimersByTimeAsync(8_100);
      expect(syncCalls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(syncCalls).toHaveLength(2); // unchanged queue alone cannot schedule more
    },
  );

  it.each(["manual still has pending", "manual consumed pending", "background", "disabled", "new connection"] as const)(
    "local save overlapping externally owned engine: %s", async (scenario) => {
      const mod = await loadModule();
      mod.setAutoSyncForeground(true);
      await vi.advanceTimersByTimeAsync(1);
      const finish = holdExternalRound();
      pendingOps = 1;
      mod.requestAutoSync("local_change");
      await vi.advanceTimersByTimeAsync(8_100);
      expect(syncCalls).toHaveLength(0); // no concurrent network round
      try {
        if (scenario === "manual consumed pending") pendingOps = 0;
        if (scenario === "background") mod.setAutoSyncForeground(false);
        if (scenario === "disabled") await mod.saveAutoSyncSettings({enabled:false});
        if (scenario === "new connection") { await pair("B"); pendingOps = 0; }
      } finally { finish(); }
      await vi.advanceTimersByTimeAsync(100);
      const expected = scenario === "manual still has pending" ? 1 : 0;
      expect(syncCalls).toHaveLength(expected);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(syncCalls).toHaveLength(expected); // bounded recheck, not polling
    },
  );

  it("an expired persisted retry overlapping external pull is checked once after it settles", async () => {
    const mod = await loadModule();
    mod.setAutoSyncForeground(true);
    syncSteps = ["fail", "ok"];
    expect(await mod.runAutoSync("foreground")).toMatchObject({ran:true,error:"网络中断"});
    const finish = holdExternalRound();
    await vi.advanceTimersByTimeAsync(30_100);
    expect(syncCalls).toHaveLength(1);
    finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(syncCalls).toHaveLength(2);
    expect(await kv.getSetting("sync.auto.next_attempt_at")).toBe("0");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncCalls).toHaveLength(2);
  });

  it("a new annotation after the send snapshot survives a local-change debounce consumed by the in-flight round", async () => {
    const mod=await loadModule();mod.setAutoSyncForeground(true);
    syncDelayMs=12_000;
    const first=mod.runAutoSync("foreground");
    await vi.advanceTimersByTimeAsync(10);expect(syncCalls).toHaveLength(1);
    // Simulate a write after this round captured zero sendable annotations,
    // while its late network/post-pull phase is still in flight.
    annotationSendable=1;mod.requestAutoSync("local_change");
    await vi.advanceTimersByTimeAsync(8_100);expect(syncCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4_000);await first;
    expect(syncCalls).toHaveLength(1);
    syncDelayMs=0;annotationAfter=[{sendable:0,readback:0}];
    await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(2);expect(await mod.loadSyncStatus()).toMatchObject({pendingOps:0,annotationReadbackPending:0});
  });

  it("a manual-after-save debounce cannot erase the earlier annotation write intent", async () => {
    const mod=await loadModule();mod.setAutoSyncForeground(true);syncDelayMs=12_000;
    const first=mod.runAutoSync("foreground");await vi.advanceTimersByTimeAsync(10);
    annotationSendable=1;mod.requestAutoSync("local_change");await vi.advanceTimersByTimeAsync(1_000);
    // CaptureScreen can issue this separate reason after its own successful save.
    mod.requestAutoSync("manual_after_save");await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(1);await vi.advanceTimersByTimeAsync(3_000);await first;
    syncDelayMs=0;annotationAfter=[{sendable:0,readback:0}];
    await vi.advanceTimersByTimeAsync(8_100);expect(syncCalls).toHaveLength(2);
    expect(await mod.loadSyncStatus()).toMatchObject({pendingOps:0,annotationReadbackPending:0});
  });

  it("trailing check does not schedule a second round when the first actually sent the annotation", async () => {
    const mod=await loadModule();mod.setAutoSyncForeground(true);syncDelayMs=12_000;
    const first=mod.runAutoSync("foreground");await vi.advanceTimersByTimeAsync(10);
    annotationSendable=1;mod.requestAutoSync("local_change");await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(1);annotationAfter=[{sendable:0,readback:0}];
    await vi.advanceTimersByTimeAsync(4_000);await first;
    await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(1);
    expect(await mod.loadSyncStatus()).toMatchObject({pendingOps:0,annotationReadbackPending:0});
  });

  it("same connection resume catches a background annotation when its foreground debounce overlaps a long round", async () => {
    const mod=await loadModule();mod.setAutoSyncForeground(true);syncDelayMs=12_000;
    const first=mod.runAutoSync("foreground");await vi.advanceTimersByTimeAsync(10);
    mod.setAutoSyncForeground(false);annotationSendable=1;mod.requestAutoSync("local_change");
    mod.setAutoSyncForeground(true);await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(1);await vi.advanceTimersByTimeAsync(4_000);await first;
    syncDelayMs=0;annotationAfter=[{sendable:0,readback:0}];
    await vi.advanceTimersByTimeAsync(8_100);expect(syncCalls).toHaveLength(2);
    expect(await mod.loadSyncStatus()).toMatchObject({pendingOps:0,annotationReadbackPending:0});
  });

  it.each(["background", "new connection"] as const)("trailing annotation intent does not cross %s", async (boundary) => {
    const mod=await loadModule();mod.setAutoSyncForeground(true);syncDelayMs=12_000;
    const first=mod.runAutoSync("foreground");await vi.advanceTimersByTimeAsync(10);expect(syncCalls).toHaveLength(1);
    annotationSendable=1;mod.requestAutoSync("local_change");await vi.advanceTimersByTimeAsync(8_100);
    expect(syncCalls).toHaveLength(1);
    if(boundary==="background")mod.setAutoSyncForeground(false);
    else {await pair("B");annotationSendable=0;}
    await vi.advanceTimersByTimeAsync(4_000);await first;
    await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(1);
  });

  it("trailing check does not spin on unchanged unsupported annotation work", async () => {
    const mod=await loadModule();mod.setAutoSyncForeground(true);syncDelayMs=12_000;
    const first=mod.runAutoSync("foreground");await vi.advanceTimersByTimeAsync(10);
    annotationSendable=1;mod.requestAutoSync("local_change");await vi.advanceTimersByTimeAsync(8_100);
    await vi.advanceTimersByTimeAsync(4_000);await first;
    syncDelayMs=0; // old/unsupported server returns success but cannot consume it
    await vi.advanceTimersByTimeAsync(8_100);expect(syncCalls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);expect(syncCalls).toHaveLength(2);expect(await mod.loadSyncStatus()).toMatchObject({pendingOps:1});
  });

  it("failed in-flight round keeps the existing backoff instead of a trailing retry", async () => {
    const mod=await loadModule();mod.setAutoSyncForeground(true);syncDelayMs=12_000;syncSteps=["fail"];
    const first=mod.runAutoSync("foreground");await vi.advanceTimersByTimeAsync(10);
    annotationSendable=1;mod.requestAutoSync("local_change");await vi.advanceTimersByTimeAsync(8_100);
    await vi.advanceTimersByTimeAsync(4_000);await first;
    expect(syncCalls).toHaveLength(1);syncDelayMs=0;annotationAfter=[{sendable:0,readback:0}];
    await vi.advanceTimersByTimeAsync(8_100);expect(syncCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(22_100);expect(syncCalls).toHaveLength(2);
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
