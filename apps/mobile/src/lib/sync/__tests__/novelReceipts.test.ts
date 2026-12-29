// 小说摘录回执：真实加密信封（secretbox + AAD）+ 注入 fetch + 真实 SQLite。
// 覆盖：契约请求、解析与落库、unavailable 不覆盖已确认回执、404/不支持不抛错不动游标、
// 超过 100 条切批、网络/鉴权错误沿用同步引擎的类型化错误。桌面端为合成实现，不触网。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSyncClient, type FetchLike } from "../client";
import { AAD_NOVEL_RECEIPTS, AAD_PUSH, decryptEnvelope, deriveSyncKey, encryptEnvelope } from "../crypto";
import { fetchNovelReceipts, NOVEL_RECEIPTS_BATCH, parseNovelReceiptsResponse } from "../novelReceipts";
import { closeDatabase, openDatabase } from "../../../db/database";
import {
  getNovelIntakeSubmission, listNovelIntakeSubmissions, persistNovelReceipts, prepareNovelIntakeSubmission,
} from "../../../db/novelIntakeSubmissions";
import { loadSyncCursor, saveSyncCursor } from "../../../db/sync";
import { clearConnection, loadConnection, saveConnection } from "../../../db/syncConnection";

const TOKEN = "a".repeat(64);
const BASE = "https://192.168.1.10:47822";
const connection = {
  baseUrl: BASE, host: "192.168.1.10", port: 47822, serverName: "台式机", deviceId: "device-1", platform: "android",
  instanceId: "inst-1", fingerprint: "1A2B3C4D", tlsFingerprint: "a".repeat(64), pairedAt: "2026-12-25T00:00:00Z",
  lastSeenAt: null,
};
type Item = { kind: string; id: string };
type Key = Awaited<ReturnType<typeof deriveSyncKey>>;

const confirmed = (id: string, revision = 3, extra: Record<string, unknown> = {}) => ({
  kind: "excerpt", id, status: "materialized", revision, projectId: "p1", chapterId: "c1", paragraphIndex: 1,
  receivedAt: "2026-12-27T00:00:00Z", resolvedAt: "2026-12-27T01:00:00Z", resolutionReason: "note_created",
  resolutionNote: "已生成笔记", target: { kind: "note", id: "note-1", projectId: "p1" }, ...extra,
});
const unavailable = (id: string) => ({ kind: "excerpt", id, status: "unavailable" });
const plainReceipt = (status: string, revision: number | null, extra: Record<string, unknown> = {}) => ({
  id: expect.any(String), status, revision, receivedAt: null, resolvedAt: null, targetKind: null, targetId: null, reason: null, ...extra,
});

/** 合成桌面端：解密请求体（依次尝试回执与 push 两个 AAD，记录命中的那个），按路径应答。 */
function makeServer(respond: (items: Item[]) => unknown) {
  const requests: Array<{ url: string; method: string | undefined; authorization: string | undefined; aad: string; body: unknown }> = [];
  const handle: FetchLike = async (url, init) => {
    const key = await deriveSyncKey(TOKEN);
    const envelope = JSON.parse(init.body ?? "{}");
    let body: unknown = null;
    let aad = "";
    for (const candidate of [AAD_NOVEL_RECEIPTS, AAD_PUSH]) {
      try { body = decryptEnvelope(key, candidate, envelope); aad = candidate; break; } catch { /* try next */ }
    }
    requests.push({ url, method: init.method, authorization: (init.headers as Record<string, string>).Authorization, aad, body });
    return { ok: true, status: 200, json: async () => encryptEnvelope(key, AAD_NOVEL_RECEIPTS, respond((body as { items: Item[] }).items)) };
  };
  return { handle, requests };
}

async function prepared(count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push((await prepareNovelIntakeSubmission(
      { projectId: "p1", chapterId: "c1", paragraphIndex: index, excerpt: `摘录${index}`, idea: "", savedAt: 1000 + index }, index,
    )).id);
  }
  return ids;
}
const envelopeFetch = (key: Key, body: unknown): FetchLike =>
  async () => ({ ok: true, status: 200, json: async () => encryptEnvelope(key, AAD_NOVEL_RECEIPTS, body) });
const neverFetch: FetchLike = async () => { throw new Error("不应发起请求"); };

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  await saveConnection({ token: TOKEN, meta: connection });
});

describe("parseNovelReceiptsResponse", () => {
  it("整份形状未知按不支持；单条缺 id / 状态未知 / 已确认却缺 revision 的条目丢弃", () => {
    for (const body of [null, "x", [], {}, { version: 1 }, { receipts: [] }, { version: 2, receipts: [] }]) {
      expect(parseNovelReceiptsResponse(body)).toBeNull();
    }
    expect(parseNovelReceiptsResponse({ version: 1, receipts: [
      confirmed("ok"), unavailable("gone"), { kind: "excerpt", status: "pending", revision: 1 },
      { kind: "excerpt", id: "bad-status", status: "finished", revision: 1 },
      { kind: "excerpt", id: "no-revision", status: "pending" },
      { kind: "excerpt", id: "neg", status: "pending", revision: -1 }, null, "junk",
    ] })).toEqual([
      { id: "ok", status: "materialized", revision: 3, receivedAt: "2026-12-27T00:00:00Z", resolvedAt: "2026-12-27T01:00:00Z",
        targetKind: "note", targetId: "note-1", reason: "note_created" },
      { id: "gone", status: "unavailable", revision: null, receivedAt: null, resolvedAt: null, targetKind: null, targetId: null, reason: null },
    ]);
  });

  it("时间字段接受字符串或 epoch ms 数字；缺 target / resolvedAt 按缺失处理", () => {
    expect(parseNovelReceiptsResponse({ version: 1, receipts: [
      confirmed("num", 1, { receivedAt: 1766784000000, resolvedAt: null, target: undefined, resolutionReason: 7 }),
    ] })).toEqual([
      { id: "num", status: "materialized", revision: 1, receivedAt: "1766784000000", resolvedAt: null, targetKind: null, targetId: null, reason: null },
    ]);
  });
});

describe("sync client novelReceipts", () => {
  it("请求体为回执 AAD 的加密信封（不含明文），带 Bearer；空列表不发请求；404/405 返回 null 且不重试", async () => {
    const key = await deriveSyncKey(TOKEN);
    let seen: { url: string; init: { method?: string; headers?: Record<string, string>; body?: string } } | undefined;
    const fetchImpl: FetchLike = async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => encryptEnvelope(key, AAD_NOVEL_RECEIPTS, { version: 1, receipts: [] }) };
    };
    const client = createSyncClient({ baseUrl: BASE, token: TOKEN, deviceId: "device-1", syncKey: key, fetchImpl });
    expect(await client.novelReceipts([])).toBeNull();
    expect(seen).toBeUndefined();
    expect(await client.novelReceipts([{ kind: "excerpt", id: "a" }])).toEqual({ version: 1, receipts: [] });
    expect(seen).toMatchObject({
      url: `${BASE}/v1/novel/receipts`,
      init: { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" } },
    });
    expect(seen!.init.body).not.toContain('"items"');
    expect(decryptEnvelope(key, AAD_NOVEL_RECEIPTS, JSON.parse(seen!.init.body!))).toEqual({ version: 1, items: [{ kind: "excerpt", id: "a" }] });
    for (const status of [404, 405]) {
      const attempts = vi.fn(async () => ({ ok: false, status, json: async () => ({}) }));
      expect(await createSyncClient({ baseUrl: BASE, token: TOKEN, syncKey: key, fetchImpl: attempts }).novelReceipts([{ kind: "excerpt", id: "a" }])).toBeNull();
      expect(attempts).toHaveBeenCalledTimes(1);
    }
    client.cancel();
  });
});

describe("fetchNovelReceipts", () => {
  it("按契约 POST（version/items、AAD、Bearer），解析并落库已确认回执", async () => {
    const [id] = await prepared(1);
    const server = makeServer((items) => ({ version: 1, receipts: items.map((item) => confirmed(item.id)) }));
    const now = vi.spyOn(Date, "now").mockReturnValue(9000);
    try {
      expect(await fetchNovelReceipts([id], undefined, { fetchImpl: server.handle })).toEqual({
        supported: true,
        receipts: [plainReceipt("materialized", 3, { receivedAt: "2026-12-27T00:00:00Z", resolvedAt: "2026-12-27T01:00:00Z", targetKind: "note", targetId: "note-1", reason: "note_created" })],
      });
    } finally {
      now.mockRestore();
    }
    expect(server.requests).toEqual([{
      url: `${BASE}/v1/novel/receipts`, method: "POST", authorization: `Bearer ${TOKEN}`, aad: AAD_NOVEL_RECEIPTS,
      body: { version: 1, items: [{ kind: "excerpt", id }] },
    }]);
    expect(await getNovelIntakeSubmission(id)).toMatchObject({
      deliveryState: "local_only",
      receipt: { status: "materialized", revision: 3, receivedAt: "2026-12-27T00:00:00Z", resolvedAt: "2026-12-27T01:00:00Z",
        targetKind: "note", targetId: "note-1", reason: "note_created", checkedAt: 9000 },
    });
  });

  it("unavailable 不覆盖已确认回执；仅在尚无已确认回执时写入；已确认回执按 revision 单调不回退", async () => {
    const [id, other] = await prepared(2);
    const key = await deriveSyncKey(TOKEN);
    let body: unknown = { version: 1, receipts: [confirmed(id, 4), unavailable(other)] };
    await fetchNovelReceipts([id, other], undefined, { fetchImpl: envelopeFetch(key, body) });
    expect((await getNovelIntakeSubmission(id))?.receipt).toMatchObject({ status: "materialized", revision: 4, targetId: "note-1" });
    expect((await getNovelIntakeSubmission(other))?.receipt).toMatchObject({ status: "unavailable", revision: null });

    // 已确认的收到 unavailable：只刷新查询时间，回执内容原样。
    body = { version: 1, receipts: [unavailable(id), unavailable(other)] };
    await fetchNovelReceipts([id, other], undefined, { fetchImpl: envelopeFetch(key, body) });
    expect(await getNovelIntakeSubmission(id)).toMatchObject({ receipt: { status: "materialized", revision: 4, targetId: "note-1" } });
    expect(await getNovelIntakeSubmission(other)).toMatchObject({ receipt: { status: "unavailable" } });

    // 更低 revision 的已确认回执不回退；unavailable 之后的已确认回执正常写入。
    body = { version: 1, receipts: [confirmed(id, 2), confirmed(other, 1, { status: "ignored", resolutionReason: "paragraph_missing" })] };
    await fetchNovelReceipts([id, other], undefined, { fetchImpl: envelopeFetch(key, body) });
    expect(await getNovelIntakeSubmission(id)).toMatchObject({ receipt: { status: "materialized", revision: 4, targetId: "note-1" } });
    expect(await getNovelIntakeSubmission(other)).toMatchObject({ receipt: { status: "ignored", revision: 1, reason: "paragraph_missing" } });

    // 同 revision 的更新（pending → materialized）覆盖；未知记录 id 的回执不落到任何行。
    expect(await persistNovelReceipts([
      { id, status: "materialized", revision: 4, receivedAt: "r", resolvedAt: "s", targetKind: "note", targetId: "note-9", reason: "note_updated" },
      { id: "not-a-record", status: "pending", revision: 0, receivedAt: null, resolvedAt: null, targetKind: null, targetId: null, reason: null },
    ], 9500)).toBe(1);
    expect(await getNovelIntakeSubmission(id)).toMatchObject({ receipt: { status: "materialized", revision: 4, targetId: "note-9", reason: "note_updated", checkedAt: 9500 } });
    expect((await listNovelIntakeSubmissions()).map((row) => row.receipt?.checkedAt)).toEqual([9500, expect.any(Number)]);
    expect(await persistNovelReceipts([])).toBe(0);
  });

  it.each([404, 405])("旧桌面端 HTTP %i：不抛错、不落库、不重试、游标不变", async (status) => {
    const [id] = await prepared(1);
    await saveSyncCursor("41");
    const fetchImpl = vi.fn(async () => ({ ok: false, status, json: async () => ({ error: "not_found" }) }));
    expect(await fetchNovelReceipts([id], undefined, { fetchImpl })).toEqual({ supported: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((await getNovelIntakeSubmission(id))?.receipt).toBeNull();
    expect(await loadSyncCursor()).toBe("41");
  });

  it("2xx 但响应没有 receipts / 版本未知：按不支持处理，不落库、游标不变", async () => {
    const [id] = await prepared(1);
    await saveSyncCursor("41");
    const key = await deriveSyncKey(TOKEN);
    for (const body of [{}, { version: 1 }, { version: 2, receipts: [] }, { receipts: [{ kind: "excerpt", id, status: "pending", revision: 1 }] }]) {
      expect(await fetchNovelReceipts([id], undefined, { fetchImpl: envelopeFetch(key, body) })).toEqual({ supported: false });
    }
    expect((await getNovelIntakeSubmission(id))?.receipt).toBeNull();
    expect(await loadSyncCursor()).toBe("41");
  });

  it("超过 100 个 id 按顺序切批并去重；只接受本次请求过的 id", async () => {
    const ids = await prepared(NOVEL_RECEIPTS_BATCH + 5);
    const server = makeServer((items) => ({ version: 1, receipts: [...items.map((item) => confirmed(item.id)), confirmed("not-requested")] }));
    const outcome = await fetchNovelReceipts([...ids, ids[0], ids[3], "", "", ...ids.slice(0, 3)], undefined, { fetchImpl: server.handle });
    expect(outcome.supported).toBe(true);
    if (!outcome.supported) throw new Error("expected supported receipts");
    expect(outcome.receipts).toHaveLength(ids.length);
    expect(server.requests.map((request) => (request.body as { items: Item[] }).items.length)).toEqual([NOVEL_RECEIPTS_BATCH, 5]);
    expect((server.requests[0].body as { items: Item[] }).items.map((item) => item.id)).toEqual(ids.slice(0, NOVEL_RECEIPTS_BATCH));
    expect((server.requests[1].body as { items: Item[] }).items.map((item) => item.id)).toEqual(ids.slice(NOVEL_RECEIPTS_BATCH));
    expect((await listNovelIntakeSubmissions()).every((row) => row.receipt?.status === "materialized")).toBe(true);
    expect(await getNovelIntakeSubmission("not-requested")).toBeNull();
  });

  it("鉴权失败与网络错误沿用同步引擎的类型化错误；不落库", async () => {
    const [id] = await prepared(1);
    await expect(fetchNovelReceipts([id], undefined, { fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }) }))
      .rejects.toMatchObject({ kind: "validation", code: "unauthorized", message: expect.stringContaining("401") });
    vi.useFakeTimers();
    try {
      const attempts = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
      const pending = fetchNovelReceipts([id], undefined, { fetchImpl: attempts });
      const assertion = expect(pending).rejects.toMatchObject({ kind: "network" });
      await vi.advanceTimersByTimeAsync(120_000);
      await assertion;
      expect(attempts.mock.calls.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
    expect((await getNovelIntakeSubmission(id))?.receipt).toBeNull();
  });

  it("未配对 / 传入的连接已不是当前配对：类型化错误且不发请求；空列表不发请求", async () => {
    const [id] = await prepared(1);
    const previous = await loadConnection();
    await clearConnection();
    await expect(fetchNovelReceipts([id], undefined, { fetchImpl: neverFetch })).rejects.toMatchObject({ kind: "validation" });
    await saveConnection({ token: TOKEN, meta: connection });
    await expect(fetchNovelReceipts([id], previous, { fetchImpl: neverFetch })).rejects.toMatchObject({ kind: "validation", code: "cancelled" });
    expect(await fetchNovelReceipts([], undefined, { fetchImpl: neverFetch })).toEqual({ supported: true, receipts: [] });
    expect(await fetchNovelReceipts(["", ""], undefined, { fetchImpl: neverFetch })).toEqual({ supported: true, receipts: [] });
    expect((await getNovelIntakeSubmission(id))?.receipt).toBeNull();
  });
});
