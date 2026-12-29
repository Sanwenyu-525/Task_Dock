// 故意让模拟传输忽略 abort 后继续应答，验证本地写入还会独立核对配对身份。
import * as SecureStore from "expo-secure-store";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { closeDatabase, getDatabase, openDatabase } from "../../../db/database";
import { setSetting } from "../../../db/kv";
import {
  buildPendingOps, countSyncConflicts, loadSyncCursor, loadSyncResult, resetSyncState, saveSyncCursor,
} from "../../../db/sync";
import {
  clearConnection, connectionSignal, loadConnection, readToken, saveConnection, touchConnection,
  unpairConnection,
} from "../../../db/syncConnection";
import { createTask, getTask } from "../../../db/tasks";
import type { FetchLike } from "../client";
import { AAD_PULL, AAD_PUSH, decryptEnvelope, deriveSyncKey, encryptEnvelope } from "../crypto";
import { isSyncing, syncNow } from "../engine";
import type { Op } from "../protocol";

vi.mock("../../../notifications/reminderEngine", () => ({
  rescheduleAllReminders: vi.fn(async () => undefined),
}));

const token = "a".repeat(64);
const meta = {
  baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "desktop",
  deviceId: "device", platform: "android", instanceId: "A", fingerprint: "12345678",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-12T00:00:00Z",
};
const pair = (instanceId: string) => saveConnection({ token, meta: { ...meta, instanceId } });
const cancelled = { kind: "validation", code: "cancelled" };

function delayedResponse(waitFor: "pull" | "ack" | "conflict" | "401" = "pull") {
  let started!: (signal?: AbortSignal) => void;
  const sent = new Promise<AbortSignal | undefined>((resolve) => { started = resolve; });
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const push = url.endsWith("/ops");
    calls.push(push ? "push" : "pull");
    if (push === (waitFor === "ack" || waitFor === "conflict")) {
      started(init.signal);
      await ready;
    }
    if (waitFor === "401") return { ok: false, status: 401, json: async () => ({}) };
    const key = await deriveSyncKey(token);
    if (push) {
      const { ops } = decryptEnvelope(key, AAD_PUSH, JSON.parse(init.body!)) as { ops: Op[] };
      const data = waitFor === "conflict"
        ? { ack: [], conflicts: [{ op_id: ops[0].op_id, reason: "record_missing", server_record: null }] }
        : { ack: ops.map((op) => op.op_id), conflicts: [] };
      return { ok: true, status: 200, json: async () => encryptEnvelope(key, AAD_PUSH, data) };
    }
    // Match desktop raw pagination: unchanged cursor on an exhausted page;
    // a rev already passed by since cannot be re-emitted on subsequent probes.
    const since = Number(new URL(url).searchParams.get("since") ?? "0");
    const changes = waitFor === "pull" && since < 101 ? [{
      entity: "task", id: "late", rev: 101, deleted: false, updated_at: 1, fields: { title: "旧桌面" },
    }] : [];
    return {
      ok: true, status: 200,
      json: async () => encryptEnvelope(key, AAD_PULL, { cursor: String(changes.at(-1)?.rev ?? since), changes }),
    };
  };
  return { fetchImpl, calls, sent, release };
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  await pair("A");
});

describe("同步结果归属", () => {
  it("新配对清游标失败时原子回滚元数据，清除已更换的令牌并停止旧请求", async () => {
    const original = await loadConnection();
    await saveSyncCursor("899");
    const request = delayedResponse();
    const old = syncNow(request);
    await request.sent;
    await getDatabase().execAsync(`
      CREATE TRIGGER reject_cursor BEFORE UPDATE ON kv WHEN NEW.key = 'sync.cursor.v1'
      BEGIN SELECT RAISE(ABORT, 'cursor failed'); END;`);
    await expect(pair("B")).rejects.toThrow("cursor failed");
    request.release();
    await expect(old).rejects.toMatchObject(cancelled);
    expect(await readToken()).toBeNull();
    expect(await loadSyncCursor()).toBe("899");
    expect(await loadConnection()).toEqual(original);
  });

  it.each(["换配", "解除", "同地址同时间重配", "A→B→A", "重配失败"])(
    "%s 后丢弃旧 pull，保留后来创建的本机任务",
    async (scenario) => {
      const request = delayedResponse();
      const old = syncNow(request);
      const signal = await request.sent;
      if (scenario === "解除") {
        await clearConnection();
        await resetSyncState();
      } else if (scenario === "重配失败") {
        const failure = vi.spyOn(SecureStore, "setItemAsync").mockRejectedValueOnce(new Error("不可用"));
        await expect(pair("B")).rejects.toThrow("不可用");
        failure.mockRestore();
      } else {
        if (scenario !== "同地址同时间重配") await pair("B");
        if (scenario !== "换配") await pair("A");
      }
      const task = await createTask({ title: "换配后新建" });
      request.release();
      await expect(old).rejects.toMatchObject(cancelled);
      expect(signal?.aborted).toBe(true);
      expect(request.calls).toEqual(["pull"]);
      expect(await getTask("late")).toBeNull();
      expect(await loadSyncCursor()).toBe("");
      expect(await loadSyncResult()).toBeNull();
      expect((await loadConnection())?.lastSeenAt).toBeFalsy();
      expect((await buildPendingOps()).map((item) => item.targetId)).toEqual([task.id]);
    },
  );

  it.each(["ack", "conflict"] as const)("旧 %s 不结算在途快照，不继续下一批", async (step) => {
    for (let i = 0; i < 51; i++) await createTask({ title: String(i) });
    const pending = await buildPendingOps();
    const request = delayedResponse(step);
    const old = syncNow(request);
    await request.sent;
    await pair("B");
    request.release();
    await expect(old).rejects.toMatchObject(cancelled);
    expect(request.calls).toEqual(["pull", "push"]);
    expect(await buildPendingOps()).toEqual(pending);
    expect(await countSyncConflicts()).toBe(0);
    expect(await loadSyncCursor()).toBe("");
    expect(await loadSyncResult()).toBeNull();
  });

  it("迟到的 401 不能覆盖新配对的结果，旧轮次结束不会解除新轮次的单飞", async () => {
    const first = delayedResponse("401");
    const old = syncNow(first);
    await first.sent;
    await pair("B");
    const syncingAfterSwitch = isSyncing();
    const next = delayedResponse();
    const current = syncNow(next);
    first.release();
    await expect(old).rejects.toMatchObject(cancelled);
    expect(syncingAfterSwitch).toBe(false);
    await next.sent;
    expect(await loadSyncResult()).toBeNull();
    expect(await (await import("../linkState")).hasSyncAuthInvalid(await loadConnection())).toBe(false);
    expect(isSyncing()).toBe(true);
    expect(syncNow(next)).toBe(current);
    next.release();
    expect(await current).toMatchObject({ applied: 1 });
    expect(await loadSyncResult()).toMatchObject({ applied: 1 });
    expect(isSyncing()).toBe(false);
  });

  it("即使当前进程未收到取消，连接代号已被改写也不能落地", async () => {
    const request = delayedResponse();
    const old = syncNow(request);
    await request.sent;
    await setSetting("sync.connection.v1", JSON.stringify({ ...meta, pairingId: "replacement" }));
    request.release();
    await expect(old).rejects.toMatchObject(cancelled);
    expect(await getTask("late")).toBeNull();
    expect(await loadSyncResult()).toBeNull();
  });

  it("旧连接的退避等待被中断，不再发送重试请求", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
      const old = expect(syncNow({ fetchImpl })).rejects.toMatchObject(cancelled);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await pair("B");
      await old;
      await vi.advanceTimersByTimeAsync(65_000);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(await loadSyncResult()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("同一连接探活不影响同步，重配仍按实例、授权和地址决定是否重置游标", async () => {
    const request = delayedResponse();
    const current = syncNow(request);
    await request.sent;
    await touchConnection("2026-12-12T00:01:00Z");
    request.release();
    expect(await current).toMatchObject({ applied: 1 });
    await pair("A");
    expect(await loadSyncCursor()).toBe("101");
    await saveConnection({ token, meta: { ...meta, deviceId: "replacement" } });
    expect(await loadSyncCursor()).toBe("");
    await saveSyncCursor("7");
    await saveConnection({ token, meta: { ...meta, deviceId: "replacement", baseUrl: "https://192.0.2.2:47822" } });
    expect(await loadSyncCursor()).toBe("");
  });
});

describe("显式解除配对", () => {
  it("旧确认框遇到同地址同时间的新配对时不删除连接，也不取消新请求", async () => {
    const original = (await loadConnection())!;
    await pair("A");
    const signal = connectionSignal();
    await saveSyncCursor("9");
    await expect(unpairConnection(original)).rejects.toMatchObject(cancelled);
    expect(signal.aborted).toBe(false);
    expect(await readToken()).toBe(token);
    expect((await loadConnection())?.pairingId).not.toBe(original.pairingId);
    expect(await loadSyncCursor()).toBe("9");
  });

  it("正常解除会清除连接、停止在途请求并完成既有同步状态清理", async () => {
    const original = (await loadConnection())!;
    const request = delayedResponse();
    const old = syncNow(request);
    await request.sent;
    await saveSyncCursor("9");
    const result = await unpairConnection(original);
    request.release();
    await expect(old).rejects.toMatchObject(cancelled);
    expect(result.reset).toBe(true);
    expect(result.signal.aborted).toBe(false);
    expect(await loadConnection()).toBeNull();
    expect(await readToken()).toBeNull();
    expect(await loadSyncCursor()).toBe("");
  });

  it("解除成功但同步清理失败，能单独报告失败且不会恢复凭据", async () => {
    await saveSyncCursor("9");
    await getDatabase().execAsync(`
      CREATE TRIGGER reject_reset BEFORE UPDATE ON kv WHEN NEW.key = 'sync.cursor.v1'
      BEGIN SELECT RAISE(ABORT, 'reset failed'); END;`);
    const result = await unpairConnection((await loadConnection())!);
    expect(result.reset).toBe(false);
    if (!result.reset) expect(String(result.error)).toContain("reset failed");
    expect(await loadConnection()).toBeNull();
    expect(await readToken()).toBeNull();
  });

  it.each([false, true])("令牌删除失败，只有本轮仍有效才报告原始错误（换配 %s）", async (replace) => {
    const original = (await loadConnection())!;
    await saveSyncCursor("9");
    let replacement: Promise<void> | undefined;
    const remove = vi.spyOn(SecureStore, "deleteItemAsync").mockImplementationOnce(async () => {
      if (replace) replacement = pair("B");
      throw new Error("delete failed");
    });
    try {
      const result = unpairConnection(original);
      if (replace) {
        await expect(result).rejects.toMatchObject(cancelled);
        await replacement;
        expect((await loadConnection())?.instanceId).toBe("B");
      } else {
        await expect(result).rejects.toThrow("delete failed");
        expect(await loadSyncCursor()).toBe("9");
      }
    } finally {
      remove.mockRestore();
    }
  });
});


it("authenticated sync 401 preserves queue and connection, persists scoped authorization failure and releases on new pair",async()=>{
  const { getLinkState, __resetLinkState, hydrateLinkState } = await import("../linkState");
  __resetLinkState(); await hydrateLinkState();
  await createTask({title:"unsent"});
  await saveSyncCursor("9");
  const before=await buildPendingOps(await loadConnection());
  const connection=await loadConnection();
  let requests=0;
  await expect(syncNow({fetchImpl:async()=>{requests++;return {ok:false,status:401,json:async()=>({})}}})).rejects.toMatchObject({kind:"validation",code:"unauthorized"});
  expect(requests).toBe(1);
  expect(await readToken()).toBe(token);
  expect(await loadConnection()).toEqual(connection);
  expect(await buildPendingOps(connection)).toEqual(before);
  expect(await loadSyncCursor()).toBe("9");
  expect(getLinkState().authorization).toBe("auth_invalid");
  expect(await loadSyncResult()).toMatchObject({pushed:0});
  __resetLinkState();await hydrateLinkState();
  expect(getLinkState().authorization).toBe("auth_invalid");
  await pair("B");
  __resetLinkState();await hydrateLinkState();
  expect(getLinkState().authorization).toBe("paired");
});

it("503 and disabled 403 never convert valid pairing into revoked authorization",async()=>{
  const { getLinkState, __resetLinkState, hydrateLinkState } = await import("../linkState");
  __resetLinkState();await hydrateLinkState();
  await expect(syncNow({fetchImpl:async()=>({ok:false,status:403,json:async()=>({})})})).rejects.toThrow("403");
  expect(getLinkState().authorization).toBe("paired");
  expect(await readToken()).toBe(token);
  // Restore-pending retry is exact same request and succeeds without re-pair.
  vi.useFakeTimers();
  try {
    let calls=0; const key=await deriveSyncKey(token);
    const pending=syncNow({fetchImpl:async()=> ++calls===1 ? {ok:false,status:503,json:async()=>({})} : {ok:true,status:200,json:async()=>encryptEnvelope(key,AAD_PULL,{cursor:"",changes:[]})}});
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(pending).resolves.toMatchObject({pullComplete:true});
    expect(calls).toBe(2);
    expect(getLinkState().authorization).toBe("paired");
  } finally {vi.useRealTimers()}
});


it("401 marker write failure halts automatic sync in memory and exposes durability failure without deleting queue",async()=>{
  const state=await import("../linkState");
  state.__resetLinkState();await state.hydrateLinkState();
  await createTask({title:"keep"});
  const conn=(await loadConnection())!;
  const before=await buildPendingOps(conn);
  await getDatabase().execAsync(`CREATE TRIGGER reject_auth BEFORE INSERT ON kv WHEN NEW.key='sync.link.auth.v1' BEGIN SELECT RAISE(ABORT,'broken disk'); END;`);
  await expect(syncNow({fetchImpl:async()=>({ok:false,status:401,json:async()=>({})})})).rejects.toMatchObject({code:"unauthorized"});
  expect(state.getLinkState()).toMatchObject({authorization:"auth_invalid",lastError:expect.stringContaining("保存失败")});
  expect(await state.hasSyncAuthInvalid(conn)).toBe(true);
  expect(await loadSyncResult()).toMatchObject({error:expect.stringContaining("保存失败")});
  expect(await readToken()).toBe(token);expect(await buildPendingOps(conn)).toEqual(before);
  await getDatabase().execAsync("DROP TRIGGER reject_auth");
  state.reportLinkOnline();
  await new Promise(r=>setTimeout(r,25));
  expect(state.getLinkState().authorization).toBe("paired");
  expect(await state.hasSyncAuthInvalid(conn)).toBe(false);
});

it("scoped revoke survives cold start and successful authenticated manual verification clears it",async()=>{
  const state=await import("../linkState");
  state.__resetLinkState();await state.hydrateLinkState();
  const conn=(await loadConnection())!;
  expect(await state.reportSyncAuthInvalid(connectionSignal(),conn,"401")).toBe(true);
  state.__resetLinkState();await state.hydrateLinkState();
  expect(await state.hasSyncAuthInvalid(conn)).toBe(true);
  state.reportLinkOnline();
  await new Promise(r=>setTimeout(r,25));
  expect(await state.hasSyncAuthInvalid(conn)).toBe(false);
  expect(state.getLinkState()).toMatchObject({authorization:"paired",connection:"online"});
});
