// 小说摘录提交记录（v16）：摘录 + 想法送交电脑端处理前的持久登记与投递状态。
//
// 边界：
// - 一条记录 = 一次提交。id 在入队前生成（小写 UUID v4），同时作为 outbox op_id 与协议 op.id；
//   重试沿用同一 id 与同一冻结载荷（payload_json），payload_hash 是其 SHA-256（电脑端收件时重算）。
// - 入队只在当前已验证的电脑授权下进行，记录更新与 outbox 行同一事务提交。记录绑定入队时的
//   电脑身份（destination）；换电脑后只能变为 stale_pair，绝不自动改投或重发。
// - 本模块不访问网络；回执由 lib/sync/novelReceipts 写入 receipt_* 列。记录永不删除。
import type { SQLiteDatabase } from "expo-sqlite";
import * as Crypto from "expo-crypto";
import { decodeUTF8 } from "tweetnacl-util";

import { AppError } from "../lib/errors";
import {
  ANNOTATION_EXCERPT_MAX, ANNOTATION_NOTE_MAX, PARA_KEY_RE, normalizeAnnotationExcerpt, normalizeAnnotationNote,
} from "../lib/novelAnnotations";
import { novelDraftDestination } from "../lib/sync/novelDraftDestination";
import { buildPatchPayload } from "../lib/sync/protocol";
import { sha256Hex } from "../lib/sync/sha256";

import { getDatabase } from "./database";
import { NOVEL_ANNOTATIONS_KEY } from "./novels";
import { withLocalNovelConnection } from "./novelLocalStore";
import type { NovelProgressPermit } from "./novelProgress";
import { connectionSignal, readToken, withSyncConnection } from "./syncConnection";

export const NOVEL_INTAKE_ENTITY = "novel_mobile_intake" as const;
export const NOVEL_INTAKE_KIND = "excerpt" as const;

export type NovelIntakeDeliveryState =
  | "local_only"
  | "queued"
  | "delivered"
  | "conflict"
  | "stale_pair"
  | "delivery_unknown";

export type NovelIntakeReceiptStatus = "pending" | "materialized" | "ignored" | "unavailable";

export interface NovelIntakeReceipt {
  id: string;
  status: NovelIntakeReceiptStatus;
  revision: number | null;
  receivedAt: string | null;
  resolvedAt: string | null;
  targetKind: string | null;
  targetId: string | null;
  reason: string | null;
}

/** 记录上已落库的回执：比线上回执多一个最近查询时间。 */
export type NovelIntakeRecordReceipt = Omit<NovelIntakeReceipt, "id"> & { checkedAt: number | null };

/** 冻结载荷：键集与类型即线上契约；桌面端按固定顺序重算 snapshot_hash。 */
export interface NovelIntakePatch {
  kind: typeof NOVEL_INTAKE_KIND;
  projectId: string;
  chapterId: string;
  paragraphIndex: number;
  excerpt: string;
  idea: string;
  /** 摘录的本机保存时间（novel.annotations.v1 的 savedAt） */
  clientSavedAt: number;
  /** 入队时刻；local_only 记录在入队前恒为 0 */
  clientSentAt: number;
  chapterUpdatedAt: string | null;
  chapterHash: string | null;
}

const INTAKE_PATCH_KEYS: readonly (keyof NovelIntakePatch)[] = [
  "kind", "projectId", "chapterId", "paragraphIndex", "excerpt", "idea",
  "clientSavedAt", "clientSentAt", "chapterUpdatedAt", "chapterHash",
];

function isEpochMs(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** 严格按契约校验冻结载荷：键集、类型、长度任一不符返回 null（不猜测、不截断）。 */
export function parseNovelIntakePatch(value: unknown): NovelIntakePatch | null {
  if (!isPlainRecord(value)) return null;
  if (Object.keys(value).length !== INTAKE_PATCH_KEYS.length ||
      INTAKE_PATCH_KEYS.some((key) => !(key in value))) return null;
  if (
    value.kind !== NOVEL_INTAKE_KIND ||
    typeof value.projectId !== "string" || !value.projectId ||
    typeof value.chapterId !== "string" || !value.chapterId ||
    !isEpochMs(value.paragraphIndex) ||
    typeof value.excerpt !== "string" || value.excerpt.length > ANNOTATION_EXCERPT_MAX ||
    typeof value.idea !== "string" || value.idea.length > ANNOTATION_NOTE_MAX ||
    (!value.excerpt.trim() && !value.idea.trim()) ||
    !isEpochMs(value.clientSavedAt) || !isEpochMs(value.clientSentAt) ||
    !(value.chapterUpdatedAt === null || typeof value.chapterUpdatedAt === "string") ||
    !(value.chapterHash === null || typeof value.chapterHash === "string")
  ) return null;
  return value as unknown as NovelIntakePatch;
}

/** snapshot_hash：十个字段按契约顺序组成的 JSON 数组（可空字段为 null）的 UTF-8 SHA-256，小写 hex。 */
export function novelIntakeSnapshotHash(patch: NovelIntakePatch): string {
  return sha256Hex(decodeUTF8(JSON.stringify([
    patch.kind, patch.projectId, patch.chapterId, patch.paragraphIndex, patch.excerpt, patch.idea,
    patch.clientSavedAt, patch.clientSentAt, patch.chapterUpdatedAt, patch.chapterHash,
  ])));
}

type NovelIntakeFields = Omit<NovelIntakePatch, "clientSentAt">;

interface FrozenIntake { patch: NovelIntakePatch; payloadJson: string; payloadHash: string }

function freezeNovelIntake(fields: NovelIntakeFields, clientSentAt: number): FrozenIntake {
  // 按契约顺序显式构造：buildPatchPayload 拒绝 undefined/NaN 进入协议层并保持键顺序。
  const { kind, projectId, chapterId, paragraphIndex, excerpt, idea, clientSavedAt, chapterUpdatedAt, chapterHash } = fields;
  const patch = parseNovelIntakePatch(buildPatchPayload({
    kind, projectId, chapterId, paragraphIndex, excerpt, idea, clientSavedAt, clientSentAt, chapterUpdatedAt, chapterHash,
  }));
  if (!patch) {
    throw new AppError("validation", "摘录提交内容不合法：作品 / 章节 / 段落 / 时间戳无效，摘录超过 120 字、想法超过 500 字或两者皆空");
  }
  return { patch, payloadJson: JSON.stringify(patch), payloadHash: novelIntakeSnapshotHash(patch) };
}

/** 镜像行的 updated_at（epoch ms）以字符串送出；本机镜像没有章节哈希列，chapterHash 恒为 null。 */
async function readChapterUpdatedAt(db: SQLiteDatabase, projectId: string, chapterId: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ updated_at: number }>(
    "SELECT updated_at FROM novel_chapters WHERE id = ? AND project_id = ? AND deleted_at IS NULL",
    [chapterId, projectId],
  );
  return row ? String(row.updated_at) : null;
}

interface IntakeRow {
  id: string;
  kind: string;
  project_id: string;
  chapter_id: string;
  paragraph_index: number;
  payload_json: string;
  payload_hash: string;
  destination: string | null;
  delivery_state: string;
  prepared_at: number;
  sent_at: number | null;
  receipt_status: string | null;
  receipt_revision: number | null;
  received_at: string | null;
  resolved_at: string | null;
  receipt_target_kind: string | null;
  receipt_target_id: string | null;
  receipt_reason: string | null;
  receipt_checked_at: number | null;
  legacy_source_key: string | null;
  imported_at: number | null;
}

export interface NovelIntakeSubmission {
  id: string;
  projectId: string;
  chapterId: string;
  paragraphIndex: number;
  patch: NovelIntakePatch;
  payloadHash: string;
  /** 入队时绑定的电脑身份（novelDraftDestination）；local_only 为 null */
  destination: string | null;
  deliveryState: NovelIntakeDeliveryState;
  preparedAt: number;
  /** delivered 时取冻结载荷的 clientSentAt */
  sentAt: number | null;
  receipt: NovelIntakeRecordReceipt | null;
  legacySourceKey: string | null;
  importedAt: number | null;
}

function toSubmission(row: IntakeRow): NovelIntakeSubmission {
  let parsed: unknown;
  try { parsed = JSON.parse(row.payload_json); } catch { parsed = null; }
  const patch = row.kind === NOVEL_INTAKE_KIND ? parseNovelIntakePatch(parsed) : null;
  if (!patch) throw new AppError("storage", "原有本机摘录提交记录无法读取，已保留原始数据");
  return {
    id: row.id,
    projectId: row.project_id,
    chapterId: row.chapter_id,
    paragraphIndex: row.paragraph_index,
    patch,
    payloadHash: row.payload_hash,
    destination: row.destination,
    deliveryState: row.delivery_state as NovelIntakeDeliveryState,
    preparedAt: row.prepared_at,
    sentAt: row.sent_at,
    receipt: row.receipt_status === null ? null : {
      status: row.receipt_status as NovelIntakeReceiptStatus,
      revision: row.receipt_revision,
      receivedAt: row.received_at,
      resolvedAt: row.resolved_at,
      targetKind: row.receipt_target_kind,
      targetId: row.receipt_target_id,
      reason: row.receipt_reason,
      checkedAt: row.receipt_checked_at,
    },
    legacySourceKey: row.legacy_source_key,
    importedAt: row.imported_at,
  };
}

async function readSubmission(db: SQLiteDatabase, id: string): Promise<NovelIntakeSubmission | null> {
  const row = await db.getFirstAsync<IntakeRow>("SELECT * FROM novel_intake_submissions WHERE id = ?", [id]);
  return row ? toSubmission(row) : null;
}

export interface NovelIntakeScope {
  projectId?: string;
  chapterId?: string;
  paragraphIndex?: number;
}

export async function listNovelIntakeSubmissions(scope: NovelIntakeScope = {}): Promise<NovelIntakeSubmission[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (scope.projectId !== undefined) { where.push("project_id = ?"); params.push(scope.projectId); }
  if (scope.chapterId !== undefined) { where.push("chapter_id = ?"); params.push(scope.chapterId); }
  if (scope.paragraphIndex !== undefined) { where.push("paragraph_index = ?"); params.push(scope.paragraphIndex); }
  const rows = await getDatabase().getAllAsync<IntakeRow>(
    `SELECT * FROM novel_intake_submissions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY prepared_at ASC, rowid ASC`,
    params,
  );
  return rows.map(toSubmission);
}

export async function getNovelIntakeSubmission(id: string): Promise<NovelIntakeSubmission | null> {
  return readSubmission(getDatabase(), id);
}

// 本模块写入一律串行，并在同一已初始化数据库的独立连接里以 BEGIN IMMEDIATE 单事务提交；
// 配对作用域的调用先过连接门再进入本队列，网络等待绝不出现在这里。
let intakeTail: Promise<void> = Promise.resolve();

function withNovelIntakeTransaction<T>(write: (db: SQLiteDatabase) => Promise<T>): Promise<T> {
  const operation = intakeTail.then(() => withLocalNovelConnection(async (db) => {
    await db.execAsync("BEGIN IMMEDIATE");
    try {
      const result = await write(db);
      await db.execAsync("COMMIT");
      return result;
    } catch (error) {
      try { await db.execAsync("ROLLBACK"); } catch { /* SQLite 可能已回滚 */ }
      throw error;
    }
  }, "摘录"));
  intakeTail = operation.then(() => undefined, () => undefined);
  return operation;
}

const SUBMISSION_INSERT = `INTO novel_intake_submissions
  (id, kind, project_id, chapter_id, paragraph_index, payload_json, payload_hash, delivery_state, prepared_at,
   legacy_source_key, imported_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, 'local_only', ?, ?, ?)`;

/**
 * 把旧版本机摘录 kv（novel.annotations.v1）一次性登记为 local_only 提交记录。
 * 幂等：legacy_source_key 上的部分唯一索引 + INSERT OR IGNORE，重复调用不产生重复行。
 * 只读 kv、不写 outbox、不入队；结构损坏的条目跳过并计数，不抛错。返回本次实际导入数。
 */
export async function importLegacyNovelAnnotationsOnce(now = Date.now()): Promise<number> {
  return (await importLegacyNovelAnnotations(now)).imported;
}

export async function importLegacyNovelAnnotations(now = Date.now()): Promise<{ imported: number; skipped: number }> {
  return withNovelIntakeTransaction(async (db) => {
    const raw = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key = ?", [NOVEL_ANNOTATIONS_KEY]);
    let source: unknown;
    try { source = raw ? JSON.parse(raw.value) : {}; } catch { return { imported: 0, skipped: 0 }; }
    if (!isPlainRecord(source)) return { imported: 0, skipped: 0 };
    let imported = 0;
    let skipped = 0;
    for (const projectId of Object.keys(source)) {
      const book = source[projectId];
      if (!projectId || !isPlainRecord(book)) { skipped += 1; continue; }
      for (const chapterId of Object.keys(book)) {
        const chapter = book[chapterId];
        if (!chapterId || !isPlainRecord(chapter)) { skipped += 1; continue; }
        for (const key of Object.keys(chapter)) {
          const entry = chapter[key];
          if (!PARA_KEY_RE.test(key) || !isPlainRecord(entry) ||
              typeof entry.excerpt !== "string" || typeof entry.note !== "string") { skipped += 1; continue; }
          const excerpt = normalizeAnnotationExcerpt(entry.excerpt);
          const paragraphIndex = Number(key);
          if (!excerpt || !isEpochMs(paragraphIndex)) { skipped += 1; continue; }
          // 与读取路径同一口径：想法截断到 500 字，savedAt 非法回落 0。
          const frozen = freezeNovelIntake({
            kind: NOVEL_INTAKE_KIND, projectId, chapterId, paragraphIndex, excerpt,
            idea: normalizeAnnotationNote(entry.note).slice(0, ANNOTATION_NOTE_MAX),
            clientSavedAt: isEpochMs(entry.savedAt) ? entry.savedAt : 0,
            chapterUpdatedAt: await readChapterUpdatedAt(db, projectId, chapterId),
            chapterHash: null,
          }, 0);
          // OR IGNORE 只会命中 legacy_source_key 的唯一索引（id 为全新 UUID）：重复导入不产生重复行。
          const result = await db.runAsync(`INSERT OR IGNORE ${SUBMISSION_INSERT}`, [
            Crypto.randomUUID(), NOVEL_INTAKE_KIND, projectId, chapterId, paragraphIndex,
            frozen.payloadJson, frozen.payloadHash, now, JSON.stringify([projectId, chapterId, paragraphIndex]), now,
          ]);
          imported += result.changes;
        }
      }
    }
    return { imported, skipped };
  });
}

export interface NovelIntakeInput {
  projectId: string;
  chapterId: string;
  paragraphIndex: number;
  /** 已规范化的原文快照（≤ 120 字）与想法（≤ 500 字），至少一项非空 */
  excerpt: string;
  idea: string;
  /** 摘录的本机保存时间 */
  savedAt: number;
}

/** 为一条摘录创建 local_only 提交记录（生成 id、冻结载荷并计算哈希）；不入队、不触网。 */
export async function prepareNovelIntakeSubmission(input: NovelIntakeInput, now = Date.now()): Promise<NovelIntakeSubmission> {
  return withNovelIntakeTransaction(async (db) => {
    const frozen = freezeNovelIntake({
      kind: NOVEL_INTAKE_KIND, projectId: input.projectId, chapterId: input.chapterId,
      paragraphIndex: input.paragraphIndex, excerpt: input.excerpt, idea: input.idea,
      clientSavedAt: input.savedAt,
      chapterUpdatedAt: await readChapterUpdatedAt(db, input.projectId, input.chapterId),
      chapterHash: null,
    }, 0);
    const id = Crypto.randomUUID();
    await db.runAsync(`INSERT ${SUBMISSION_INSERT}`, [
      id, NOVEL_INTAKE_KIND, input.projectId, input.chapterId, input.paragraphIndex,
      frozen.payloadJson, frozen.payloadHash, now, null, null,
    ]);
    return (await readSubmission(db, id))!;
  });
}

function intakeCancelled(): AppError {
  return new AppError("validation", "配对已变更，本次操作已取消", undefined, "cancelled");
}

/**
 * 仅在当前已验证的电脑授权下把记录加入发送 outbox：绑定 destination、写入 clientSentAt 并重算哈希、
 * 插入 op_id = id 的 outbox 行，三步同一事务。对同一电脑重复入队幂等（不产生第二行）；
 * 其他状态（含其他电脑的记录）一律拒绝且保持原状，绝不改投。
 */
export async function queueNovelIntakeSubmission(id: string, permit: NovelProgressPermit): Promise<NovelIntakeSubmission> {
  if (permit.signal.aborted || permit.signal !== connectionSignal()) throw intakeCancelled();
  return withSyncConnection(permit.signal, permit.connection, async (connection) => {
    const destination = novelDraftDestination(connection);
    if (!destination || !(await readToken())) {
      throw new AppError("validation", "当前电脑授权不可用，摘录提交仅保留本机", undefined, "novel_intake_unpaired");
    }
    if (permit.signal.aborted) throw intakeCancelled();
    return withNovelIntakeTransaction(async (db) => {
      const current = await readSubmission(db, id);
      if (!current) throw new AppError("validation", "摘录提交记录不存在", undefined, "novel_intake_missing");
      if (current.deliveryState === "queued" || current.deliveryState === "delivered") {
        if (current.destination === destination) return current;
        throw new AppError("validation", "该摘录提交已发往另一台电脑，请在摘录页重新创建提交", undefined, "novel_intake_bound");
      }
      if (current.deliveryState !== "local_only") {
        throw new AppError("validation", "该摘录提交已结束或已失效，请在摘录页重新创建提交", undefined, "novel_intake_bound");
      }
      const sentAt = Date.now();
      const frozen = freezeNovelIntake(current.patch, sentAt);
      const payload = JSON.stringify({ type: "create", patch: frozen.patch, destination });
      const changed = await db.runAsync(
        `UPDATE novel_intake_submissions SET destination = ?, delivery_state = 'queued', payload_json = ?, payload_hash = ?
          WHERE id = ? AND delivery_state = 'local_only'`,
        [destination, frozen.payloadJson, frozen.payloadHash, id],
      );
      if (changed.changes !== 1) throw new AppError("storage", "摘录提交记录已改变，未加入发送队列");
      await db.runAsync(
        `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at) VALUES (?, ?, ?, 0, ?, ?)`,
        [id, NOVEL_INTAKE_ENTITY, id, payload, sentAt],
      );
      // 读回确认（与接力位置入队同一纪律）：不把未落盘的队列当成功。
      const queued = await db.getFirstAsync<{ state: string; payload: string }>(
        "SELECT state, payload FROM outbox WHERE op_id = ? AND entity = ? AND target_id = ?",
        [id, NOVEL_INTAKE_ENTITY, id],
      );
      if (queued?.state !== "pending" || queued.payload !== payload) {
        throw new AppError("storage", "摘录提交尚未实际加入发送队列");
      }
      return { ...current, patch: frozen.patch, payloadHash: frozen.payloadHash, destination, deliveryState: "queued" as const };
    });
  });
}

/** 用户明确重新提交：从同一冻结载荷新建 local_only 记录（新 id）；旧行连同其投递状态原样保留为历史。 */
export async function reprepareNovelIntakeSubmission(id: string, now = Date.now()): Promise<NovelIntakeSubmission> {
  return withNovelIntakeTransaction(async (db) => {
    const current = await readSubmission(db, id);
    if (!current) throw new AppError("validation", "摘录提交记录不存在", undefined, "novel_intake_missing");
    const newId = Crypto.randomUUID();
    await db.runAsync(
      `INSERT INTO novel_intake_submissions
         (id, kind, project_id, chapter_id, paragraph_index, payload_json, payload_hash, delivery_state, prepared_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'local_only', ?)`, [
        newId, NOVEL_INTAKE_KIND, current.projectId, current.chapterId, current.paragraphIndex,
        JSON.stringify(current.patch), current.payloadHash, now,
      ],
    );
    return (await readSubmission(db, newId))!;
  });
}

/**
 * 换电脑后，目标不是当前配对的 queued 记录转为 stale_pair，对应 outbox 行取消自动投递资格（held）。
 * 它们不会被改投或重发；要发给新电脑只能由用户显式新建记录（reprepare）。返回受影响行数。
 */
export async function markNovelIntakeStalePairInTx(db: SQLiteDatabase, activeDestination: string | null): Promise<number> {
  const stale = await db.runAsync(
    `UPDATE novel_intake_submissions SET delivery_state = 'stale_pair'
      WHERE delivery_state = 'queued' AND destination IS NOT NULL AND (? IS NULL OR destination <> ?)`,
    [activeDestination, activeDestination],
  );
  await db.runAsync(
    `UPDATE outbox SET state = 'held'
      WHERE entity = ? AND state IN ('pending', 'failed')
        AND target_id IN (SELECT id FROM novel_intake_submissions WHERE delivery_state = 'stale_pair')`,
    [NOVEL_INTAKE_ENTITY],
  );
  return stale.changes;
}

export async function markNovelIntakeStalePair(activeDestination: string | null): Promise<number> {
  return withNovelIntakeTransaction((db) => markNovelIntakeStalePairInTx(db, activeDestination));
}

/**
 * push 结算（settlePush 事务内调用）：只按同一 id 命中记录，且只从 queued 迁移，永不删除。
 * sentAt 取冻结载荷里的 clientSentAt（入队时刻）；拿不到时用 fallback。
 */
export async function settleNovelIntakeInTx(
  db: SQLiteDatabase, id: string, outcome: "delivered" | "conflict", clientSentAt: unknown = undefined, fallbackSentAt = Date.now(),
): Promise<void> {
  if (outcome === "conflict") {
    await db.runAsync(
      "UPDATE novel_intake_submissions SET delivery_state = 'conflict' WHERE id = ? AND delivery_state = 'queued'", [id],
    );
    return;
  }
  await db.runAsync(
    "UPDATE novel_intake_submissions SET delivery_state = 'delivered', sent_at = ? WHERE id = ? AND delivery_state = 'queued'",
    [isEpochMs(clientSentAt) ? clientSentAt : fallbackSentAt, id],
  );
}

const RECEIPT_STATUSES: readonly NovelIntakeReceiptStatus[] = ["pending", "materialized", "ignored", "unavailable"];

function isReceiptStatus(value: unknown): value is NovelIntakeReceiptStatus {
  return typeof value === "string" && (RECEIPT_STATUSES as readonly string[]).includes(value);
}

/**
 * 回执落库规则：
 * - 已确认（pending / materialized / ignored）只在新 revision ≥ 已存 revision 时覆盖，绝不回退；
 * - unavailable 仅在尚无已确认回执时写入 receipt_status；否则只更新 receipt_checked_at；
 * - 只按 id 命中同一记录，不改投递状态、不删除。返回实际写入的回执条数。
 */
export async function persistNovelReceipts(receipts: readonly NovelIntakeReceipt[], now = Date.now()): Promise<number> {
  if (!receipts.length) return 0;
  return withNovelIntakeTransaction(async (db) => {
    let written = 0;
    for (const receipt of receipts) {
      if (!isReceiptStatus(receipt.status)) continue;
      const current = await db.getFirstAsync<{ receipt_status: string | null; receipt_revision: number | null }>(
        "SELECT receipt_status, receipt_revision FROM novel_intake_submissions WHERE id = ?", [receipt.id],
      );
      if (!current) continue;
      const storedConfirmed = current.receipt_status !== null && current.receipt_status !== "unavailable";
      if (receipt.status === "unavailable") {
        if (storedConfirmed) {
          await db.runAsync("UPDATE novel_intake_submissions SET receipt_checked_at = ? WHERE id = ?", [now, receipt.id]);
          continue;
        }
        await db.runAsync(
          `UPDATE novel_intake_submissions SET receipt_status = 'unavailable', receipt_revision = NULL, received_at = NULL,
             resolved_at = NULL, receipt_target_kind = NULL, receipt_target_id = NULL, receipt_reason = NULL,
             receipt_checked_at = ? WHERE id = ?`,
          [now, receipt.id],
        );
        written += 1;
        continue;
      }
      if (!isEpochMs(receipt.revision)) continue;
      if (storedConfirmed && (current.receipt_revision ?? -1) > receipt.revision) {
        await db.runAsync("UPDATE novel_intake_submissions SET receipt_checked_at = ? WHERE id = ?", [now, receipt.id]);
        continue;
      }
      await db.runAsync(
        `UPDATE novel_intake_submissions SET receipt_status = ?, receipt_revision = ?, received_at = ?, resolved_at = ?,
           receipt_target_kind = ?, receipt_target_id = ?, receipt_reason = ?, receipt_checked_at = ? WHERE id = ?`,
        [receipt.status, receipt.revision, receipt.receivedAt, receipt.resolvedAt, receipt.targetKind, receipt.targetId,
          receipt.reason, now, receipt.id],
      );
      written += 1;
    }
    return written;
  });
}
