// 小说摘录提交记录（v16）：真实 SQLite harness。迁移幂等、旧 kv 导入、冻结载荷与哈希、
// 入队原子性与电脑身份门控、push 结算、pull 忽略。服务端响应为合成数据，不触网。
import { createHash } from "node:crypto";
import * as SQLite from "expo-sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { MIGRATION_16, MIGRATIONS, SCHEMA_VERSION } from "../schema";
import { getSetting, setSetting } from "../kv";
import { getNovelAnnotations, NOVEL_ANNOTATIONS_KEY } from "../novels";
import { captureNovelProgressPermit } from "../novelProgress";
import {
  applyPullChanges, buildPendingOps, countPendingSyncOps, countSyncConflicts, listSyncConflicts,
  resolveConflictWithLocal, settlePush,
} from "../sync";
import { clearConnection, connectionSignal, loadConnection, saveConnection } from "../syncConnection";
import {
  getNovelIntakeSubmission, importLegacyNovelAnnotations, importLegacyNovelAnnotationsOnce,
  listNovelIntakeSubmissions, markNovelIntakeStalePair, NOVEL_INTAKE_ENTITY, prepareNovelIntakeSubmission,
  queueNovelIntakeSubmission, reprepareNovelIntakeSubmission, type NovelIntakeInput, type NovelIntakePatch,
} from "../novelIntakeSubmissions";
import { parsePullResult, parsePushResult, type Op } from "../../lib/sync/protocol";
import { PULL_EXTRA_ENTITIES } from "../../lib/sync/client";
import { novelDraftDestination } from "../../lib/sync/novelDraftDestination";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PATCH_KEYS = ["kind", "projectId", "chapterId", "paragraphIndex", "excerpt", "idea",
  "clientSavedAt", "clientSentAt", "chapterUpdatedAt", "chapterHash"];
const token = "a".repeat(64);
const metaA = { baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822, serverName: "A",
  deviceId: "dev-a", platform: "android", instanceId: "instance-a", fingerprint: "01234567",
  tlsFingerprint: "b".repeat(64), pairedAt: "2026-12-25T00:00:00Z", lastSeenAt: null };
const metaB = { ...metaA, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "d".repeat(64) };
const pairA = () => saveConnection({ token, meta: metaA });
const pairB = () => saveConnection({ token: "c".repeat(64), meta: metaB });
const permit = async () => (await captureNovelProgressPermit(connectionSignal()))!;
const input = (overrides: Partial<NovelIntakeInput> = {}): NovelIntakeInput => ({
  projectId: "p1", chapterId: "c1", paragraphIndex: 3, excerpt: "原文摘录", idea: "想法", savedAt: 1000, ...overrides,
});
/** 独立实现契约公式（node:crypto），与业务代码的 sha256.ts 互为对照。 */
function expectedHash(patch: NovelIntakePatch): string {
  return createHash("sha256").update(JSON.stringify([
    patch.kind, patch.projectId, patch.chapterId, patch.paragraphIndex, patch.excerpt, patch.idea,
    patch.clientSavedAt, patch.clientSentAt, patch.chapterUpdatedAt, patch.chapterHash,
  ]), "utf8").digest("hex");
}
async function intakeRows() {
  return getDatabase().getAllAsync<{ op_id: string; entity: string; target_id: string; base_rev: number; payload: string; state: string }>(
    `SELECT op_id,entity,target_id,base_rev,payload,state FROM outbox WHERE entity='${NOVEL_INTAKE_ENTITY}' ORDER BY rowid`);
}
async function mirror(updatedAt: number) {
  await getDatabase().runAsync("INSERT INTO novel_projects(id,name,status,created_at,updated_at) VALUES('p1','书','active',1,1)");
  await getDatabase().runAsync(
    "INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('c1','p1','章','原稿',1,?)", [updatedAt]);
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
});

describe("migration v16", () => {
  it("建表与两个索引，版本 16；重复打开与重放迁移 SQL 均幂等", async () => {
    expect(SCHEMA_VERSION).toBe(19);
    expect(MIGRATIONS.find(m=>m.version===16)?.sql).toBe(MIGRATION_16);
    const columns = (await getDatabase().getAllAsync<{ name: string }>("PRAGMA table_info(novel_intake_submissions)"))
      .map((column) => column.name);
    expect(columns).toEqual([
      "id", "kind", "project_id", "chapter_id", "paragraph_index", "payload_json", "payload_hash", "destination",
      "delivery_state", "prepared_at", "sent_at", "receipt_status", "receipt_revision", "received_at", "resolved_at",
      "receipt_target_kind", "receipt_target_id", "receipt_reason", "receipt_checked_at", "legacy_source_key", "imported_at",
    ]);
    // sqlite_autoindex_* 是 TEXT 主键的隐式索引，不属于本迁移。
    const indexes = async () => (await getDatabase().getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='novel_intake_submissions'"))
      .map((index) => index.name).filter((name) => !name.startsWith("sqlite_autoindex")).sort();
    expect(await indexes()).toEqual(["idx_novel_intake_submissions_legacy", "idx_novel_intake_submissions_scope"]);
    await openDatabase();
    await getDatabase().execAsync(MIGRATION_16);
    expect(await indexes()).toHaveLength(2);
    expect((await getDatabase().getFirstAsync<{ user_version: number }>("PRAGMA user_version"))?.user_version).toBe(SCHEMA_VERSION);
  });

  it("v15 旧库升级：既有数据保留；legacy 唯一索引只约束非空键", async () => {
    await closeDatabase();
    const legacy = await SQLite.openDatabaseAsync("legacy-intake");
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 15)) await legacy.execAsync(migration.sql);
    await legacy.execAsync("PRAGMA user_version = 15");
    await legacy.runAsync(`INSERT INTO tasks (id, title, description, status, created_at, updated_at) VALUES ('t-keep', '保留任务', '', 'pending', 1, 1)`);
    await openDatabase();
    expect((await getDatabase().getFirstAsync<{ user_version: number }>("PRAGMA user_version"))?.user_version).toBe(SCHEMA_VERSION);
    expect(await getDatabase().getFirstAsync("SELECT title FROM tasks WHERE id='t-keep'")).toEqual({ title: "保留任务" });
    const insert = (id: string, legacyKey: string | null) => getDatabase().runAsync(
      `INSERT INTO novel_intake_submissions (id, project_id, chapter_id, paragraph_index, payload_json, payload_hash, delivery_state, prepared_at, legacy_source_key)
       VALUES (?, 'p', 'c', 0, '{}', 'h', 'local_only', 1, ?)`, [id, legacyKey]);
    await insert("a", null);
    await insert("b", null);
    await insert("c", '["p","c",0]');
    await expect(insert("d", '["p","c",0]')).rejects.toThrow();
    expect((await getDatabase().getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM novel_intake_submissions"))?.n).toBe(3);
  });
});

describe("legacy kv import", () => {
  it("登记为 local_only：不入队、不改 kv；重复导入不重复；损坏条目跳过并计数", async () => {
    await pairA();
    await mirror(5);
    const legacy = {
      p1: {
        c1: {
          "0": { excerpt: "第一段原文", note: "想法甲", savedAt: 1000, extra: 1 },
          "7": { excerpt: "  多  空白 摘录  ", note: "  想法 乙\n\n续 ", savedAt: 2000 },
        },
        c2: {
          "01": { excerpt: "前导零", note: "" }, "-1": { excerpt: "负数", note: "" },
          "3": { excerpt: 42, note: "" }, "4": { excerpt: "   ", note: "只有想法" }, "5": "not-an-object",
          "6": { excerpt: "合法", note: "note", savedAt: -7 },
        },
        broken: ["array"],
      },
      p2: "not-an-object",
    };
    const raw = JSON.stringify(legacy);
    await setSetting(NOVEL_ANNOTATIONS_KEY, raw);
    expect(await importLegacyNovelAnnotations(5000)).toEqual({ imported: 3, skipped: 7 });
    const rows = await listNovelIntakeSubmissions();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.id).toMatch(UUID_V4);
      expect(row).toMatchObject({ deliveryState: "local_only", destination: null, preparedAt: 5000, importedAt: 5000, sentAt: null, receipt: null });
      expect(row.payloadHash).toBe(expectedHash(row.patch));
    }
    const byKey = new Map(rows.map((row) => [row.legacySourceKey, row]));
    expect([...byKey.keys()].sort()).toEqual(["[\"p1\",\"c1\",0]", "[\"p1\",\"c1\",7]", "[\"p1\",\"c2\",6]"]);
    expect(byKey.get('["p1","c1",0]')!.patch).toEqual({
      kind: "excerpt", projectId: "p1", chapterId: "c1", paragraphIndex: 0, excerpt: "第一段原文", idea: "想法甲",
      clientSavedAt: 1000, clientSentAt: 0, chapterUpdatedAt: "5", chapterHash: null,
    });
    // 与读取路径同一规范化口径；镜像里没有的章节 updated_at 为 null；非法 savedAt 回落 0。
    expect(byKey.get('["p1","c1",7]')!.patch).toMatchObject({ excerpt: "多 空白 摘录", idea: "想法 乙\n\n续", chapterUpdatedAt: "5" });
    expect(byKey.get('["p1","c2",6]')!.patch).toMatchObject({ excerpt: "合法", idea: "note", clientSavedAt: 0, chapterUpdatedAt: null });
    expect(await intakeRows()).toEqual([]);
    expect(await buildPendingOps()).toEqual([]);
    expect(await countPendingSyncOps()).toBe(0);
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe(raw);
    expect((await getNovelAnnotations()).p1.c1["0"]).toEqual({ excerpt: "第一段原文", note: "想法甲", savedAt: 1000 });
    // 再次导入：唯一部分索引兜底，不产生重复行，也不改动已导入记录。
    expect(await importLegacyNovelAnnotationsOnce(6000)).toBe(0);
    expect(await listNovelIntakeSubmissions()).toEqual(rows);
  });

  it("kv 缺失或 JSON 损坏：不抛错、不导入、原值保留", async () => {
    expect(await importLegacyNovelAnnotationsOnce()).toBe(0);
    await setSetting(NOVEL_ANNOTATIONS_KEY, "{broken");
    expect(await importLegacyNovelAnnotations()).toEqual({ imported: 0, skipped: 0 });
    expect(await listNovelIntakeSubmissions()).toEqual([]);
    expect(await getSetting(NOVEL_ANNOTATIONS_KEY)).toBe("{broken");
  });
});

describe("prepare", () => {
  it("生成小写 UUID v4；冻结载荷恰好十个契约键；哈希符合公式；镜像 updated_at 以字符串送出；不入队", async () => {
    await pairA();
    await mirror(1766000000000);
    const record = await prepareNovelIntakeSubmission(input(), 3000);
    expect(record.id).toMatch(UUID_V4);
    expect(Object.keys(record.patch)).toEqual(PATCH_KEYS);
    expect(record.patch).toEqual({
      kind: "excerpt", projectId: "p1", chapterId: "c1", paragraphIndex: 3, excerpt: "原文摘录", idea: "想法",
      clientSavedAt: 1000, clientSentAt: 0, chapterUpdatedAt: "1766000000000", chapterHash: null,
    });
    expect(record).toMatchObject({
      id: record.id, projectId: "p1", chapterId: "c1", paragraphIndex: 3, payloadHash: expectedHash(record.patch),
      deliveryState: "local_only", destination: null, preparedAt: 3000, sentAt: null, receipt: null,
      legacySourceKey: null, importedAt: null,
    });
    expect(await getNovelIntakeSubmission(record.id)).toEqual(record);
    const stored = await getDatabase().getFirstAsync<{ payload_json: string; kind: string }>(
      "SELECT payload_json, kind FROM novel_intake_submissions WHERE id=?", [record.id]);
    expect(Object.keys(JSON.parse(stored!.payload_json))).toEqual(PATCH_KEYS);
    expect(stored!.kind).toBe("excerpt");
    expect(await intakeRows()).toEqual([]);
    // 镜像里没有该章：chapterUpdatedAt 为 null；只写想法、摘录为空也合法。
    const orphan = await prepareNovelIntakeSubmission(input({ chapterId: "missing", paragraphIndex: 9, excerpt: "", idea: "只有想法" }));
    expect(orphan.patch).toMatchObject({ chapterUpdatedAt: null, excerpt: "", idea: "只有想法" });
    expect(orphan.payloadHash).toBe(expectedHash(orphan.patch));
    expect(await listNovelIntakeSubmissions({ projectId: "p1", chapterId: "missing" })).toEqual([orphan]);
    expect(await listNovelIntakeSubmissions({ paragraphIndex: 3 })).toEqual([record]);
  });

  it("边界值可接受：摘录 120 字、想法 500 字、段落 0、savedAt 0", async () => {
    const record = await prepareNovelIntakeSubmission(input({ excerpt: "摘".repeat(120), idea: "想".repeat(500), paragraphIndex: 0, savedAt: 0 }));
    expect(record.patch).toMatchObject({ excerpt: "摘".repeat(120), idea: "想".repeat(500), paragraphIndex: 0, clientSavedAt: 0 });
  });

  it.each([
    ["摘录 121 字", { excerpt: "摘".repeat(121) }],
    ["想法 501 字", { idea: "想".repeat(501) }],
    ["两者皆空", { excerpt: "", idea: "" }],
    ["两者皆空白", { excerpt: "  \n", idea: " \t " }],
    ["段落为负", { paragraphIndex: -1 }],
    ["段落非整数", { paragraphIndex: 1.5 }],
    ["段落 NaN", { paragraphIndex: Number.NaN }],
    ["段落超出安全整数", { paragraphIndex: 2 ** 53 }],
    ["作品 id 为空", { projectId: "" }],
    ["章节 id 为空", { chapterId: "" }],
    ["savedAt 为负", { savedAt: -1 }],
    ["savedAt NaN", { savedAt: Number.NaN }],
  ] as Array<[string, Partial<NovelIntakeInput>]>)("拒绝越界内容：%s", async (_label, overrides) => {
    await pairA();
    await expect(prepareNovelIntakeSubmission(input(overrides))).rejects.toMatchObject({ kind: "validation" });
    expect(await listNovelIntakeSubmissions()).toEqual([]);
    expect(await intakeRows()).toEqual([]);
  });
});

describe("queue", () => {
  it("已验证配对：绑定电脑、写入 clientSentAt 并重算哈希、插入 op_id = id 的 outbox 行；重复入队幂等", async () => {
    await pairA();
    const record = await prepareNovelIntakeSubmission(input(), 1000);
    const now = vi.spyOn(Date, "now").mockReturnValue(7000);
    let queued!: Awaited<ReturnType<typeof queueNovelIntakeSubmission>>;
    try {
      queued = await queueNovelIntakeSubmission(record.id, await permit());
      expect(queued).toMatchObject({ id: record.id, deliveryState: "queued", destination: novelDraftDestination(await loadConnection()), sentAt: null });
      expect(queued.patch).toEqual({ ...record.patch, clientSentAt: 7000 });
      expect(queued.payloadHash).toBe(expectedHash(queued.patch));
      expect(queued.payloadHash).not.toBe(record.payloadHash);
      expect(await getNovelIntakeSubmission(record.id)).toEqual(queued);
      // 同一电脑再次入队：不换载荷、不产生第二行。
      now.mockReturnValue(9000);
      expect(await queueNovelIntakeSubmission(record.id, await permit())).toEqual(queued);
    } finally {
      now.mockRestore();
    }
    const rows = await intakeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ op_id: record.id, entity: NOVEL_INTAKE_ENTITY, target_id: record.id, base_rev: 0, state: "pending" });
    expect(JSON.parse(rows[0].payload)).toEqual({ type: "create", patch: queued.patch, destination: queued.destination });
  });

  it("outbox 写入失败时整笔回滚：记录保持 local_only 与原哈希；恢复后可正常入队", async () => {
    await pairA();
    const record = await prepareNovelIntakeSubmission(input(), 1000);
    await getDatabase().execAsync(
      `CREATE TRIGGER reject_intake_queue BEFORE INSERT ON outbox WHEN NEW.entity='${NOVEL_INTAKE_ENTITY}'
       BEGIN SELECT RAISE(ABORT,'disk-write simulated'); END`);
    await expect(queueNovelIntakeSubmission(record.id, await permit())).rejects.toThrow("disk-write simulated");
    expect(await getNovelIntakeSubmission(record.id)).toEqual(record);
    expect(await intakeRows()).toEqual([]);
    await getDatabase().execAsync("DROP TRIGGER reject_intake_queue");
    expect(await queueNovelIntakeSubmission(record.id, await permit())).toMatchObject({ deliveryState: "queued" });
    expect(await intakeRows()).toHaveLength(1);
  });

  it("无已验证配对：类型化错误，记录保持 local_only、无 outbox 行", async () => {
    const record = await prepareNovelIntakeSubmission(input(), 1000);
    // 未配对：连接门直接拒绝。
    await expect(queueNovelIntakeSubmission(record.id, { connection: metaA, signal: connectionSignal() }))
      .rejects.toMatchObject({ kind: "validation" });
    await pairA();
    await saveConnection({ token: "", meta: metaA });
    await expect(queueNovelIntakeSubmission(record.id, await permit())).rejects.toMatchObject({ kind: "validation", code: "novel_intake_unpaired" });
    await pairA();
    await expect(queueNovelIntakeSubmission("missing-id", await permit())).rejects.toMatchObject({ kind: "validation", code: "novel_intake_missing" });
    const stale = await permit();
    await clearConnection();
    await expect(queueNovelIntakeSubmission(record.id, stale)).rejects.toMatchObject({ kind: "validation", code: "cancelled" });
    expect(await getNovelIntakeSubmission(record.id)).toEqual(record);
    expect(await intakeRows()).toEqual([]);
  });

  it("buildPendingOps 产出 op_id = id 的操作，patch 即冻结载荷；载荷损坏或哈希不符时跳过", async () => {
    await pairA();
    const record = await prepareNovelIntakeSubmission(input(), 1000);
    const queued = await queueNovelIntakeSubmission(record.id, await permit());
    const pending = await buildPendingOps();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ entity: NOVEL_INTAKE_ENTITY, targetId: record.id, outboxOpIds: [record.id] });
    expect(pending[0].op).toEqual({ op_id: record.id, entity: NOVEL_INTAKE_ENTITY, id: record.id, base_rev: 0, patch: queued.patch });
    expect(await countPendingSyncOps()).toBe(1);
    // outbox 载荷被改坏：不推半截数据。
    const broken = await prepareNovelIntakeSubmission(input({ excerpt: "损坏行" }), 1001);
    await getDatabase().runAsync(
      `INSERT INTO outbox (op_id,entity,target_id,base_rev,payload,created_at) VALUES (?, ?, ?, 0, ?, 1)`,
      [broken.id, NOVEL_INTAKE_ENTITY, broken.id, JSON.stringify({ type: "create", patch: { projectId: "p1" }, destination: queued.destination })]);
    expect((await buildPendingOps()).map((item) => item.op.op_id)).toEqual([record.id]);
    // 记录内冻结副本的哈希与 outbox 载荷不一致：同样跳过。
    await getDatabase().runAsync("UPDATE novel_intake_submissions SET payload_hash='deadbeef' WHERE id=?", [record.id]);
    expect(await buildPendingOps()).toEqual([]);
    await getDatabase().runAsync("UPDATE novel_intake_submissions SET payload_hash=? WHERE id=?", [queued.payloadHash, record.id]);
    expect(await buildPendingOps()).toHaveLength(1);
  });
});

describe("destination gating", () => {
  it("A 入队的记录换到 B 后不再发出并变为 stale_pair；reprepare 新 id、旧行原样；配回 A 也不自动恢复", async () => {
    await pairA();
    const record = await prepareNovelIntakeSubmission(input(), 1000);
    const queued = await queueNovelIntakeSubmission(record.id, await permit());
    expect(await buildPendingOps()).toHaveLength(1);
    await pairB();
    expect(await buildPendingOps()).toEqual([]);
    expect(await buildPendingOps(await loadConnection())).toEqual([]);
    expect(await countPendingSyncOps()).toBe(0);
    const stale = (await getNovelIntakeSubmission(record.id))!;
    expect(stale).toMatchObject({ id: record.id, deliveryState: "stale_pair", destination: queued.destination, payloadHash: queued.payloadHash });
    expect((await intakeRows()).map((row) => row.state)).toEqual(["held"]);
    // 旧记录不能再入队（任何电脑）。
    await expect(queueNovelIntakeSubmission(record.id, await permit())).rejects.toMatchObject({ kind: "validation", code: "novel_intake_bound" });
    const fresh = await reprepareNovelIntakeSubmission(record.id, 8000);
    expect(fresh.id).toMatch(UUID_V4);
    expect(fresh.id).not.toBe(record.id);
    expect(fresh).toMatchObject({ deliveryState: "local_only", destination: null, preparedAt: 8000, legacySourceKey: null, importedAt: null, payloadHash: queued.payloadHash });
    expect(fresh.patch).toEqual(queued.patch);
    expect(await getNovelIntakeSubmission(record.id)).toEqual(stale);
    expect(await listNovelIntakeSubmissions()).toHaveLength(2);
    await expect(reprepareNovelIntakeSubmission("missing-id")).rejects.toMatchObject({ kind: "validation" });
    // 新记录入队到 B：新 op_id、新 clientSentAt。
    const rebound = await queueNovelIntakeSubmission(fresh.id, await permit());
    expect(rebound.destination).toBe(novelDraftDestination(await loadConnection()));
    expect(rebound.destination).not.toBe(queued.destination);
    const pending = await buildPendingOps();
    expect(pending.map((item) => item.op.op_id)).toEqual([fresh.id]);
    expect(pending[0].op.id).toBe(fresh.id);
    await pairA();
    expect(await buildPendingOps()).toEqual([]);
    expect((await getNovelIntakeSubmission(record.id))?.deliveryState).toBe("stale_pair");
  });

  it("markNovelIntakeStalePair：只影响目标不同的 queued 记录；同目标、local_only 与已送达记录不变", async () => {
    await pairA();
    const first = await prepareNovelIntakeSubmission(input({ excerpt: "甲" }), 1);
    const second = await prepareNovelIntakeSubmission(input({ excerpt: "乙" }), 2);
    const local = await prepareNovelIntakeSubmission(input({ excerpt: "丙" }), 3);
    await queueNovelIntakeSubmission(first.id, await permit());
    await pairB();
    const queued = await queueNovelIntakeSubmission(second.id, await permit());
    expect((await getNovelIntakeSubmission(first.id))?.deliveryState).toBe("stale_pair");
    expect(await markNovelIntakeStalePair(queued.destination)).toBe(0);
    expect((await getNovelIntakeSubmission(second.id))?.deliveryState).toBe("queued");
    expect(await markNovelIntakeStalePair("another-desktop")).toBe(1);
    expect(await markNovelIntakeStalePair("another-desktop")).toBe(0);
    expect((await getNovelIntakeSubmission(second.id))?.deliveryState).toBe("stale_pair");
    expect(await markNovelIntakeStalePair(null)).toBe(0);
    expect((await getNovelIntakeSubmission(local.id))?.deliveryState).toBe("local_only");
    expect((await intakeRows()).map((row) => row.state)).toEqual(["held", "held"]);
    expect(await buildPendingOps(await loadConnection())).toEqual([]);
  });
});

describe("settlePush", () => {
  it("ACK → delivered、outbox 行删除、sent_at = clientSentAt；记录不删除，重复 ACK 与再次入队均不改写", async () => {
    await pairA();
    const record = await prepareNovelIntakeSubmission(input(), 1000);
    const now = vi.spyOn(Date, "now").mockReturnValue(7000);
    let pending!: Awaited<ReturnType<typeof buildPendingOps>>;
    try {
      await queueNovelIntakeSubmission(record.id, await permit());
      pending = await buildPendingOps();
    } finally {
      now.mockRestore();
    }
    await settlePush({ ack: [record.id], conflicts: [] }, pending);
    const delivered = (await getNovelIntakeSubmission(record.id))!;
    expect(delivered).toMatchObject({ deliveryState: "delivered", sentAt: 7000, payloadHash: expectedHash(pending[0].op.patch as unknown as NovelIntakePatch) });
    expect(await intakeRows()).toEqual([]);
    await settlePush({ ack: [record.id], conflicts: [] }, pending);
    expect(await getNovelIntakeSubmission(record.id)).toEqual(delivered);
    expect(await queueNovelIntakeSubmission(record.id, await permit())).toEqual(delivered);
    expect(await intakeRows()).toEqual([]);
    await pairB();
    await expect(queueNovelIntakeSubmission(record.id, await permit())).rejects.toMatchObject({ kind: "validation", code: "novel_intake_bound" });
  });

  it("conflict → conflict，outbox 守卫与 sync_conflicts 保留（原因 source_missing）；通用冲突页不能重发", async () => {
    await pairA();
    const record = await prepareNovelIntakeSubmission(input(), 1000);
    await queueNovelIntakeSubmission(record.id, await permit());
    const pending = await buildPendingOps();
    const result = parsePushResult(
      { ack: [], conflicts: [{ op_id: record.id, reason: "source_missing", server_record: null }] }, pending.map((item) => item.op));
    expect(result.conflicts[0].reason).toBe("source_missing");
    await settlePush(result, pending);
    expect(await getNovelIntakeSubmission(record.id)).toMatchObject({ deliveryState: "conflict", sentAt: null });
    expect((await intakeRows()).map((row) => row.state)).toEqual(["conflict"]);
    expect(await countSyncConflicts()).toBe(1);
    const [conflict] = await listSyncConflicts();
    expect(conflict).toMatchObject({ op_id: record.id, entity: NOVEL_INTAKE_ENTITY, target_id: record.id, reason: "source_missing" });
    expect(await buildPendingOps()).toEqual([]);
    await expect(resolveConflictWithLocal(conflict)).rejects.toMatchObject({ kind: "validation" });
    expect(await countSyncConflicts()).toBe(1);
    expect((await intakeRows())[0].state).toBe("conflict");
    await expect(queueNovelIntakeSubmission(record.id, await permit())).rejects.toMatchObject({ code: "novel_intake_bound" });
  });

  it("服务端为该实体回传 server_record 时冲突仍可解析（不当作可应用记录），整批回执不被拒", () => {
    const op: Op = { op_id: "x", entity: NOVEL_INTAKE_ENTITY, id: "x", base_rev: 0, patch: {} };
    const serverRecord = { entity: NOVEL_INTAKE_ENTITY, id: "x", rev: 1, deleted: false, fields: {}, updated_at: 1 };
    expect(parsePushResult({ ack: ["other"], conflicts: [{ op_id: "x", reason: "source_missing", server_record: serverRecord }] }, [op]))
      .toEqual({ ack: ["other"], conflicts: [{ op_id: "x", reason: "source_missing", server_record: null }], traceId: undefined });
    // 其他实体的 server_record 仍按既有严格规则解析。
    expect(() => parsePushResult({ ack: [], conflicts: [{ op_id: "x", server_record: { entity: "legacy_unknown", id: "x", rev: 1, deleted: false, fields: {}, updated_at: 1 } }] }, [op]))
      .toThrow();
  });

  it("迟到 ACK 只命中同一 id：其他记录、未知 op 与 stale_pair 记录均不受影响", async () => {
    await pairA();
    const first = await prepareNovelIntakeSubmission(input({ excerpt: "甲" }), 1);
    await queueNovelIntakeSubmission(first.id, await permit());
    const sentToA = await buildPendingOps();
    await pairB();
    const second = await prepareNovelIntakeSubmission(input({ excerpt: "乙" }), 2);
    await queueNovelIntakeSubmission(second.id, await permit());
    const sentToB = await buildPendingOps();
    expect(sentToB.map((item) => item.op.op_id)).toEqual([second.id]);
    expect((await getNovelIntakeSubmission(first.id))?.deliveryState).toBe("stale_pair");
    // 绕过引擎直接结算：A 的迟到 ACK 不会改写已失效记录，B 的记录正常送达。
    await settlePush({ ack: [first.id, second.id, "unknown-op"], conflicts: [] }, [...sentToA, ...sentToB]);
    expect(await getNovelIntakeSubmission(first.id)).toMatchObject({ deliveryState: "stale_pair", sentAt: null });
    expect(await getNovelIntakeSubmission(second.id)).toMatchObject({ deliveryState: "delivered", sentAt: sentToB[0].op.patch.clientSentAt });
    expect((await intakeRows()).map((row) => [row.op_id, row.state])).toEqual([[first.id, "held"]]);
    expect(await listNovelIntakeSubmissions()).toHaveLength(2);
  });
});

describe("pull path", () => {
  it("忽略 novel_mobile_intake：不落库、不占 outbox 守卫、不进入游标重放；协议层与 ?entities= 均不拉取", async () => {
    await pairA();
    const record = await prepareNovelIntakeSubmission(input(), 1000);
    await queueNovelIntakeSubmission(record.id, await permit());
    const before = await intakeRows();
    const blocked = new Set<number>();
    const outcome = await applyPullChanges([
      { entity: NOVEL_INTAKE_ENTITY, id: record.id, rev: 5, deleted: false, updated_at: 1, fields: { idea: "被改写" } },
    ], blocked);
    expect(outcome).toEqual({ applied: 0, deleted: 0, stale: 0, deferred: 0, rejected: 0, skipped: 1 });
    expect(blocked.size).toBe(0);
    expect(await intakeRows()).toEqual(before);
    expect((await getNovelIntakeSubmission(record.id))?.patch.idea).toBe("想法");
    expect(() => parsePullResult({ cursor: "1", changes: [
      { entity: NOVEL_INTAKE_ENTITY, id: "x", rev: 1, deleted: false, fields: {}, updated_at: 1 },
    ] })).toThrow();
    expect(PULL_EXTRA_ENTITIES.split(",")).not.toContain(NOVEL_INTAKE_ENTITY);
  });
});
