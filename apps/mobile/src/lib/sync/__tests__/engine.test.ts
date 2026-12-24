// 同步编排引擎测试：真实 DB（node:sqlite harness）+ 注入 fetch，
// 验证 pull→push→再 pull、游标推进、outbox 结算、pull 后提醒对账。
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FetchLike, HttpResponseLike } from "../client";
import { decryptEnvelope, deriveSyncKey, encryptEnvelope } from "../crypto";
import { AAD_PULL, AAD_PUSH } from "../crypto";
import type { PullResult } from "../protocol";
import { closeDatabase, getDatabase, openDatabase } from "../../../db/database";
import {
  applyPullChanges,
  buildPendingOps,
  countPendingSyncOps,
  countSyncConflicts,
  listSyncConflicts,
  loadSyncCursor,
  resolveConflictWithLocal,
  resolveConflictWithServer,
  saveSyncCursor,
} from "../../../db/sync";
import { createTask, getTask, updateTask } from "../../../db/tasks";
import { getNote, updateNote } from "../../../db/notes";
import { setSetting } from "../../../db/kv";
import { clearConnection, loadConnection, saveConnection } from "../../../db/syncConnection";

// 走真实连接存储流程，只替换原生 SecureStore、SQLite 和提醒引擎。
// vi.hoisted 保证 spy 在 vi.mock 工厂被求值前就已存在。
const { reschedule } = vi.hoisted(() => ({
  reschedule: vi.fn(async () => ({ scheduled: 0, skipped: 0 })),
}));

const connectionFixture = {
  baseUrl: "https://192.168.1.10:47822",
  host: "192.168.1.10",
  port: 47822,
  serverName: "台式机",
  deviceId: "device-1",
  platform: "android",
  instanceId: "inst-1",
  fingerprint: "1A2B3C4D",
  tlsFingerprint: "a".repeat(64),
  pairedAt: "2026-11-12T00:00:00Z",
  lastSeenAt: null,
};

vi.mock("../../../notifications/reminderEngine", () => ({
  rescheduleAllReminders: reschedule,
}));

import { pullOnlyNow, syncNow } from "../engine";
import type { Change } from "../protocol";

const TOKEN = "a".repeat(64);

function taskChange(overrides: Partial<Change> = {}): Change {
  return {
    entity: "task",
    id: "t-1",
    rev: 1,
    deleted: false,
    fields: {
      title: "桌面任务",
      description: "",
      status: "pending",
      priority: 0,
      category: null,
      tags: [],
      dueAt: null,
      remindAt: null,
      advanceMinutes: null,
      recurrenceRule: null,
      createdAt: 100,
      updatedAt: 100,
      completedAt: null,
    },
    updated_at: 100,
    ...overrides,
  };
}

/** 服务端模拟：内存变更日志 + ops 幂等。 */
function makeServer(entity: "task" | "note" = "task") {
  const log: Change[] = [];
  const appliedOpIds = new Set<string>();
  let seq = 0;
  return {
    push(title: string | null, id = "t-1"): Change {
      seq += 1;
      const fields = title === null ? {} : { ...taskChange().fields, title };
      log.push(taskChange({ entity, id, rev: seq, deleted: title === null, fields }));
      return log[log.length - 1];
    },
    handle: async (url: string, init: { method?: string; body?: string }): Promise<HttpResponseLike> => {
      const key = await deriveSyncKey(TOKEN);
      const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
      if (path === "/v1/changes") {
        const query = new URL(url).searchParams;
        const since = Number(query.get("since"));
        const changes = log.filter((change) => change.rev > since).slice(0, Number(query.get("limit")));
        const page: PullResult = { cursor: String(changes.at(-1)?.rev ?? since), changes };
        return {
          ok: true,
          status: 200,
          json: async () => encryptEnvelope(key, AAD_PULL, page),
        };
      }
      if (path === "/v1/ops") {
        const data = decryptEnvelope(key, AAD_PUSH, JSON.parse(init.body ?? "{}")) as {
          device_id: string;
          ops: Array<{ op_id: string; entity: string; id: string; base_rev: number; patch: Record<string, unknown> }>;
        };
        const ack: string[] = [];
        const conflicts: Array<{ op_id: string; reason: string; server_record: Change | null }> = [];
        for (const op of data.ops) {
          if (appliedOpIds.has(op.op_id)) {
            ack.push(op.op_id);
            continue;
          }
          const server = log.slice().reverse().find((row) => row.id === op.id);
          if (server?.deleted && op.base_rev !== 0) {
            conflicts.push({ op_id: op.op_id, reason: "record_missing", server_record: null });
            continue;
          }
          if (server && !server.deleted && server.rev !== op.base_rev) {
            conflicts.push({ op_id: op.op_id, reason: "revision_mismatch", server_record: server });
            continue;
          }
          seq += 1;
          log.push(taskChange({ entity, id: op.id, rev: seq, fields: { ...taskChange().fields, ...op.patch } }));
          ack.push(op.op_id);
          appliedOpIds.add(op.op_id);
        }
        return {
          ok: true,
          status: 200,
          json: async () => encryptEnvelope(key, AAD_PUSH, { ack, conflicts }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
}

async function losePushResponse(server: ReturnType<typeof makeServer>) {
  const fetchImpl: FetchLike = async (url, init) => {
    const response = await server.handle(url, init);
    if (url.endsWith("/v1/ops")) {
      return { ...response, json: async () => { throw new Error("回执损坏"); } };
    }
    return response;
  };
  await expect(syncNow({ fetchImpl })).rejects.toMatchObject({ kind: "validation" });
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  reschedule.mockClear();
  await saveConnection({ token: TOKEN, meta: connectionFixture });
});

describe("syncNow（端到端，真实落库）", () => {
  it("旧版无配对代号的元数据仍可正常同步", async () => {
    await setSetting("sync.connection.v1", JSON.stringify(connectionFixture));
    const server = makeServer();
    server.push("旧版连接");
    await expect(syncNow({ fetchImpl: server.handle })).resolves.toMatchObject({ applied: 1 });
    expect((await loadConnection())?.lastSeenAt).toBeTruthy();
  });

  it("pull 落地桌面任务并推进游标；无 outbox 时不触发 push", async () => {
    const server = makeServer();
    server.push("第一次");
    const fetchImpl: FetchLike = (url, init) => server.handle(url, init as { method?: string; body?: string });

    const result = await syncNow({ fetchImpl });
    expect(result.pulled).toBe(1);
    expect(result.applied).toBe(1);
    expect(result.pushed).toBe(0);

    const row = await getDatabase().getFirstAsync<{ title: string; server_rev: number }>(
      "SELECT title, server_rev FROM tasks WHERE id = 't-1'",
    );
    expect(row).toEqual({ title: "第一次", server_rev: 1 });
    expect(await getDatabase().getFirstAsync<{ value: string }>(
      "SELECT value FROM kv WHERE key = 'sync.cursor.v1'",
    )).toEqual({ value: "1" });
  });

  it("本机编辑 push 上去后，再 pull 取回新 rev（避免自冲突）", async () => {
    await applyPullChanges([taskChange({ id: "t-1", rev: 1 })]);
    await updateTask("t-1", { title: "手机编辑" });

    const server = makeServer();
    server.push("桌面任务"); // 服务端基线 rev1，与本机 server_rev=1 对齐。
    const fetchImpl: FetchLike = (url, init) => server.handle(url, init as { method?: string; body?: string });

    const result = await syncNow({ fetchImpl });
    expect(result.pushed).toBe(1);
    expect(result.conflicts).toBe(0);
    // push 落地后服务端 seq=2；再 pull 把 server_rev 推到 2，outbox 清空。
    const row = await getDatabase().getFirstAsync<{ server_rev: number }>(
      "SELECT server_rev FROM tasks WHERE id = 't-1'",
    );
    expect(row?.server_rev).toBe(2);
    expect(await getDatabase().getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox"))
      .toEqual({ n: 0 });
  });

  it("同毫秒内 ACK 前再编辑，第二次 pull 保留在途写入和原 base_rev", async () => {
    const server = makeServer();
    await applyPullChanges([server.push("基线")]);
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      await updateTask("t-1", { title: "首次发送" });
      const fetchImpl: FetchLike = async (url, init) => {
        const response = await server.handle(url, init);
        if (url.endsWith("/v1/ops")) await updateTask("t-1", { title: "在途编辑" });
        return response;
      };
      expect((await syncNow({ fetchImpl })).pushed).toBe(1);
      expect((await getTask("t-1"))?.title).toBe("在途编辑");
      const next = await buildPendingOps();
      expect(next).toHaveLength(1);
      expect(next[0].op).toMatchObject({ base_rev: 1, patch: { title: "在途编辑" } });
    } finally {
      now.mockRestore();
    }
  });

  it("桌面已写入但回执损坏，随后再编辑不能用旧幂等键静默确认新版本", async () => {
    const server = makeServer();
    await applyPullChanges([server.push("基线")]);
    await updateTask("t-1", { title: "已发出" });
    await losePushResponse(server);
    await updateTask("t-1", { title: "新版本" });
    const result = await syncNow({ fetchImpl: server.handle });
    expect(result).toMatchObject({ pushed: 0, conflicts: 1 });
    expect((await getTask("t-1"))?.title).toBe("新版本");
    const [conflict] = await listSyncConflicts();
    expect(conflict.reason).toBe("revision_mismatch");
    expect(JSON.parse(conflict.server_json ?? "{}").fields.title).toBe("已发出");
  });

  it.each([false, true])("回执丢失且本机未再编辑，重试读回最新桌面版本（桌面再编辑 %s）", async (edited) => {
    const server = makeServer();
    server.push("基线");
    await syncNow({ fetchImpl: server.handle });
    await updateTask("t-1", { title: "已提交" });
    await losePushResponse(server);
    if (edited) server.push("桌面新内容");
    const expected = edited ? 3 : 2;
    const result = await syncNow({ fetchImpl: server.handle });
    expect(result).toMatchObject({ pushed: 1, conflicts: 0, pulled: expected - 1, applied: expected - 1 });
    expect(await getTask("t-1")).toMatchObject({ title: edited ? "桌面新内容" : "已提交", serverRev: expected });
    expect(await loadSyncCursor()).toBe(String(expected));
    expect(await syncNow({ fetchImpl: server.handle })).toMatchObject({ pushed: 0, pulled: 0 });
  });

  it("重放满页时按原始页长继续翻页，不重复统计已落库的其他变更", async () => {
    const server = makeServer();
    server.push("基线");
    await syncNow({ fetchImpl: server.handle });
    await updateTask("t-1", { title: "已提交" });
    await losePushResponse(server);
    for (let i = 0; i < 499; i++) server.push(String(i), "other");
    server.push("跨页新版本");
    const result = await syncNow({ fetchImpl: server.handle });
    expect(result).toMatchObject({ pulled: 501, applied: 501, skipped: 0, conflicts: 0 });
    expect(await getTask("t-1")).toMatchObject({ title: "跨页新版本", serverRev: 502 });
    expect(await getTask("other")).toMatchObject({ title: "498", serverRev: 501 });
    expect(await loadSyncCursor()).toBe("502");
  });

  it("重试的首批已确认而次批失败，不跨过仍需重放的页", async () => {
    const server = makeServer();
    const tasks = [];
    for (let i = 0; i < 51; i++) tasks.push(await createTask({ title: String(i) }));
    await losePushResponse(server);
    const checkpoint = await loadSyncCursor();
    let sends = 0;
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.endsWith("/v1/ops") && ++sends === 2) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      return server.handle(url, init);
    };
    await expect(syncNow({ fetchImpl })).rejects.toThrow(/401/);
    expect(await buildPendingOps()).toHaveLength(1);
    expect(await loadSyncCursor()).toBe(checkpoint);
    expect(await syncNow({ fetchImpl: server.handle })).toMatchObject({ pushed: 1, applied: 51, conflicts: 0 });
    expect((await getTask(tasks[0].id))?.serverRev).toBe(1);
    expect((await getTask(tasks[50].id))?.serverRev).toBe(51);
  });

  it("保留受阻页前的准确游标，幂等确认后重放断线也能恢复且不回退旧版", async () => {
    const server = makeServer();
    for (let i = 0; i < 500; i++) server.push(String(i), "other");
    await applyPullChanges([server.push("旧版本")]);
    await updateTask("t-1", { title: "最新版本" });
    await losePushResponse(server);
    expect(await loadSyncCursor()).toBe("500");
    let acked = false;
    const fetchImpl: FetchLike = async (url, init) => {
      if (acked) return { ok: false, status: 401, json: async () => ({}) };
      if (url.endsWith("/v1/ops")) acked = true;
      return server.handle(url, init);
    };
    await expect(syncNow({ fetchImpl })).rejects.toThrow(/401/);
    expect(await loadSyncCursor()).toBe("500");
    expect(await buildPendingOps()).toEqual([]);
    expect(await getTask("t-1")).toMatchObject({ title: "最新版本", serverRev: 501 });
    expect(await syncNow({ fetchImpl: server.handle })).toMatchObject({ pulled: 2, applied: 1, skipped: 1 });
    expect(await getTask("t-1")).toMatchObject({ title: "最新版本", serverRev: 502 });
    expect(await loadSyncCursor()).toBe("502");
  });

  it("未决冲突不拖住其他记录的游标或触发额外重放", async () => {
    const server = makeServer();
    await applyPullChanges([server.push("基线")]);
    await updateTask("t-1", { title: "本机版本" });
    server.push("桌面版本");
    expect((await syncNow({ fetchImpl: server.handle })).conflicts).toBe(1);
    const [old] = await listSyncConflicts();
    server.push("又有更新");
    server.push("其他任务", "other");
    const fetchImpl = vi.fn(server.handle);
    expect(await syncNow({ fetchImpl })).toMatchObject({ pulled: 2, applied: 1, skipped: 1, conflicts: 0 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((await getTask("t-1"))?.title).toBe("本机版本");
    expect((await getTask("other"))?.title).toBe("其他任务");
    expect(await countSyncConflicts()).toBe(1);
    expect(await loadSyncCursor()).toBe("4");
    await expect(resolveConflictWithServer(old)).rejects.toThrow(/冲突已更新/);
    await expect(resolveConflictWithLocal(old)).rejects.toThrow(/冲突已更新/);
    const [latest] = await listSyncConflicts();
    await resolveConflictWithServer(latest);
    expect(await getTask("t-1")).toMatchObject({ title: "又有更新", serverRev: 3 });
    expect((await syncNow({ fetchImpl })).pulled).toBe(0);
    expect(await listSyncConflicts()).toHaveLength(0);
  });

  it.each(["task", "note"] as const)("%s 冲突中的新墓碑不覆盖本机，保留本机可一次重建", async (entity) => {
    const server = makeServer(entity);
    const read = entity === "task" ? getTask : getNote;
    const update = entity === "task" ? updateTask : updateNote;
    await applyPullChanges([server.push("基线")]);
    await update("t-1", { title: "本机版本" });
    const old = server.push("桌面版本");
    await syncNow({ fetchImpl: server.handle });
    await applyPullChanges([server.push(null), old]);
    expect((await read("t-1"))?.title).toBe("本机版本");
    const [latest] = await listSyncConflicts();
    expect(latest.reason).toBe("deleted_on_server");
    await resolveConflictWithLocal(latest);
    const [pending] = await buildPendingOps();
    expect(pending.op).toMatchObject({ base_rev: 0, patch: { title: "本机版本" } });
    expect(await syncNow({ fetchImpl: server.handle })).toMatchObject({ pushed: 1, conflicts: 0 });
    expect(await read("t-1")).toMatchObject({ title: "本机版本", serverRev: 4 });
  });

  it("生活普通冲突跟进桌面更新，不改同目标的同名商品冲突", async () => {
    const db = getDatabase();
    const item = { ...taskChange({ entity: "life_item", id: "item", rev: 2 }), fields: { name: "旧", normalizedName: "old" } };
    await db.execAsync(`
      INSERT INTO outbox (op_id, entity, target_id, payload, created_at, state)
        VALUES ('conflict', 'life_item', 'item', '{}', 1, 'conflict');
      INSERT INTO sync_conflicts (op_id, entity, target_id, reason, created_at)
        VALUES ('conflict', 'life_item', 'item', 'revision_mismatch', 1),
               ('merge', 'life_item', 'item', 'life_item_name_conflict', 2)`);
    await db.runAsync("UPDATE sync_conflicts SET server_json = ?", [JSON.stringify(item)]);
    await applyPullChanges([{ ...item, rev: 3, fields: { name: "新", normalizedName: "new" } }]);
    const rows = await listSyncConflicts();
    const snapshots = Object.fromEntries(rows.map((row) => [row.op_id, JSON.parse(row.server_json ?? "{}").rev]));
    expect(snapshots).toEqual({ conflict: 3, merge: 2 });
  });

  it.each(["local", "server"])("冲突回执前又有本机编辑，按最新选择收敛（%s）", async (mode) => {
    const server = makeServer();
    await applyPullChanges([server.push("共同基线")]);
    await updateTask("t-1", { title: "先发出的编辑" });
    server.push("桌面更新");
    const fetchImpl: FetchLike = async (url, init) => {
      const response = await server.handle(url, init);
      if (url.endsWith("/v1/ops")) await updateTask("t-1", { title: "本机新内容" });
      return response;
    };
    expect((await syncNow({ fetchImpl })).conflicts).toBe(1);
    const [old] = await listSyncConflicts();
    if (mode === "local") {
      await resolveConflictWithLocal(old);
      const [next] = await buildPendingOps();
      expect(next.op).toMatchObject({ base_rev: 2, patch: { title: "本机新内容" } });
      expect(next.outboxOpIds).toHaveLength(1);
      expect(await syncNow({ fetchImpl: server.handle })).toMatchObject({ pushed: 1, conflicts: 0 });
      expect(await getTask("t-1")).toMatchObject({ title: "本机新内容", serverRev: 3 });
    } else {
      await expect(resolveConflictWithServer(old)).rejects.toThrow(/本机.*编辑/);
      expect((await getTask("t-1"))?.title).toBe("本机新内容");
      server.push("最新桌面版本");
      expect((await syncNow({ fetchImpl: server.handle })).conflicts).toBe(1);
      await expect(resolveConflictWithServer(old)).rejects.toThrow(/冲突已更新/);
      expect(await countSyncConflicts()).toBe(1);
      const conflicts = await listSyncConflicts();
      expect(conflicts).toHaveLength(1);
      const [latest] = conflicts;
      await resolveConflictWithServer(latest);
      expect(await getTask("t-1")).toMatchObject({ title: "最新桌面版本", serverRev: 3 });
    }
    await expect(resolveConflictWithLocal(old)).rejects.toThrow(/冲突已更新/);
    expect(await listSyncConflicts()).toEqual([]);
    expect(await buildPendingOps()).toEqual([]);
  });

  it("服务端 rev 变化时本机 push 产生冲突并落 sync_conflicts，不静默覆盖", async () => {
    await applyPullChanges([taskChange({ id: "t-1", rev: 1 })]);
    await updateTask("t-1", { title: "手机编辑" });
    const [pending] = await buildPendingOps();

    const server = makeServer();
    server.push("桌面任务");
    server.push("桌面抢先改");
    const fetchImpl: FetchLike = (url, init) => server.handle(url, init as { method?: string; body?: string });

    const result = await syncNow({ fetchImpl });
    expect(result.conflicts).toBe(1);
    const conflicts = await getDatabase().getAllAsync("SELECT op_id, reason FROM sync_conflicts");
    expect(conflicts).toEqual([{ op_id: pending.op.op_id, reason: "revision_mismatch" }]);
    // 本地标题不被覆盖（等用户在冲突页决定）；带 outbox 的记录 pull 也不覆盖。
    const row = await getDatabase().getFirstAsync<{ title: string }>(
      "SELECT title FROM tasks WHERE id = 't-1'",
    );
    expect(row?.title).toBe("手机编辑");
  });

  it("pull 应用后触发一次提醒对账；无变更不触发", async () => {
    const server = makeServer();
    server.push("带提醒的任务");
    const fetchImpl: FetchLike = (url, init) => server.handle(url, init as { method?: string; body?: string });

    const dbg = await syncNow({ fetchImpl });
    expect(dbg.applied).toBe(1);
    const mod = await import("../../../notifications/reminderEngine");
    console.log("DBG-KV", await getDatabase().getFirstAsync("SELECT value FROM kv WHERE key = 'dbg.reconcile'"), typeof mod.rescheduleAllReminders);
    expect(mod.rescheduleAllReminders).toBe(reschedule);
    expect(reschedule).toHaveBeenCalledTimes(1);

    // 第二次同步：服务端无新变更 → 不重复对账。
    await syncNow({ fetchImpl });
    expect(reschedule).toHaveBeenCalledTimes(1);
  });

  it("连接缺失/令牌缺失给出可操作错误", async () => {
    await clearConnection();
    await expect(syncNow({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) }))
      .rejects.toMatchObject({ kind: "validation" });

    await saveConnection({ token: "", meta: connectionFixture });
    await expect(syncNow({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) }))
      .rejects.toMatchObject({ kind: "validation" });
  });

  it("同步失败写入最近结果（含错误信息），不丢游标", async () => {
    // 401 不可重试：立即失败，不触发退避（网络类错误会重试 6 次，不适合单测等待）。
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: "unauthorized", message: "设备令牌无效或已被撤销" }),
    });
    await applyPullChanges([taskChange({ id: "t-1", rev: 1 })]);
    await saveSyncCursor("1");
    await expect(syncNow({ fetchImpl })).rejects.toThrow();
    const last = await getDatabase().getFirstAsync<{ value: string }>(
      "SELECT value FROM kv WHERE key = 'sync.last_result.v1'",
    );
    expect(last?.value).toContain("401");
    // 失败不推进/不回退游标。
    expect(await getDatabase().getFirstAsync<{ value: string }>(
      "SELECT value FROM kv WHERE key = 'sync.cursor.v1'",
    )).toEqual({ value: "1" });
  });
});

describe("pullOnlyNow（后台仅拉取）", () => {
  it("只拉取远端变更并落库，不 push、不清空本机待发 outbox", async () => {
    await applyPullChanges([taskChange({ id: "t-1", rev: 1 })]);
    await saveSyncCursor("1");
    const server = makeServer();
    server.push("中间版本");
    server.push("桌面新标题"); // rev 2，大于游标 1。
    await createTask({ title: "本机新任务" });
    expect(await countPendingSyncOps()).toBe(1);

    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push(url);
      return server.handle(url, init);
    };
    const result = await pullOnlyNow({ fetchImpl });

    expect(result).toMatchObject({ pulled: 1, applied: 1, pushed: 0, conflicts: 0 });
    expect((await getTask("t-1"))?.title).toBe("桌面新标题");
    // 只打了 /v1/changes，没有 /v1/ops；本机待发操作原样保留、下一次完整同步再上传。
    expect(calls.every((url) => url.includes("/v1/changes"))).toBe(true);
    expect(calls.some((url) => url.includes("/v1/ops"))).toBe(false);
    const pending = await buildPendingOps();
    expect(pending).toHaveLength(1);
    expect(pending[0].op.patch.title).toBe("本机新任务");
    expect(await countPendingSyncOps()).toBe(1);
    expect((await loadSyncCursor())).toBe("2");
  });

  it("同一配对已有完整同步在途时复用同一轮结果，不并发第二个请求", async () => {
    const server = makeServer();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    const first = syncNow({
      fetchImpl: async (url, init) => {
        calls.push(url);
        if (url.includes("/v1/changes")) await gate;
        return server.handle(url, init);
      },
    });
    const second = pullOnlyNow({
      fetchImpl: async () => {
        throw new Error("不应并发发起仅拉取请求");
      },
    });
    expect(second).toBe(first);
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(secondResult).toEqual(firstResult);
    expect(calls.filter((url) => url.includes("/v1/changes"))).toHaveLength(1);
  });
});

describe("syncNow（TLS 指纹 fail-closed）", () => {
  // 回归：此前 `connection.tlsFingerprint || null` 会把缺失指纹静默降级为
  // 「首用信任」传输，令牌可能被中间人拿走并派生同步密钥。
  it("已配对连接缺少 SPKI 指纹时拒绝同步，且在创建传输前就失败", async () => {
    await saveConnection({ token: TOKEN, meta: { ...connectionFixture, tlsFingerprint: "" } });

    // 不注入 fetchImpl：若实现继续构建 secureFetch，会先撞上「测试环境没有原生模块」，
    // 因此断言错误文案即可证明在触达传输层前已 fail-closed。
    await expect(syncNow()).rejects.toThrow(/TLS 指纹/);
  });
});
