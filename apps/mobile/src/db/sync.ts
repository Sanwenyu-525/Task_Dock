// 同步落库层：pull 应用、outbox 合并、push 结果结算与冲突存储。
//
// 原则：
// - pull 只写业务表，绝不写 outbox；
// - 本地有未发送操作（outbox）的记录，pull 不覆盖，交给 push 的 base_rev 冲突判定；
// - push 只结算本批 outbox 行；冲突行保留并写 sync_conflicts，等用户处理；
// - 服务端版本号存 server_rev，下一次本地编辑的 base_rev 用它，而不是本地 rev。
// - 任务、笔记、收集箱和生活记录共用同一套 outbox 与冲突表。
import type { SQLiteDatabase } from "expo-sqlite";

import type { Change, Op, PushResult, SyncEntity, SyncPatch } from "../lib/sync/protocol";
import { buildPatchPayload } from "../lib/sync/protocol";

import { getDatabase } from "./database";
import { getSetting, setSetting } from "./kv";
import { getNovelEditDrafts, NOVEL_DRAFT_OUTBOX_KEY, NOVEL_SEARCH_HISTORY_KEY, VISIBLE_CHAPTER } from "./novels";
import { upsertNovelDraftOutboxRecord, type NovelDraftOutboxMap, type NovelDraftOutboxRecord } from "../lib/novelDraftOutbox";
import { holdLegacyDraftOutboxRaw, readLegacyDraftOutboxSlot, sameLegacyDraftOutboxRecord } from "../lib/legacyNovelDraftOutboxRaw";
import { compareAndSwapNovelLocalRaw } from "./novelLocalStore";
import { getNovelDraft } from "../lib/novelEditDrafts";
import { NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination, storedNovelDraftDestination } from "../lib/sync/novelDraftDestination";
import { connectionSignal, isConnectionCancelled, loadConnection, readToken, withLocalConnectionQueue, withSyncConnection, type PairedConnection } from "./syncConnection";
import { AppError } from "../lib/errors";
import { NOVEL_INTAKE_ENTITY, novelIntakeSnapshotHash, parseNovelIntakePatch, settleNovelIntakeInTx, type NovelIntakePatch } from "./novelIntakeSubmissions";
import { getNovelDailyWordsForDestination, getNovelProgressScopeChapter, saveNovelProgressForDestination,
  withNovelProgressTransaction, type NovelProgressPermit, type NovelProgressReportOutcome } from "./novelProgress";
import { pickBaseFields } from "./outboxBase";
import { countCurrentAnnotationSyncWork } from "./novelAnnotationSync";
import {
  applyLifeChange,
  buildLifePatch,
  clearDeferredLifeChangeForTarget,
  isLifeEntity,
  isLifeLocalDeleted,
  prepareLifeLocalResolution,
  recordDeferredLifeChange,
  resetLifeSyncState,
  retryDeferredLifeChangesInTx,
  softDeleteLifeLocalCopy,
} from "./lifeSync";
import { newId } from "../lib/id";
import { bindLegacyDraftReceiptInTx, acknowledgeLegacyDraftReceiptInTx } from "./legacyDraftReceipts";

const CURSOR_KEY = "sync.cursor.v1";
const LAST_RESULT_KEY = "sync.last_result.v1";

export interface SyncLastResult {
  at: number;
  pulled: number;
  /** 成功写入的内容变更（新增/更新），不含删除。 */
  applied: number;
  /** 成功应用的删除。 */
  deleted: number;
  /** 旧版本或已被更新数据覆盖，无需应用。 */
  stale: number;
  /** 因依赖未到、本地 outbox、重复关联等原因延后，已持久化等待恢复。 */
  deferred: number;
  /** 数据校验失败，无法自动应用，已进入待处理/诊断。 */
  rejected: number;
  /** 非生活实体且无需应用的变更（保持原有语义）。 */
  skipped: number;
  pushed: number;
  conflicts: number;
  /** true=已实际确认原始游标终点；false=页限或部分提交后失败、尚未确认终点；旧结果缺失。 */
  pullComplete?: boolean;
  error?: string;
}

export interface PullApplyResult {
  applied: number;
  deleted: number;
  stale: number;
  deferred: number;
  rejected: number;
  /** 非生活实体的无操作变更；不再混入生活延后/拒绝。 */
  skipped: number;
}

export interface PendingOp {
  op: Op;
  entity: SyncEntity;
  targetId: string;
  /** 本次合并的 outbox 主键快照，仅用于本机结算，不发给桌面端。 */
  outboxOpIds: readonly string[];
}

export interface SyncConflictRow {
  op_id: string;
  entity: string;
  target_id: string;
  reason: string;
  server_json: string | null;
  created_at: number;
}

export async function loadSyncCursor(): Promise<string> {
  return (await getSetting(CURSOR_KEY)) ?? "";
}

export async function saveSyncCursor(cursor: string): Promise<void> {
  await setSetting(CURSOR_KEY, cursor);
}

/** Only compare already-stored non-secret pairing metadata; never persist a token. */
function pullResultOwner(connection: PairedConnection): string {
  return JSON.stringify([
    connection.pairingId ?? "", connection.instanceId, connection.deviceId,
    connection.baseUrl, connection.tlsFingerprint, connection.pairedAt,
  ]);
}

/** Historical/default reads retain legacy counters. A current-source UI must
 * request exact pairing ownership, including for zero-progress failures. */
export async function loadSyncResult(options: { currentSourceOnly?: boolean } = {}): Promise<SyncLastResult | null> {
  const raw = await getSetting(LAST_RESULT_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<SyncLastResult> & { pullOwner?: unknown };
    if (typeof value.at !== "number") return null;
    // New completeness evidence cannot be inherited across pairing generations.
    // Legacy counts remain readable, but never become confirmed complete.
    const current = typeof value.pullOwner === "string"
      ? await loadConnection().catch(() => null) : null;
    const ownerMatches = !!current && value.pullOwner === pullResultOwner(current);
    if (options.currentSourceOnly && (!ownerMatches || !current?.pairingId)) return null;
    const pullComplete = ownerMatches && typeof value.pullComplete === "boolean"
      ? value.pullComplete : undefined;
    return {
      at: value.at,
      pulled: typeof value.pulled === "number" ? value.pulled : 0,
      applied: typeof value.applied === "number" ? value.applied : 0,
      // 旧版本只存 applied；缺失的新状态按 0 处理，读旧数据不报错也不伪造统计。
      deleted: typeof value.deleted === "number" ? value.deleted : 0,
      stale: typeof value.stale === "number" ? value.stale : 0,
      deferred: typeof value.deferred === "number" ? value.deferred : 0,
      rejected: typeof value.rejected === "number" ? value.rejected : 0,
      skipped: typeof value.skipped === "number" ? value.skipped : 0,
      pushed: typeof value.pushed === "number" ? value.pushed : 0,
      conflicts: typeof value.conflicts === "number" ? value.conflicts : 0,
      ...(pullComplete === undefined ? {} : { pullComplete }),
      error: typeof value.error === "string" ? value.error : undefined,
    };
  } catch {
    return null;
  }
}

export async function saveSyncResult(result: SyncLastResult, connection?: PairedConnection): Promise<void> {
  await setSetting(LAST_RESULT_KEY, JSON.stringify(
    connection
      ? { ...result, pullOwner: pullResultOwner(connection) }
      : result,
  ));
}

/** 仅调用方持有同一配对串行门与数据库事务时调用。保留正文 KV 和所有旧信封。 */
export async function holdNovelScopeQueue(db: SQLiteDatabase): Promise<void> {
  await db.runAsync("UPDATE outbox SET state = 'held' WHERE entity='novel_progress' AND state <> 'held'");
  await db.runAsync("DELETE FROM sync_conflicts WHERE entity='novel_progress'");
  const draftRows = await db.getAllAsync<{op_id:string;target_id:string;payload:string;state:string}>(
    "SELECT op_id,target_id,payload,state FROM outbox WHERE entity='novel_draft'",
  );
  const knownLegacyIds = new Set<string>();
  for (const row of draftRows) {
    // The independent scoped receipt owns its exact generation and state.
    // Legacy pairing cleanup must neither rebind nor mutate its frozen row.
    if (!isLegacyDraftRow(row)) continue;
    knownLegacyIds.add(row.op_id);
    if (row.state !== "held" &&
      (await db.runAsync("UPDATE outbox SET state='held' WHERE op_id=?",[row.op_id])).changes!==1) {
      throw new AppError("storage","未能完整隔离旧草稿发送队列，保留原记录");
    }
  }
  const draftConflicts = await db.getAllAsync<{op_id:string}>("SELECT op_id FROM sync_conflicts WHERE entity='novel_draft'");
  for (const conflict of draftConflicts) {
    // Missing transport evidence cannot prove a draft conflict is legacy.
    // Keep that unresolved record intact rather than assigning it a source.
    if (knownLegacyIds.has(conflict.op_id)&&
      (await db.runAsync("DELETE FROM sync_conflicts WHERE op_id=? AND entity='novel_draft'",[conflict.op_id])).changes!==1) {
      throw new AppError("storage","未能完整隔离旧草稿冲突，保留原记录");
    }
  }
  // A→B→A must not re-authorize a legacy receipt. Keep opaque or damaged
  // raw map branches byte-exact, modifying only the held field of a valid
  // identifiable record. A failed CAS rolls back this pairing transaction.
  const raw = await readLegacyDraftOutboxRaw(db);
  const held = holdLegacyDraftOutboxRaw(raw);
  if (held !== null && held !== raw) await writeLegacyDraftOutboxRaw(db, raw, held);
}

export async function resetNovelMirrorForDestination(db: SQLiteDatabase, destination: string | null): Promise<void> {
  await db.runAsync("DELETE FROM novel_projects");
  await db.runAsync("DELETE FROM novel_volumes");
  await db.runAsync("DELETE FROM novel_chapters");
  await db.runAsync("DELETE FROM novel_companion_snapshots");
  await db.runAsync("DELETE FROM kv WHERE key LIKE 'novel.lastRead.%' OR key = ?", [
    NOVEL_SEARCH_HISTORY_KEY,
  ]);
  await setSetting(NOVEL_MIRROR_DESTINATION_KEY, destination ?? "");
}

export async function loadNovelMirrorDestination(): Promise<string | null> {
  return (await getSetting(NOVEL_MIRROR_DESTINATION_KEY)) || null;
}

/** 解除配对时清空游标、最近结果与待处理冲突（本机不再保留对端同步状态）。 */
export async function resetSyncState(): Promise<void> {
  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    // Novel drafts/progress are cleaned by holdNovelScopeQueue below; it
    // preserves evidence attached to non-legacy draft envelopes exactly.
    await db.runAsync("DELETE FROM sync_conflicts WHERE entity NOT IN ('novel_draft','novel_progress')");
    // 对端可能换成另一台桌面端：服务端 seq 不保证可比，全部清零后由下一次 pull 重建。
    await db.runAsync("UPDATE tasks SET server_rev = 0 WHERE server_rev <> 0");
    await db.runAsync("UPDATE notes SET server_rev = 0 WHERE server_rev <> 0");
    await db.runAsync("UPDATE captures SET server_rev = 0 WHERE server_rev <> 0");
    await db.runAsync(
      `UPDATE outbox SET base_rev = 0
        WHERE entity IN ('task', 'note', 'capture', 'life_item', 'life_event',
                         'life_event_item', 'life_document_link') AND base_rev <> 0`,
    );
    // 不删除旧草稿正文或发送快照；取消其自动投递资格。
    await holdNovelScopeQueue(db);
    await resetNovelMirrorForDestination(db, null);
    await resetLifeSyncState(db);
  });
  await setSetting(CURSOR_KEY, "");
  await db.runAsync("DELETE FROM kv WHERE key = ?", [LAST_RESULT_KEY]);
}

interface TaskFields {
  title: string;
  description: string;
  status: string;
  priority: number;
  category: string | null;
  tags: string;
  dueAt: number | null;
  remindAt: number | null;
  advanceMinutes: number | null;
  recurrenceRule: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function parseTaskFields(fields: Record<string, unknown>): TaskFields {
  const rawTags = fields.tags;
  const tags = Array.isArray(rawTags)
    ? rawTags.filter((tag): tag is string => typeof tag === "string")
    : [];
  const priority = Math.min(Math.max(asNumber(fields.priority, 0), 0), 3);
  return {
    title: asString(fields.title),
    description: asString(fields.description),
    status: fields.status === "completed" ? "completed" : "pending",
    priority,
    category: asNullableString(fields.category),
    tags: JSON.stringify(tags),
    dueAt: asNullableNumber(fields.dueAt),
    remindAt: asNullableNumber(fields.remindAt),
    advanceMinutes: asNullableNumber(fields.advanceMinutes),
    recurrenceRule: asNullableString(fields.recurrenceRule),
    createdAt: asNumber(fields.createdAt, Date.now()),
    updatedAt: asNumber(fields.updatedAt, Date.now()),
    completedAt: asNullableNumber(fields.completedAt),
  };
}

type ApplyOutcome = "applied" | "deleted" | "skipped";

async function outboxState(
  db: SQLiteDatabase,
  entity: SyncEntity,
  id: string,
): Promise<string | undefined> {
  const row = await db.getFirstAsync<{ state: string }>(
    `SELECT state FROM outbox WHERE entity = ? AND target_id = ?
      ORDER BY state IN ('pending', 'failed') DESC LIMIT 1`,
    [entity, id],
  );
  return row?.state;
}

async function applyTaskChange(db: SQLiteDatabase, change: Change): Promise<ApplyOutcome> {
  const existing = await db.getFirstAsync<{ server_rev: number; deleted_at: number | null }>(
    "SELECT server_rev, deleted_at FROM tasks WHERE id = ?",
    [change.id],
  );

  if (change.deleted) {
    if (!existing) return "skipped";
    // 旧墓碑（rev <= server_rev）不得覆盖更新版本的记录：与内容更新的
    // 版本比较对称。否则重放/游标重置后，晚到的旧墓碑会把较新的本地
    // 内容删掉并把 server_rev 拨回去（2026-11-12 修复）。
    if (change.rev <= existing.server_rev) return "skipped";
    const now = Date.now();
    await db.runAsync(
      "UPDATE tasks SET deleted_at = ?, updated_at = ?, rev = rev + 1, server_rev = ? WHERE id = ?",
      [now, now, change.rev, change.id],
    );
    return "deleted";
  }

  // 旧变更晚到（分页重放）时不回退已应用的版本。
  if (existing && change.rev <= existing.server_rev) return "skipped";

  const fields = parseTaskFields(change.fields);
  if (existing) {
    await db.runAsync(
      `UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, category = ?,
                        tags = ?, due_at = ?, remind_at = ?, advance_minutes = ?,
                        recurrence_rule = ?, created_at = ?, updated_at = ?, completed_at = ?,
                        rev = rev + 1, server_rev = ?, deleted_at = NULL
         WHERE id = ?`,
      [
        fields.title,
        fields.description,
        fields.status,
        fields.priority,
        fields.category,
        fields.tags,
        fields.dueAt,
        fields.remindAt,
        fields.advanceMinutes,
        fields.recurrenceRule,
        fields.createdAt,
        fields.updatedAt,
        fields.completedAt,
        change.rev,
        change.id,
      ],
    );
  } else {
    await db.runAsync(
      `INSERT INTO tasks (id, title, description, status, priority, category, tags,
                          due_at, remind_at, advance_minutes, recurrence_rule,
                          created_at, updated_at, completed_at, rev, server_rev, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL)`,
      [
        change.id,
        fields.title,
        fields.description,
        fields.status,
        fields.priority,
        fields.category,
        fields.tags,
        fields.dueAt,
        fields.remindAt,
        fields.advanceMinutes,
        fields.recurrenceRule,
        fields.createdAt,
        fields.updatedAt,
        fields.completedAt,
        change.rev,
      ],
    );
  }
  return "applied";
}

interface NoteFields {
  title: string;
  body: string;
  pinned: number;
  favorited: number;
  createdAt: number;
  updatedAt: number;
}

function parseNoteFields(fields: Record<string, unknown>): NoteFields {
  return {
    title: asString(fields.title),
    body: asString(fields.body),
    pinned: fields.pinned === true ? 1 : 0,
    favorited: fields.favorited === true ? 1 : 0,
    createdAt: asNumber(fields.createdAt, Date.now()),
    updatedAt: asNumber(fields.updatedAt, Date.now()),
  };
}

async function applyNoteChange(db: SQLiteDatabase, change: Change): Promise<ApplyOutcome> {
  const existing = await db.getFirstAsync<{ server_rev: number; deleted_at: number | null }>(
    "SELECT server_rev, deleted_at FROM notes WHERE id = ?",
    [change.id],
  );

  if (change.deleted) {
    if (!existing) return "skipped";
    // 同 applyTaskChange：旧墓碑不得回退较新记录（2026-11-12 修复）。
    if (change.rev <= existing.server_rev) return "skipped";
    const now = Date.now();
    await db.runAsync(
      "UPDATE notes SET deleted_at = ?, updated_at = ?, rev = rev + 1, server_rev = ? WHERE id = ?",
      [now, now, change.rev, change.id],
    );
    return "deleted";
  }

  if (existing && change.rev <= existing.server_rev) return "skipped";

  const fields = parseNoteFields(change.fields);
  if (existing) {
    await db.runAsync(
      `UPDATE notes SET title = ?, body = ?, pinned = ?, favorited = ?, created_at = ?,
                        updated_at = ?, rev = rev + 1, server_rev = ?, deleted_at = NULL
         WHERE id = ?`,
      [
        fields.title,
        fields.body,
        fields.pinned,
        fields.favorited,
        fields.createdAt,
        fields.updatedAt,
        change.rev,
        change.id,
      ],
    );
  } else {
    await db.runAsync(
      `INSERT INTO notes (id, title, body, pinned, favorited, created_at, updated_at,
                          rev, server_rev, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, NULL)`,
      [
        change.id,
        fields.title,
        fields.body,
        fields.pinned,
        fields.favorited,
        fields.createdAt,
        fields.updatedAt,
        change.rev,
      ],
    );
  }
  return "applied";
}

interface CaptureFields {
  clientId: string;
  content: string;
  kind: string;
  createdAt: number;
}

function parseCaptureFields(fields: Record<string, unknown>): CaptureFields {
  return {
    clientId: asString(fields.clientId),
    content: asString(fields.content),
    kind: asString(fields.kind, "text") || "text",
    createdAt: asNumber(fields.createdAt, Date.now()),
  };
}

async function applyCaptureChange(db: SQLiteDatabase, change: Change): Promise<ApplyOutcome> {
  const existing = await db.getFirstAsync<{ server_rev: number; deleted_at: number | null }>(
    "SELECT server_rev, deleted_at FROM captures WHERE id = ?",
    [change.id],
  );

  if (change.deleted) {
    if (!existing) return "skipped";
    // 同 applyTaskChange：旧墓碑不得回退较新记录（2026-11-12 修复）。
    if (change.rev <= existing.server_rev) return "skipped";
    const now = Date.now();
    await db.runAsync(
      "UPDATE captures SET deleted_at = ?, rev = rev + 1, server_rev = ? WHERE id = ?",
      [now, change.rev, change.id],
    );
    return "deleted";
  }

  if (existing && change.rev <= existing.server_rev) return "skipped";

  const fields = parseCaptureFields(change.fields);
  if (!fields.clientId) return "skipped";

  // client_id 唯一索引：同一条目换 id 下发时不能静默覆盖另一条本地记录。
  const clash = await db.getFirstAsync<{ id: string }>(
    "SELECT id FROM captures WHERE client_id = ? AND id <> ?",
    [fields.clientId, change.id],
  );
  if (clash) return "skipped";

  if (existing) {
    await db.runAsync(
      `UPDATE captures SET client_id = ?, content = ?, kind = ?, created_at = ?,
                           rev = rev + 1, server_rev = ?, deleted_at = NULL
         WHERE id = ?`,
      [fields.clientId, fields.content, fields.kind, fields.createdAt, change.rev, change.id],
    );
  } else {
    await db.runAsync(
      `INSERT INTO captures (id, client_id, content, kind, created_at, deleted_at, rev, server_rev)
       VALUES (?, ?, ?, ?, ?, NULL, 1, ?)`,
      [change.id, fields.clientId, fields.content, fields.kind, fields.createdAt, change.rev],
    );
  }
  return "applied";
}

interface NovelProjectFields {
  name: string;
  status: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

function parseNovelProjectFields(fields: Record<string, unknown>): NovelProjectFields {
  return {
    name: asString(fields.name),
    status: asString(fields.status, "active") || "active",
    note: asString(fields.note),
    createdAt: asNumber(fields.createdAt, Date.now()),
    updatedAt: asNumber(fields.updatedAt, Date.now()),
  };
}

interface NovelVolumeFields {
  projectId: string;
  title: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

function parseNovelVolumeFields(fields: Record<string, unknown>): NovelVolumeFields {
  return {
    projectId: asString(fields.projectId),
    title: asString(fields.title),
    sortOrder: asNumber(fields.sortOrder, 0),
    createdAt: asNumber(fields.createdAt, Date.now()),
    updatedAt: asNumber(fields.updatedAt, Date.now()),
  };
}

interface NovelChapterFields {
  projectId: string;
  volumeId: string | null;
  title: string;
  content: string;
  wordCount: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

function parseNovelChapterFields(fields: Record<string, unknown>): NovelChapterFields {
  return {
    projectId: asString(fields.projectId),
    // 未分卷章节在协议里是 volumeId: null（桌面端 Value::Null）。
    volumeId: asNullableString(fields.volumeId),
    title: asString(fields.title),
    content: asString(fields.content),
    wordCount: asNumber(fields.wordCount, 0),
    sortOrder: asNumber(fields.sortOrder, 0),
    createdAt: asNumber(fields.createdAt, Date.now()),
    updatedAt: asNumber(fields.updatedAt, Date.now()),
  };
}

/**
 * 小说项目（只读）：按 server_rev 判新旧，墓碑不回退更新版本。
 * 项目墓碑额外把本地同 project_id 的卷 / 章一并置墓碑（级联防御：桌面端项目退出小说空间时
 * 只发项目墓碑，卷章没有独立日志，不级联就会在手机上留下孤儿目录）。
 */
async function applyNovelProjectChange(db: SQLiteDatabase, change: Change): Promise<ApplyOutcome> {
  const existing = await db.getFirstAsync<{ server_rev: number; deleted_at: number | null }>(
    "SELECT server_rev, deleted_at FROM novel_projects WHERE id = ?",
    [change.id],
  );

  if (change.deleted) {
    if (!existing) return "skipped";
    if (change.rev <= existing.server_rev) return "skipped";
    const now = Date.now();
    await db.runAsync(
      "UPDATE novel_projects SET deleted_at = ?, server_rev = ? WHERE id = ?",
      [now, change.rev, change.id],
    );
    await db.runAsync(
      "UPDATE novel_volumes SET deleted_at = ? WHERE project_id = ? AND deleted_at IS NULL",
      [now, change.id],
    );
    await db.runAsync(
      "UPDATE novel_chapters SET deleted_at = ? WHERE project_id = ? AND deleted_at IS NULL",
      [now, change.id],
    );
    return "deleted";
  }

  if (existing && change.rev <= existing.server_rev) return "skipped";
  const fields = parseNovelProjectFields(change.fields);
  if (existing) {
    await db.runAsync(
      `UPDATE novel_projects
          SET name = ?, status = ?, note = ?, created_at = ?, updated_at = ?,
              server_rev = ?, deleted_at = NULL
        WHERE id = ?`,
      [fields.name, fields.status, fields.note, fields.createdAt, fields.updatedAt, change.rev, change.id],
    );
  } else {
    await db.runAsync(
      `INSERT INTO novel_projects (id, name, status, note, created_at, updated_at, server_rev, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      [change.id, fields.name, fields.status, fields.note, fields.createdAt, fields.updatedAt, change.rev],
    );
  }
  return "applied";
}

async function applyNovelVolumeChange(db: SQLiteDatabase, change: Change): Promise<ApplyOutcome> {
  const existing = await db.getFirstAsync<{ server_rev: number; deleted_at: number | null }>(
    "SELECT server_rev, deleted_at FROM novel_volumes WHERE id = ?",
    [change.id],
  );

  if (change.deleted) {
    if (!existing) return "skipped";
    if (change.rev <= existing.server_rev) return "skipped";
    await db.runAsync(
      "UPDATE novel_volumes SET deleted_at = ?, server_rev = ? WHERE id = ?",
      [Date.now(), change.rev, change.id],
    );
    return "deleted";
  }

  if (existing && change.rev <= existing.server_rev) return "skipped";
  const fields = parseNovelVolumeFields(change.fields);
  if (existing) {
    await db.runAsync(
      `UPDATE novel_volumes
          SET project_id = ?, title = ?, sort_order = ?, created_at = ?, updated_at = ?,
              server_rev = ?, deleted_at = NULL
        WHERE id = ?`,
      [fields.projectId, fields.title, fields.sortOrder, fields.createdAt, fields.updatedAt, change.rev, change.id],
    );
  } else {
    await db.runAsync(
      `INSERT INTO novel_volumes (id, project_id, title, sort_order, created_at, updated_at, server_rev, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      [change.id, fields.projectId, fields.title, fields.sortOrder, fields.createdAt, fields.updatedAt, change.rev],
    );
  }
  return "applied";
}

async function applyNovelChapterChange(db: SQLiteDatabase, change: Change): Promise<ApplyOutcome> {
  const existing = await db.getFirstAsync<{ server_rev: number; deleted_at: number | null }>(
    "SELECT server_rev, deleted_at FROM novel_chapters WHERE id = ?",
    [change.id],
  );

  if (change.deleted) {
    if (!existing) return "skipped";
    if (change.rev <= existing.server_rev) return "skipped";
    await db.runAsync(
      "UPDATE novel_chapters SET deleted_at = ?, server_rev = ? WHERE id = ?",
      [Date.now(), change.rev, change.id],
    );
    return "deleted";
  }

  if (existing && change.rev <= existing.server_rev) return "skipped";
  const fields = parseNovelChapterFields(change.fields);
  if (!fields.projectId) return "skipped";
  if (existing) {
    await db.runAsync(
      `UPDATE novel_chapters
          SET project_id = ?, volume_id = ?, title = ?, content = ?, word_count = ?,
              sort_order = ?, created_at = ?, updated_at = ?, server_rev = ?, deleted_at = NULL
        WHERE id = ?`,
      [
        fields.projectId,
        fields.volumeId,
        fields.title,
        fields.content,
        fields.wordCount,
        fields.sortOrder,
        fields.createdAt,
        fields.updatedAt,
        change.rev,
        change.id,
      ],
    );
  } else {
    await db.runAsync(
      `INSERT INTO novel_chapters
         (id, project_id, volume_id, title, content, word_count, sort_order,
          created_at, updated_at, server_rev, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [
        change.id,
        fields.projectId,
        fields.volumeId,
        fields.title,
        fields.content,
        fields.wordCount,
        fields.sortOrder,
        fields.createdAt,
        fields.updatedAt,
        change.rev,
      ],
    );
  }
  return "applied";
}

/** 电脑端只读快照（设定速查 + 审校意见）：整包落库覆盖，墓碑标记删除；手机端不写。 */
async function applyNovelCompanionChange(
  db: SQLiteDatabase,
  change: Change,
): Promise<ApplyOutcome> {
  const existing = await db.getFirstAsync<{ server_rev: number; deleted_at: number | null }>(
    "SELECT server_rev, deleted_at FROM novel_companion_snapshots WHERE project_id = ?",
    [change.id],
  );
  if (change.deleted) {
    if (!existing) return "skipped";
    if (change.rev <= existing.server_rev) return "skipped";
    await db.runAsync(
      "UPDATE novel_companion_snapshots SET deleted_at = ?, server_rev = ? WHERE project_id = ?",
      [Date.now(), change.rev, change.id],
    );
    return "deleted";
  }
  if (existing && change.rev <= existing.server_rev) return "skipped";
  const payload = change.fields.payload;
  if (typeof payload !== "string" || payload.length > 2_000_000) return "skipped";
  const generatedAt = Number(change.fields.generatedAt);
  if (!Number.isFinite(generatedAt) || generatedAt < 0) return "skipped";
  await db.runAsync(
    `INSERT INTO novel_companion_snapshots (project_id, payload, generated_at, server_rev, deleted_at)
     VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT(project_id) DO UPDATE SET
       payload = excluded.payload,
       generated_at = excluded.generated_at,
       server_rev = excluded.server_rev,
       deleted_at = NULL`,
    [change.id, payload, Math.floor(generatedAt), change.rev],
  );
  return "applied";
}

function applyBasicChange(db: SQLiteDatabase, change: Change): Promise<ApplyOutcome> {
  switch (change.entity) {
    case "task": return applyTaskChange(db, change);
    case "note": return applyNoteChange(db, change);
    case "capture": return applyCaptureChange(db, change);
    case "novel_project": return applyNovelProjectChange(db, change);
    case "novel_volume": return applyNovelVolumeChange(db, change);
    case "novel_chapter": return applyNovelChapterChange(db, change);
    case "novel_companion": return applyNovelCompanionChange(db, change);
    default: return Promise.resolve("skipped");
  }
}

/**
 * pull 方向遇到「同名商品但不同 ID」时写入与 push 冲突同一张表，
 * 让冲突页可以用同一套机制展示，并提供「关联到桌面商品并保留本机购买历史」。
 * 这里不占用 outbox：本地可能有 pending_outbox 的延后同理，等 push 自己产生冲突。
 */
async function recordPullLifeConflict(
  db: SQLiteDatabase,
  change: Change,
): Promise<void> {
  const opId = `pull:${change.entity}:${change.id}:${change.rev}`;
  const now = Date.now();
  await db.runAsync(
    "DELETE FROM sync_conflicts WHERE entity = ? AND target_id = ? AND reason = ?",
    [change.entity, change.id, "life_item_name_conflict"],
  );
  await db.runAsync(
    `INSERT OR REPLACE INTO sync_conflicts
       (op_id, entity, target_id, reason, server_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      opId,
      change.entity,
      change.id,
      "life_item_name_conflict",
      JSON.stringify(change),
      now,
    ],
  );
}

/**
 * 应用一页 pull 变更。
 *
 * 同一记录在日志里可能出现多次（更新数次），按顺序应用即可；服务端游标保证不漏页。
 * 生活实体不再把所有异常都当成无害 skipped：依赖未到、本地未发送修改、同名冲突等
 * 会写入 life_sync_deferred，游标可以推进，但变更不会丢；依赖到达后自动重放。
 */
export async function applyPullChanges(
  changes: readonly Change[],
  retryAfterPush?: Set<number>,
): Promise<PullApplyResult> {
  const db = getDatabase();
  const result: PullApplyResult = {
    applied: 0,
    deleted: 0,
    stale: 0,
    deferred: 0,
    rejected: 0,
    skipped: 0,
  };
  // 本页出现的记录即使此前被延后，也不能在重放阶段再次计数：
  // 否则「旧延后行 + 同一记录的新版本」会被算成两次（applied + stale）。
  const pulledLifeKeys = new Set(
    changes
      .filter((change) => isLifeEntity(change.entity))
      .map((change) => `${change.entity}:${change.id}`),
  );

  // 外键顺序：生活实体必须 item → event → event_item → link 应用；
  // 其他实体保持原有 seq 顺序。Array#sort 是稳定的，同实体内部不会打乱。
  const lifeRank: Record<string, number> = {
    life_item: 0,
    life_event: 1,
    life_event_item: 2,
    life_document_link: 3,
  };
  const ordered = [...changes].sort((left, right) => {
    const leftRank = lifeRank[left.entity] ?? 4;
    const rightRank = lifeRank[right.entity] ?? 4;
    return leftRank - rightRank;
  });

  await db.withTransactionAsync(async () => {
    for (const change of ordered) {
      // novel_mobile_intake 只 push 不 pull：即使服务端下发也按无操作处理，不占用 outbox 守卫或游标重放。
      if (change.entity === NOVEL_INTAKE_ENTITY) {
        result.skipped += 1;
        continue;
      }
      if (isLifeEntity(change.entity)) {
        const outcome = await applyLifeChange(db, change);
        if (outcome.status === "applied") {
          result.applied += 1;
        } else if (outcome.status === "deleted") {
          result.deleted += 1;
        } else if (outcome.status === "stale") {
          result.stale += 1;
        } else if (outcome.status === "deferred") {
          result.deferred += 1;
          await recordDeferredLifeChange(db, change, outcome.reason);
          if (outcome.reason === "name_conflict") {
            await recordPullLifeConflict(db, change);
          } else if (outcome.reason === "pending_outbox") {
            await refreshConflictInTx(db, change);
          }
        } else {
          result.rejected += 1;
          await recordDeferredLifeChange(db, change, "invalid");
        }
        continue;
      }

      const state = await outboxState(db, change.entity, change.id);
      if (state !== undefined) {
        if (state === "conflict") await refreshConflictInTx(db, change);
        // 未决冲突不会在 push 后解锁。仅将本轮可能收到回执的变更留给第二次 pull 统计。
        if (retryAfterPush && (state === "pending" || state === "failed")) retryAfterPush.add(change.rev);
        else result.skipped += 1;
        continue;
      }
      const outcome = await applyBasicChange(db, change);
      if (outcome === "applied") result.applied += 1;
      else if (outcome === "deleted") result.deleted += 1;
      else result.skipped += 1;
    }

    // 无新变更也要重放旧延后项：手动同步可在依赖已到达后自愈。
    // 本页已覆盖的记录由上面的正常应用负责，重放只清理旧行、不重复计数。
    const retried = await retryDeferredLifeChangesInTx(db, pulledLifeKeys);
    result.applied += retried.applied;
    result.deleted += retried.deleted;
    result.stale += retried.stale;
  });

  return result;
}

interface OutboxRow {
  op_id: string;
  entity: string;
  target_id: string;
  base_rev: number;
  payload: string;
}

interface PendingGroup {
  outboxOpIds: string[];
  entity: SyncEntity;
  targetId: string;
  baseRev: number;
  deleted: boolean;
  /** 最新一行 outbox payload：novel_draft 直接从这里读取快照补丁。 */
  payload: string;
  /** 合并后的改动前基线：每个字段保留最早一行 outbox 记录的值 */
  baseFields: SyncPatch;
  /** baseRev>0 且组内每条非删除 outbox 行都带合法非空 base_fields 时才为 true */
  baseFieldsComplete: boolean;
}

/** 解析 outbox payload 中的改动前基线；类型非法/缺失返回 null（不冒险自动合并） */
function parseBaseFieldsPayload(raw: string): SyncPatch | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const base = (parsed as { base_fields?: unknown }).base_fields;
    if (typeof base !== "object" || base === null || Array.isArray(base)) return null;
    // 复用协议层校验：只接受 PatchValue 类型；抛错时整体丢弃基线
    return buildPatchPayload(base);
  } catch {
    return null;
  }
}

/** 把后续 outbox 行的基线并入组：同字段以首次记录为准，任何一行缺基线即整组不可自动合并 */
function mergeRowBaseFields(group: PendingGroup, rowBase: SyncPatch | null): void {
  if (!rowBase || Object.keys(rowBase).length === 0) {
    group.baseFieldsComplete = false;
    return;
  }
  for (const [key, value] of Object.entries(rowBase)) {
    if (!Object.prototype.hasOwnProperty.call(group.baseFields, key)) {
      group.baseFields[key] = value;
    }
  }
}

/** 手机端可写实体：小说三表只读副本不参与 outbox / 冲突写回，不能套本地写回 SQL。 */
type WritableSyncEntity = Exclude<
  SyncEntity,
  | "novel_project"
  | "novel_volume"
  | "novel_chapter"
  | "novel_companion"
  | "novel_draft"
  | "novel_progress"
  | "novel_mobile_intake"
  | "novel_annotation"
>;

function isSyncEntity(value: string): value is WritableSyncEntity {
  return (
    value === "task" ||
    value === "note" ||
    value === "capture" ||
    isLifeEntity(value)
  );
}

/** 解析 novel_draft outbox 行中保存的快照补丁；结构损坏时跳过该条，绝不推半截数据。 */
function parseNovelDraftSyncPatch(raw: string): SyncPatch | null {
  try {
    const parsed = JSON.parse(raw) as { type?: unknown; patch?: unknown };
    // The top-level discriminator is reserved even when its value is null,
    // unknown, or its v2 payload fails validation. Do not silently downcast.
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        Object.prototype.hasOwnProperty.call(parsed,"scopedDraftVersion") || parsed.type !== "create" || !parsed.patch) return null;
    if (typeof parsed.patch !== "object" || Array.isArray(parsed.patch)) return null;
    const patch = buildPatchPayload(parsed.patch);
    if (
      typeof patch.projectId !== "string" ||
      typeof patch.chapterId !== "string" ||
      typeof patch.title !== "string" ||
      typeof patch.content !== "string" ||
      typeof patch.draftSavedAt !== "number" ||
      typeof patch.sentAt !== "number"
    ) {
      return null;
    }
    if (patch.baseContent !== undefined && typeof patch.baseContent !== "string") return null;
    if (
      patch.reviewIssueIds !== undefined &&
      (!Array.isArray(patch.reviewIssueIds) ||
        !patch.reviewIssueIds.every((item) => typeof item === "string"))
    ) {
      return null;
    }
    return patch;
  } catch {
    return null;
  }
}

/** A valid legacy draft can be superseded, held or removed by its existing
 * v1 workflow. Anything unparseable or scoped-versioned stays intact for
 * independent recovery/receipt verification, never entering legacy groups. */
function isLegacyDraftRow(row:{payload:string;target_id:string}):boolean {
  const patch = parseNovelDraftSyncPatch(row.payload);
  return patch !== null && row.target_id === `${patch.projectId}:${patch.chapterId}`;
}

const NOVEL_PROGRESS_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isFiniteNonNegativeInteger(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

/** 解析 novel_progress outbox 行；字段不合法时跳过，避免发送半截位置。 */
function parseNovelProgressSyncPatch(raw: string): SyncPatch | null {
  try {
    const parsed = JSON.parse(raw) as { patch?: unknown };
    if (!parsed || typeof parsed !== "object" || !parsed.patch) return null;
    if (typeof parsed.patch !== "object" || Array.isArray(parsed.patch)) return null;

    const patch = buildPatchPayload(parsed.patch);
    if (
      typeof patch.projectId !== "string" ||
      !patch.projectId ||
      typeof patch.chapterId !== "string" ||
      typeof patch.chapterTitle !== "string" ||
      patch.chapterTitle.length > 240 ||
      (typeof patch.day !== "string" ||
        (patch.day.length > 0 && !NOVEL_PROGRESS_DAY_RE.test(patch.day))) ||
      (patch.mode !== "read" && patch.mode !== "edit") ||
      !isFiniteNonNegativeInteger(patch.paragraphIndex, 1_000_000) ||
      !isFiniteNonNegativeInteger(patch.percent, 100) ||
      !isFiniteNonNegativeInteger(patch.todayWords, 10_000_000) ||
      !isFiniteNonNegativeInteger(patch.updatedAt) ||
      patch.updatedAt <= 0
    ) {
      return null;
    }
    return patch;
  } catch {
    return null;
  }
}

/** 解析 novel_mobile_intake outbox 行里冻结的提交载荷；结构损坏时跳过，绝不推半截数据。 */
function parseNovelIntakeSyncPatch(raw: string): NovelIntakePatch | null {
  try {
    const parsed = JSON.parse(raw) as { type?: unknown; patch?: unknown };
    if (!parsed || typeof parsed !== "object" || parsed.type !== "create") return null;
    return parseNovelIntakePatch(parsed.patch);
  } catch {
    return null;
  }
}

/**
 * 把小说接力位置写入同步 outbox。
 *
 * target_id 固定为 projectId（不是 project:chapter）：同一本书的位置变化只保留最新
 * 完整 payload。push 成功后由通用 ack 结算删除该 target 的 outbox 行；失败/冲突保留。
 */
export async function queueNovelProgressSync(input: {
  projectId: string;
  chapterId: string;
  chapterTitle: string;
  paragraphIndex: number;
  mode: "read" | "edit";
  percent: number;
  day: string;
  updatedAt: number;
}, permit: NovelProgressPermit): Promise<Exclude<NovelProgressReportOutcome["delivery"], "local-only">> {
  if (!input.projectId || !input.chapterId || !NOVEL_PROGRESS_DAY_RE.test(input.day)) {
    throw new AppError("validation", "小说接力位置不合法");
  }
  if (permit.signal.aborted || permit.signal !== connectionSignal()) return "protected-scope";
  try {
    return await withSyncConnection<Exclude<NovelProgressReportOutcome["delivery"], "local-only">>(permit.signal, permit.connection, async (connection) => {
      const destination = novelDraftDestination(connection);
      if (!destination || !(await readToken()) || permit.signal.aborted) return "protected-scope";
      // One truly independent SQLite transaction for scope read-back and the
      // transport snapshot. No reads/writes via the shared main connection.
      const outcome = await withNovelProgressTransaction("接力位置", async (db) => {
        const target = await getNovelProgressScopeChapter(db,destination,input.projectId,input.chapterId);
        if (!target) return "protected-scope" as const;
        const patch = buildPatchPayload({
          projectId: input.projectId,
          chapterId: input.chapterId,
          chapterTitle: target.title.slice(0, 240),
          paragraphIndex: input.paragraphIndex,
          mode: input.mode,
          percent: input.percent,
          day: input.day,
          todayWords: await getNovelDailyWordsForDestination(input.projectId, destination, input.day, db),
          updatedAt: input.updatedAt,
        });
        const payload = JSON.stringify({ type: "create", patch, destination });
        if (!parseNovelProgressSyncPatch(payload)) throw new AppError("validation", "小说接力位置不合法");
        const applied = await saveNovelProgressForDestination(db,input.projectId,destination,{
          chapterId: input.chapterId,
          chapterTitle: target.title.slice(0, 240),
          paragraphIndex: input.paragraphIndex,
          mode: input.mode,
          percent: input.percent,
          updatedAt: input.updatedAt,
        });
        if (!applied) return "protected-newer" as const;

        const rows = await db.getAllAsync<{ op_id: string; state: string; payload: string }>(
          "SELECT op_id,state,payload FROM outbox WHERE entity='novel_progress' AND target_id=?",
          [input.projectId],
        );
        for (const row of rows) {
          if (row.state === "held") continue;
          if (storedNovelDraftDestination(row.payload) === destination) {
            const removed = await db.runAsync("DELETE FROM outbox WHERE op_id=?", [row.op_id]);
            if (removed.changes !== 1) throw new AppError("storage", "原有接力队列未安全替换");
            await db.runAsync("DELETE FROM sync_conflicts WHERE op_id=?", [row.op_id]);
          } else {
            const kept = await db.runAsync("UPDATE outbox SET state='held' WHERE op_id=?", [row.op_id]);
            if (kept.changes !== 1) throw new AppError("storage", "原有其他电脑的接力队列未安全保留");
          }
        }
        const opId = newId("op");
        const inserted = await db.runAsync(
          `INSERT INTO outbox (op_id,entity,target_id,base_rev,payload,created_at)
           VALUES (?, 'novel_progress', ?, 0, ?, ?)`,
          [opId, input.projectId, payload, Date.now()],
        );
        const queued = await db.getFirstAsync<{state:string;payload:string}>(
          "SELECT state,payload FROM outbox WHERE op_id=? AND entity='novel_progress' AND target_id=?",[opId,input.projectId]);
        if (inserted.changes !== 1 || queued?.state !== "pending" || queued.payload !== payload) {
          throw new AppError("storage", "接力位置尚未实际加入发送队列");
        }
        return "queued" as const;
      },permit.signal);
      return permit.signal.aborted ? "protected-scope" : outcome;
    });
  } catch (error) {
    if (isConnectionCancelled(error)) return "protected-scope";
    throw error;
  }
}

export interface NovelDraftSendPermit {
  connection: PairedConnection;
  signal: AbortSignal;
  mode: "explicit" | "auto";
  /** 仅来自可信新镜像的首次编辑。旧本机草稿/历史版本不得自行设置。 */
  freshSource: boolean;
  /** 已明确授权并被当前编辑器看到的上一条快照。防止旧回调覆盖更新后的快照。 */
  previousSentAt: number | null;
  /** Exact known record observed with the same source consent. Null means
   * the user saw no prior record, not that a damaged slot may be replaced. */
  previousRecord: Readonly<NovelDraftOutboxRecord> | null;
}

interface NovelDraftSendInput {
  projectId: string;
  chapterId: string;
  title: string;
  content: string;
  draftSavedAt: number;
  baseUpdatedAt: number | null;
  sentAt?: number;
  baseContent?: string;
  reviewIssueIds?: string[];
}

function assertDraftSource(signal:AbortSignal):void {
  if(signal.aborted || signal!==connectionSignal()) {
    throw new AppError("validation","配对已变化，原有草稿和发送记录已保留",undefined,"cancelled");
  }
}
async function readLegacyDraftOutboxRaw(db:SQLiteDatabase):Promise<string|null> {
  return (await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[NOVEL_DRAFT_OUTBOX_KEY]))?.value??null;
}
async function writeLegacyDraftOutboxRaw(db:SQLiteDatabase,previous:string|null,next:string):Promise<void> {
  if(!await compareAndSwapNovelLocalRaw(db,NOVEL_DRAFT_OUTBOX_KEY,previous,next) ||
    await readLegacyDraftOutboxRaw(db)!==next) {
    throw new AppError("conflict","原有本机发送记录已变化，未覆盖已有数据，请重新核对");
  }
}
function sameLegacyTransportSnapshot(patch:SyncPatch,record:Readonly<NovelDraftOutboxRecord>):boolean {
  return patch.projectId===record.projectId&&patch.chapterId===record.chapterId&&
    patch.title===record.title&&patch.content===record.content&&patch.draftSavedAt===record.draftSavedAt&&
    patch.sentAt===record.sentAt&&(patch.baseUpdatedAt??null)===record.baseUpdatedAt&&
    (patch.baseContent??"")===record.baseContent&&JSON.stringify(patch.reviewIssueIds??[])===JSON.stringify(record.reviewIssueIds);
}

/**
 * 同一配对下验证真实本机镜像归属、草稿快照与授权；KV 发送记录与传输队列
 * 同事务提交。旧信封/未知来源不自动投递，不猜测已经接收。
 */
export async function queueNovelDraftSync(input: NovelDraftSendInput, permit: NovelDraftSendPermit): Promise<NovelDraftOutboxRecord> {
  if(permit.previousRecord===undefined)throw new AppError("validation","缺少已核对的发送记录，请重新打开草稿");
  // Capture what the user actually saw before any FIFO wait.
  input={...input,reviewIssueIds:input.reviewIssueIds?[...input.reviewIssueIds]:undefined};
  permit={...permit,connection:{...permit.connection},previousRecord:permit.previousRecord?
    {...permit.previousRecord,reviewIssueIds:[...permit.previousRecord.reviewIssueIds]}:null};
  assertDraftSource(permit.signal);
  return withSyncConnection(permit.signal, permit.connection, async (connection) => {
    const destination = novelDraftDestination(connection);
    if (!destination || !(await readToken())) {
      throw new AppError("validation", "当前电脑授权不可用，草稿仅保留本机");
    }
    const db = getDatabase();
    let record!: NovelDraftOutboxRecord;
    await db.withTransactionAsync(async () => {
      assertDraftSource(permit.signal);
      // A volume tombstone can leave the raw chapter row alive. New sends
      // must use the same visibility predicate as the actual chapter catalog.
      const target = await db.getFirstAsync<{ id: string }>(
        `SELECT c.id FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
          WHERE p.id=? AND c.id=? AND p.deleted_at IS NULL AND p.status='active' AND ${VISIBLE_CHAPTER}`,
        [input.projectId, input.chapterId],
      );
      if (!target) throw new AppError("validation", "所选章节已不在当前电脑的有效小说目录中");
      const draft = getNovelDraft(await getNovelEditDrafts(), input.projectId, input.chapterId);
      if (!draft || draft.title !== input.title || draft.content !== input.content || draft.savedAt !== input.draftSavedAt) {
        throw new AppError("validation", "本机草稿已改变，请重新核对并提交");
      }
      const raw=await readLegacyDraftOutboxRaw(db);
      const slot=readLegacyDraftOutboxSlot(raw,input.projectId,input.chapterId);
      const previous=slot.record;
      if ((previous?.sentAt ?? null) !== permit.previousSentAt ||
        !sameLegacyDraftOutboxRecord(previous,permit.previousRecord)) {
        throw new AppError("validation", "发送记录已改变，请重新核对");
      }
      const priorAuthorized = previous?.destination === destination && previous.held !== true;
      if(slot.hasUnknownFields&&!priorAuthorized) {
        throw new AppError("validation","旧发送记录包含无法核验来源的扩展数据，已保留原记录，请先核对");
      }
      const freshVerified = permit.freshSource && (await loadNovelMirrorDestination()) === destination;
      if (permit.mode === "auto" && !priorAuthorized && !freshVerified) {
        throw new AppError("validation", "旧草稿仅保留本机，请先确认发送目标");
      }
      // 不把未知来源的基线正文及旧审校 ID 连同已确认发送的正文泄露到新授权。
      const baseUpdatedAt = priorAuthorized ? previous!.baseUpdatedAt : freshVerified ? input.baseUpdatedAt : null;
      const baseContent = priorAuthorized ? previous!.baseContent : freshVerified ? (input.baseContent ?? "") : "";
      const reviewIssueIds = freshVerified || priorAuthorized ? input.reviewIssueIds ?? [] : [];
      // This pure normalizer is used only on a fixed in-memory target, never
      // the entire historic map. Opaque application IDs stay in raw spans.
      const current:NovelDraftOutboxMap=previous?{slot:{chapter:{...previous,projectId:"slot",chapterId:"chapter"}}}:{};
      const next=upsertNovelDraftOutboxRecord(current,{
        ...input,projectId:"slot",chapterId:"chapter",destination,baseUpdatedAt,baseContent,reviewIssueIds,
      });
      const candidate=next?.slot?.chapter;
      if(!candidate)throw new AppError("validation","草稿快照不合法");
      record={...candidate,projectId:input.projectId,chapterId:input.chapterId};
      const nextRaw=slot.replace(record);
      assertDraftSource(permit.signal);
      const targetId = `${input.projectId}:${input.chapterId}`;
      const rows = await db.getAllAsync<{ op_id: string; payload: string; state: string }>(
        "SELECT op_id,payload,state FROM outbox WHERE entity='novel_draft' AND target_id=?", [targetId],
      );
      // 只替换同授权尚可发送的快照；隔离/历史快照不删，不能跨身份合并。
      for (const row of rows) {
        const oldPatch=parseNovelDraftSyncPatch(row.payload);
        if(!oldPatch)continue;
        if(oldPatch.projectId!==input.projectId||oldPatch.chapterId!==input.chapterId){
          // Distinct opaque chapter identities can have the same legacy
          // colon-delimited target. Never merge them into a deliverable group.
          if(row.state!=="held"&&storedNovelDraftDestination(row.payload)===destination)
            throw new AppError("conflict","本机旧发送队列目标存在歧义，原记录已保留");
          continue;
        }
        if (row.state !== "held" && storedNovelDraftDestination(row.payload) === destination) {
          // A conflicting orphan or different version must not be deleted
          // just because its composite target and computer ID happen to match.
          if(!previous||!priorAuthorized||!sameLegacyTransportSnapshot(oldPatch,previous)){
            throw new AppError("conflict","本机存在未核对的同章节发送记录，原有队列已保留");
          }
          if((await db.runAsync("DELETE FROM outbox WHERE op_id=?", [row.op_id])).changes!==1)
            throw new AppError("storage","未能完整替换本机发送队列");
          await db.runAsync("DELETE FROM sync_conflicts WHERE op_id=?", [row.op_id]);
          if(await db.getFirstAsync("SELECT op_id FROM sync_conflicts WHERE op_id=?",[row.op_id]))
            throw new AppError("storage","未能完整替换本机发送冲突");
        } else if (row.state !== "held") {
          if((await db.runAsync("UPDATE outbox SET state='held' WHERE op_id=?", [row.op_id])).changes!==1)
            throw new AppError("storage","未能隔离原有发送队列");
        }
      }
      const {projectId,chapterId,title,content,draftSavedAt,sentAt}=record;
      const patch=buildPatchPayload({
        projectId,chapterId,title,content,draftSavedAt,sentAt,baseUpdatedAt:record.baseUpdatedAt,
        ...(record.baseContent?{baseContent:record.baseContent}:{}),
        ...(record.reviewIssueIds.length?{reviewIssueIds:record.reviewIssueIds}:{}),
      });
      const opId=newId("op"),payload=JSON.stringify({type:"create",patch,destination});
      const insert=await db.runAsync(
        `INSERT INTO outbox (op_id,entity,target_id,base_rev,payload,created_at)
         VALUES (?, 'novel_draft', ?, 0, ?, ?)`,
        [opId,targetId,payload,Date.now()],
      );
      const inserted=await db.getFirstAsync<{payload:string;state:string}>(
        "SELECT payload,state FROM outbox WHERE op_id=? AND entity='novel_draft' AND target_id=?",[opId,targetId]);
      if(insert.changes!==1||inserted?.payload!==payload||inserted.state!=="pending")
        throw new AppError("storage","草稿尚未实际进入发送队列");
      await writeLegacyDraftOutboxRaw(db,raw,nextRaw);
      // Bind the original operation while its verified payload and source still exist.
      await bindLegacyDraftReceiptInTx(db,{op_id:opId,entity:"novel_draft",id:targetId,base_rev:0,patch},connection);
      // A pairing invalidation can occur while the transaction awaited its
      // native SQLite write. Throw before callback completion/COMMIT.
      assertDraftSource(permit.signal);
    });
    return record;
  });
}

/** 移除用户确认所见的本机发送记录；不可撤回电脑已收到的稿件。 */
export async function removeNovelDraftSync(projectId: string, chapterId: string, expected: NovelDraftOutboxRecord): Promise<void> {
  const signal=connectionSignal();
  expected={...expected,reviewIssueIds:[...expected.reviewIssueIds]};
  return withLocalConnectionQueue(async () => {
    assertDraftSource(signal);
    const db = getDatabase();
    await db.withTransactionAsync(async () => {
      assertDraftSource(signal);
      const raw=await readLegacyDraftOutboxRaw(db);
      const slot=readLegacyDraftOutboxSlot(raw,projectId,chapterId),current=slot.record;
      if(!current||!sameLegacyDraftOutboxRecord(current,expected)){
        throw new AppError("validation","发送记录已改变，请重新核对");
      }
      // Prepare deletion before touching any outbox rows, so unknown target
      // fields never become collateral loss.
      const nextRaw=slot.remove();
      const targetId = `${projectId}:${chapterId}`;
      const rows = await db.getAllAsync<{ op_id: string; payload: string; state:string }>(
        "SELECT op_id,payload,state FROM outbox WHERE entity='novel_draft' AND target_id=?",
        [targetId],
      );
      for (const row of rows) {
        const patch=parseNovelDraftSyncPatch(row.payload);
        if(!patch||patch.projectId!==projectId||patch.chapterId!==chapterId)continue;
        if (storedNovelDraftDestination(row.payload) === (expected.destination ?? null)) {
          if(!sameLegacyTransportSnapshot(patch,expected)){
            // Returning to A can leave older A snapshots held. They are
            // historic evidence, not the exact current version being removed.
            if(row.state==="held")continue;
            throw new AppError("conflict","本机存在未核对的同章节发送记录，原有队列已保留");
          }
          if(row.state==="held"&&expected.held!==true)continue;
          const removed = await db.runAsync(
            "DELETE FROM outbox WHERE op_id=? AND entity='novel_draft' AND target_id=?",
            [row.op_id, targetId],
          );
          if (removed.changes !== 1) throw new AppError("storage", "未能完整移除本机发送队列");
          // 冲突属于本次明确撤销的本机 op，不是整章或其他电脑的冲突。
          // 有冲突则同事务删除；无冲突（尚未回执）也是合法状态。
          await db.runAsync(
            "DELETE FROM sync_conflicts WHERE op_id=? AND entity='novel_draft' AND target_id=?",
            [row.op_id, targetId],
          );
          if (await db.getFirstAsync(
            "SELECT op_id FROM sync_conflicts WHERE op_id=? AND entity='novel_draft' AND target_id=?",
            [row.op_id, targetId],
          )) throw new AppError("storage", "未能完整移除本机发送冲突");
        }
      }
      await writeLegacyDraftOutboxRaw(db,raw,nextRaw);
      assertDraftSource(signal);
    });
  });
}

/**
 * 把 outbox 按「实体 + 记录」合并成 push 操作：同一条记录的多次编辑只发一次，
 * base_rev 取最早一次本地编辑时的服务端版本（冲突判定更保守）。
 * 按插入顺序取末行的 op_id，时钟回拨也不影响顺序。原样重试仍幂等，
 * 追加编辑后会换键，避免桌面端把已提交但回执丢失的旧操作当作新内容的确认。
 * 删除/转任务（promote）统一映射为墓碑。
 */
export async function buildPendingOps(connection?: PairedConnection | null): Promise<PendingOp[]> {
  const destination = novelDraftDestination(connection === undefined ? await loadConnection() : connection);
  const db = getDatabase();
  const rows = await db.getAllAsync<OutboxRow>(
    `SELECT op_id, entity, target_id, base_rev, payload
       FROM outbox
      WHERE entity IN ('task', 'note', 'capture', 'life_item', 'life_event',
                       'life_event_item', 'life_document_link', 'novel_draft',
                       'novel_progress', 'novel_mobile_intake')
        AND state IN ('pending', 'failed')
      ORDER BY rowid ASC`,
  );

  const groups = new Map<string, PendingGroup>();
  for (const row of rows) {
    // Verify BEFORE grouping to avoid mixing scoped/frozen versions with v1
    // rows at the same project:chapter, even when the newest row is valid v1.
    if (row.entity === "novel_draft" && !isLegacyDraftRow(row)) continue;
    if ((row.entity === "novel_draft" || row.entity === "novel_progress" || row.entity === NOVEL_INTAKE_ENTITY) &&
        (!destination || storedNovelDraftDestination(row.payload) !== destination)) continue;
    if (
      row.entity !== "novel_draft" &&
      row.entity !== "novel_progress" &&
      row.entity !== NOVEL_INTAKE_ENTITY &&
      !isSyncEntity(row.entity)
    ) {
      continue;
    }
    const key = `${row.entity}:${row.target_id}`;
    const type = payloadType(row.payload);
    const deleted = type === "delete" || type === "promote";
    const rowBase = deleted ? null : parseBaseFieldsPayload(row.payload);
    const existing = groups.get(key);
    if (existing) {
      if (deleted) existing.deleted = true;
      existing.outboxOpIds.push(row.op_id);
      existing.payload = row.payload;
      if (!deleted) mergeRowBaseFields(existing, rowBase);
      continue;
    }
    groups.set(key, {
      outboxOpIds: [row.op_id],
      entity: row.entity,
      targetId: row.target_id,
      baseRev: row.base_rev,
      deleted,
      payload: row.payload,
      baseFields: rowBase ? { ...rowBase } : {},
      baseFieldsComplete:
        !deleted &&
        row.base_rev > 0 &&
        rowBase !== null &&
        Object.keys(rowBase).length > 0,
    });
  }

  const ops: PendingOp[] = [];
  for (const group of groups.values()) {
    const push = (patch: SyncPatch, deleted = false): void => {
      const baseFields =
        !deleted &&
        (group.entity === "task" || group.entity === "note") &&
        group.baseRev > 0 &&
        group.baseFieldsComplete
          ? pickBaseFields(group.baseFields, Object.keys(patch))
          : null;
      ops.push({
        entity: group.entity,
        targetId: group.targetId,
        outboxOpIds: group.outboxOpIds,
        op: {
          op_id: group.outboxOpIds[group.outboxOpIds.length - 1],
          entity: group.entity,
          id: group.targetId,
          base_rev: group.baseRev,
          patch,
          ...(deleted ? { deleted: true } : {}),
          ...(baseFields && Object.keys(baseFields).length > 0
            ? { base_fields: baseFields }
            : {}),
        },
      });
    };

    if (group.deleted) {
      // 本地已删除：即使行已被软删除也要把墓碑发出去。
      push({}, true);
      continue;
    }

    if (group.entity === "novel_draft") {
      const draftPatch = parseNovelDraftSyncPatch(group.payload);
        if (draftPatch && group.targetId === `${draftPatch.projectId}:${draftPatch.chapterId}`) push(draftPatch);
      continue;
    }

    if (group.entity === "novel_progress") {
      // queueNovelProgressSync 已按 projectId 覆盖旧行；这里仍解析最新完整 payload，
      // 损坏时跳过，不影响同批 novel_draft 与其他实体。
      const progressPatch = parseNovelProgressSyncPatch(group.payload);
      if (progressPatch && group.targetId === progressPatch.projectId) push(progressPatch);
      continue;
    }

    if (group.entity === NOVEL_INTAKE_ENTITY) {
      // op_id 即记录 id，载荷必须与记录内的冻结副本（payload_hash）一致，且记录仍在 queued：
      // 换电脑后变 stale_pair 的记录即使重新配回原电脑也不再自动发出。
      const intakePatch = group.outboxOpIds.length === 1 && group.outboxOpIds[0] === group.targetId
        ? parseNovelIntakeSyncPatch(group.payload) : null;
      if (!intakePatch || group.baseRev !== 0) continue;
      const record = await db.getFirstAsync<{ payload_hash: string; delivery_state: string }>(
        "SELECT payload_hash, delivery_state FROM novel_intake_submissions WHERE id = ?", [group.targetId],
      );
      if (record?.delivery_state === "queued" && record.payload_hash === novelIntakeSnapshotHash(intakePatch)) push({ ...intakePatch });
      continue;
    }

    if (group.entity === "task") {
      const task = await db.getFirstAsync<{
        title: string;
        description: string;
        status: string;
        priority: number;
        category: string | null;
        tags: string | null;
        due_at: number | null;
        remind_at: number | null;
        advance_minutes: number | null;
        recurrence_rule: string | null;
        created_at: number;
        updated_at: number;
        completed_at: number | null;
        deleted_at: number | null;
      }>("SELECT * FROM tasks WHERE id = ?", [group.targetId]);

      if (!task || task.deleted_at != null) {
        // 本地删了但没有删除操作（异常状态）：跳过，避免把半截数据推上去。
        continue;
      }

      push(
        buildPatchPayload({
          title: task.title,
          description: task.description,
          status: task.status,
          priority: task.priority,
          category: task.category,
          tags: parseTags(task.tags),
          dueAt: task.due_at,
          remindAt: task.remind_at,
          advanceMinutes: task.advance_minutes,
          recurrenceRule: task.recurrence_rule,
          createdAt: task.created_at,
          completedAt: task.completed_at,
        }),
      );
      continue;
    }

    if (group.entity === "note") {
      const note = await db.getFirstAsync<{
        title: string;
        body: string;
        pinned: number;
        favorited: number;
        created_at: number;
        deleted_at: number | null;
      }>("SELECT * FROM notes WHERE id = ?", [group.targetId]);

      if (!note || note.deleted_at != null) continue;
      push(
        buildPatchPayload({
          title: note.title,
          body: note.body,
          pinned: note.pinned === 1,
          favorited: note.favorited === 1,
          createdAt: note.created_at,
        }),
      );
      continue;
    }

    if (isLifeEntity(group.entity)) {
      const patch = await buildLifePatch(db, group.entity, group.targetId);
      if (!patch) continue;
      push(patch);
      continue;
    }

    const capture = await db.getFirstAsync<{
      client_id: string;
      content: string;
      kind: string;
      created_at: number;
      deleted_at: number | null;
    }>("SELECT * FROM captures WHERE id = ?", [group.targetId]);

    if (!capture || capture.deleted_at != null) continue;
    push(
      buildPatchPayload({
        clientId: capture.client_id,
        content: capture.content,
        kind: capture.kind,
        createdAt: capture.created_at,
      }),
    );
  }

  return ops;
}

function payloadType(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { type?: unknown };
    return typeof parsed.type === "string" ? parsed.type : "";
  } catch {
    return "";
  }
}

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : [];
  } catch {
    return [];
  }
}

/** op_id 是 outbox 全局主键。分批绑定，长时间离线积压也不逐行跨原生桥。 */
async function settleOutboxRows(
  db: SQLiteDatabase,
  ids: readonly string[],
  outcome: "ack" | "conflict",
): Promise<number> {
  const action = outcome === "ack" ? "DELETE FROM outbox" : "UPDATE outbox SET state = 'conflict'";
  const batchSize = 500;
  let changed = 0;
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    const placeholders = batch.map(() => "?").join(",");
    // Check physical rows again inside the settlement transaction. A stale or
    // corrupted PendingOp must not acknowledge/delete a scoped draft row.
    const drafts = await db.getAllAsync<{target_id:string;payload:string}>(
      `SELECT target_id,payload FROM outbox WHERE entity='novel_draft' AND op_id IN (${placeholders})`,batch,
    );
    if (drafts.some(row => !isLegacyDraftRow(row))) {
      throw new AppError("validation","受保护草稿不能由旧同步结算，原记录已保留",undefined,"scoped_draft_transport_guard");
    }
    if (outcome === "ack") {
      // 解除配对可能留下没有冲突记录的旧守卫。仅在同目标的后续写入仍在本批且已确认时解除。
      await db.runAsync(
        `WITH sent AS (
           SELECT entity, target_id, MAX(rowid) AS latest FROM outbox
            WHERE op_id IN (${placeholders}) AND state IN ('pending','failed') GROUP BY entity, target_id
         )
         DELETE FROM outbox WHERE rowid IN (
           SELECT old.rowid FROM sent JOIN outbox old
             ON old.entity = sent.entity AND old.target_id = sent.target_id AND old.rowid < sent.latest
             LEFT JOIN sync_conflicts c ON c.entity = old.entity AND c.target_id = old.target_id
            WHERE old.entity NOT IN ('novel_draft','novel_progress') AND old.state = 'conflict' AND c.op_id IS NULL
         )`,
        batch,
      );
    }
    const result = await db.runAsync(
      `${action} WHERE state IN ('pending', 'failed') AND op_id IN (${placeholders})`,
      batch,
    );
    changed += result.changes;
  }
  return changed;
}

/** 只结算收到回执的快照成员。冲突留给用户决定，不覆盖在途编辑。 */
export async function settlePush(
  result: PushResult,
  pending: readonly PendingOp[],
  connection?:PairedConnection,
): Promise<number> {
  const db = getDatabase();
  let confirmedDraftReceipts = 0;
  const byOpId = new Map(pending.map((item) => [item.op.op_id, item]));

  const acked = result.ack.flatMap((id) => byOpId.get(id)?.outboxOpIds ?? []);

  await db.withTransactionAsync(async () => {
    await settleOutboxRows(db, acked, "ack");
    // novel_mobile_intake：ACK 只把同一 id 的 queued 记录转为 delivered（outbox 行照常删除，记录永不删除）。
    for (const item of pending) {
      if (item.entity === NOVEL_INTAKE_ENTITY && result.ack.includes(item.op.op_id)) {
        await settleNovelIntakeInTx(db, item.op.op_id, "delivered", item.op.patch.clientSentAt);
      }
      if(connection && item.entity==="novel_draft" && item.outboxOpIds.length===1 &&
        item.outboxOpIds[0]===item.op.op_id && result.ack.includes(item.op.op_id) &&
        await acknowledgeLegacyDraftReceiptInTx(db,item.op,connection)) confirmedDraftReceipts++;
    }
    for (const conflict of result.conflicts) {
      const item = byOpId.get(conflict.op_id);
      if (!item) continue;
      // 冲突不删 outbox，改置 state='conflict' 守卫：
      // - pull 继续跳过该记录，本地未决版本不被服务端版本覆盖（等用户决定）；
      // - buildPendingOps 只取 pending/failed，不会把冲突记录反复重发；
      // - 用户在冲突页「采用桌面端 / 保留本机」时再清理守卫行（见 resolve*）。
      // 2026-11-12 修复：原先冲突即删 outbox，随后引擎的再 pull 会用服务端
      // 版本静默覆盖本地未决修改，「保留本机」实际无本机可保留。
      if (!(await settleOutboxRows(db, item.outboxOpIds, "conflict"))) continue;
      await db.runAsync(
        `INSERT OR REPLACE INTO sync_conflicts
           (op_id, entity, target_id, reason, server_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          conflict.op_id,
          item.entity,
          item.targetId,
          conflict.reason,
          conflict.server_record ? JSON.stringify(conflict.server_record) : null,
          Date.now(),
        ],
      );
      if (item.entity === NOVEL_INTAKE_ENTITY) await settleNovelIntakeInTx(db, item.op.op_id, "conflict");
    }
  });
  return confirmedDraftReceipts;
}

// 一条记录只展示最新可处理的冲突；同名商品关联有独立的解决路径。
// An unexpected old conflict record for a protected draft is recovery
// evidence, not a conflict the legacy page can safely resolve. Filter BEFORE
// grouping so a later protected conflict cannot hide a valid v1 one.
const CURRENT_CONFLICT_IDS = `SELECT MAX(rowid) FROM sync_conflicts
  WHERE NOT (entity='novel_draft' AND op_id IN (SELECT value FROM json_each(?)))
  GROUP BY entity, target_id, reason = 'life_item_name_conflict'`;

async function protectedDraftConflictIds(db:SQLiteDatabase):Promise<string> {
  const rows=await db.getAllAsync<{op_id:string;target_id:string;payload:string}>(
    "SELECT op_id,target_id,payload FROM outbox WHERE entity='novel_draft'",
  );
  return JSON.stringify(rows.filter(row=>!isLegacyDraftRow(row)).map(row=>row.op_id));
}

export async function listSyncConflicts(): Promise<SyncConflictRow[]> {
  const db = getDatabase();
  return db.getAllAsync<SyncConflictRow>(
    `SELECT * FROM sync_conflicts WHERE rowid IN (${CURRENT_CONFLICT_IDS}) ORDER BY rowid DESC`,
    [await protectedDraftConflictIds(db)],
  );
}

export async function countSyncConflicts(): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (${CURRENT_CONFLICT_IDS})`,
    [await protectedDraftConflictIds(db)],
  );
  return row?.n ?? 0;
}

/** 可发送操作与已 ACK、待权威回读的批注分开统计。 */
export async function countPendingSyncWork(): Promise<{
  pendingOps: number; annotationSendable: number; annotationReadbackPending: number; annotationVerified: boolean;
  annotationConflicts: number; annotationKindBlocked: number;
  annotationKindCapability: "unknown" | "unsupported" | "supported"; protectedDrafts: number;
}> {
  const signal = connectionSignal();
  const db = getDatabase();
  const destination = novelDraftDestination(await loadConnection());
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM outbox
      WHERE entity IN ('task', 'note', 'capture', 'life_item', 'life_event',
                       'life_event_item', 'life_document_link')
        AND state IN ('pending', 'failed')`,
  );
  const novelRows = await db.getAllAsync<{ entity: string; target_id: string; op_id: string; payload: string; state:string }>(
    `SELECT entity,target_id,op_id,payload,state FROM outbox WHERE entity='novel_draft' OR
      (entity IN ('novel_progress','novel_mobile_intake') AND state IN ('pending','failed'))`,
  );
  // Protected draft evidence belongs to local recovery, not the deliverable
  // queue. Report its size separately even if its old destination is unknown.
  const protectedDrafts=novelRows.filter(item=>item.entity==="novel_draft"&&!isLegacyDraftRow(item)).length;
  const eligible = destination ? novelRows.filter((item) => {
    if (item.state!=="pending" && item.state!=="failed") return false;
    if (storedNovelDraftDestination(item.payload) !== destination) return false;
    if (item.entity === "novel_progress") {
      const progress = parseNovelProgressSyncPatch(item.payload);
      return !!progress && progress.projectId === item.target_id;
    }
    if (item.entity === NOVEL_INTAKE_ENTITY) return !!parseNovelIntakeSyncPatch(item.payload) && item.op_id === item.target_id;
    return isLegacyDraftRow(item);
  }) : [];
  const annotation = await countCurrentAnnotationSyncWork(signal).catch(error => {
    if (signal.aborted || signal !== connectionSignal()) throw error;
    // An unavailable annotation aggregate cannot erase already verified generic work.
    return { verified: false, sendable: 0, awaitingReadback: 0, conflicts: 0, blockedKind: 0, kindCapability: "unknown" as const };
  });
  if (signal.aborted || signal !== connectionSignal()) {
    throw new AppError("validation", "同步来源已变化", undefined, "cancelled");
  }
  return { pendingOps: (row?.n ?? 0) + eligible.length + annotation.sendable,
    annotationSendable: annotation.sendable, annotationReadbackPending: annotation.awaitingReadback,
    annotationVerified: annotation.verified, annotationConflicts: annotation.conflicts,
    annotationKindBlocked: annotation.blockedKind, annotationKindCapability: annotation.kindCapability, protectedDrafts };
}

/** UI 的待发送计数不包含已确认发送、仅待回读的操作。 */
export async function countPendingSyncOps(): Promise<number> {
  return (await countPendingSyncWork()).pendingOps;
}

function parseServerRecord(raw: string | null): Change | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Change;
    return typeof value.rev === "number" && typeof value.id === "string" ? value : null;
  } catch {
    return null;
  }
}

const BASIC_TABLES = { task: "tasks", note: "notes", capture: "captures" };

/** 桌面端没有该记录时，「采用桌面端」等价于软删除本地副本。 */
async function softDeleteLocalCopy(entity: WritableSyncEntity, id: string): Promise<void> {
  if (isLifeEntity(entity)) return softDeleteLifeLocalCopy(entity, id);
  const now = Date.now();
  const dates = entity === "capture" ? "deleted_at = ?" : "deleted_at = ?, updated_at = ?";
  await getDatabase().runAsync(
    `UPDATE ${BASIC_TABLES[entity]} SET ${dates}, rev = rev + 1, server_rev = 0 WHERE id = ?`,
    entity === "capture" ? [now, id] : [now, now, id],
  );
}

/** 同名商品冲突：UI 用这个判断是否展示「关联到已有商品」。 */
export function isLifeNameConflict(conflict: SyncConflictRow): boolean {
  return conflict.reason === "life_item_name_conflict";
}

interface LifeItemRowForMerge {
  id: string;
  name: string;
  normalized_name: string;
  category: string;
  aliases: string;
  note: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  server_rev: number;
}

interface LifeEventItemRowForMerge {
  id: string;
  item_id: string | null;
  server_rev: number;
}

interface LifeLinkRowForMerge {
  id: string;
  document_ref: string;
  document_source: string;
  server_rev: number;
}

export async function requeueCurrentVersion(
  db: SQLiteDatabase,
  entity: SyncEntity,
  targetId: string,
  baseRev: number,
  now: number,
  type: "create" | "update" | "delete" = baseRev > 0 ? "update" : "create",
): Promise<void> {
  await db.runAsync(
    "DELETE FROM outbox WHERE entity = ? AND target_id = ? AND state IN ('pending','failed','conflict')",
    [entity, targetId],
  );
  await db.runAsync(
    `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      newId("op"),
      entity,
      targetId,
      baseRev,
      JSON.stringify({ type }),
      now,
    ],
  );
}

/**
 * 解决「同名商品不同 ID」：
 * - 目标 = 服务端已有的商品（冲突 server_json 的 id）；
 * - 源 = 本机同归一名的活动商品；
 * - 保留两端购买事件与名称/日期/金额快照，把本机明细 item_id 重映射到目标商品；
 * - 商品级票据关联改挂目标；源商品软删并清掉其待发送写操作；
 * - 明细/关联重新入队 update，待下一次同步让桌面端也完成关联。
 * 不自动合并规格不同的商品：只有 normalized_name 完全相同才会走到这里。
 */
export async function resolveLifeNameConflict(conflict: SyncConflictRow): Promise<void> {
  if (!isLifeNameConflict(conflict)) {
    throw new Error("不是同名商品冲突");
  }
  const change = parseServerRecord(conflict.server_json);
  if (!change || change.entity !== "life_item") {
    throw new Error("冲突缺少桌面端商品记录，无法关联");
  }
  const targetId = change.id;
  const normalized = asString(change.fields.normalizedName);
  const db = getDatabase();
  const now = Date.now();

  await db.withTransactionAsync(async () => {
    let source = await db.getFirstAsync<LifeItemRowForMerge>(
      "SELECT * FROM life_items WHERE id = ?",
      [conflict.target_id],
    );
    if (!source || source.deleted_at != null || source.id === targetId) {
      source =
        (await db.getFirstAsync<LifeItemRowForMerge>(
          `SELECT * FROM life_items
            WHERE deleted_at IS NULL AND normalized_name = ? AND id <> ?
            LIMIT 1`,
          [normalized, targetId],
        )) ?? null;
    }

    let links: LifeLinkRowForMerge[] = [];
    let rows: LifeEventItemRowForMerge[] = [];
    if (source && source.id !== targetId) {
      links = await db.getAllAsync<LifeLinkRowForMerge>(
        `SELECT id, document_ref, document_source, server_rev
           FROM life_document_links
          WHERE owner_type = 'item' AND owner_id = ? AND deleted_at IS NULL`,
        [source.id],
      );
      rows = await db.getAllAsync<LifeEventItemRowForMerge>(
        "SELECT id, item_id, server_rev FROM life_event_items WHERE item_id = ?",
        [source.id],
      );

      // 先软删源商品释放唯一索引，再落目标商品；明细的 item_id 有外键，
      // 必须在目标商品存在后才能重映射，否则会 FOREIGN KEY constraint failed。
      await db.runAsync(
        `UPDATE life_items SET deleted_at = ?, updated_at = ?, rev = rev + 1, server_rev = 0
          WHERE id = ?`,
        [now, now, source.id],
      );
      await db.runAsync(
        "DELETE FROM outbox WHERE entity = 'life_item' AND target_id = ?",
        [source.id],
      );
      await db.runAsync(
        "DELETE FROM sync_conflicts WHERE entity = 'life_item' AND target_id = ?",
        [source.id],
      );
      await clearDeferredLifeChangeForTarget(db, source.id);
      // 源商品如果已经同步到桌面，必须发删除墓碑，否则下次 pull 仍会把它拉回来。
      if ((source.server_rev ?? 0) > 0) {
        await db.runAsync(
          `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
           VALUES (?, 'life_item', ?, ?, '{"type":"delete"}', ?)`,
          [newId("op"), source.id, source.server_rev, now],
        );
      }
    }

    // 把桌面端商品记录落到本机（可能是新 ID；随后把本地明细/关联重映射到它）。
    const name = asString(change.fields.name, normalized);
    const category = asString(change.fields.category);
    const aliases = JSON.stringify(
      Array.isArray(change.fields.aliases)
        ? change.fields.aliases.filter((value): value is string => typeof value === "string")
        : [],
    );
    const note = asString(change.fields.note);
    const createdAt = asNumber(change.fields.createdAt, now);
    const updatedAt = asNumber(change.fields.updatedAt, createdAt);
    await db.runAsync(
      `INSERT INTO life_items (id, name, normalized_name, category, aliases, note,
                               created_at, updated_at, deleted_at, rev, server_rev)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         normalized_name = excluded.normalized_name,
         category = excluded.category,
         aliases = excluded.aliases,
         note = excluded.note,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at,
         deleted_at = NULL,
         rev = life_items.rev + 1,
         server_rev = excluded.server_rev`,
      [
        targetId,
        name,
        normalized,
        category,
        aliases,
        note,
        createdAt,
        updatedAt,
        change.rev,
      ],
    );

    // 商品级票据关联：目标已有同一文件时只保留目标那条并给源关联发删除墓碑，
    // 否则改挂到目标；两种情况都不复制或删除原图。
    for (const link of links) {
      const duplicate = await db.getFirstAsync<{ id: string }>(
        `SELECT id FROM life_document_links
          WHERE deleted_at IS NULL AND owner_type = 'item' AND owner_id = ?
            AND document_ref = ? AND document_source = ? AND id <> ? LIMIT 1`,
        [targetId, link.document_ref, link.document_source, link.id],
      );
      if (duplicate) {
        await db.runAsync(
          `UPDATE life_document_links
              SET deleted_at = ?, updated_at = ?, rev = rev + 1
            WHERE id = ?`,
          [now, now, link.id],
        );
        await db.runAsync(
          "DELETE FROM outbox WHERE entity = 'life_document_link' AND target_id = ?",
          [link.id],
        );
        await db.runAsync(
          `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
           VALUES (?, 'life_document_link', ?, ?, '{"type":"delete"}', ?)`,
          [newId("op"), link.id, link.server_rev ?? 0, now],
        );
      } else {
        await db.runAsync(
          `UPDATE life_document_links
              SET owner_id = ?, updated_at = ?, rev = rev + 1
            WHERE id = ?`,
          [targetId, now, link.id],
        );
        await requeueCurrentVersion(db, "life_document_link", link.id, link.server_rev ?? 0, now);
      }
    }

    // 购买明细指到目标商品；名称快照、日期、金额与单位保持原样。
    for (const row of rows) {
      await db.runAsync(
        "UPDATE life_event_items SET item_id = ?, updated_at = ?, rev = rev + 1 WHERE id = ?",
        [targetId, now, row.id],
      );
      await requeueCurrentVersion(db, "life_event_item", row.id, row.server_rev ?? 0, now);
      await db.runAsync(
        "DELETE FROM sync_conflicts WHERE entity = 'life_event_item' AND target_id = ?",
        [row.id],
      );
    }

    await db.runAsync(
      "DELETE FROM outbox WHERE entity = 'life_item' AND target_id = ? AND state = 'conflict'",
      [targetId],
    );
    await clearDeferredLifeChangeForTarget(db, targetId);
    await db.runAsync("DELETE FROM sync_conflicts WHERE op_id = ?", [conflict.op_id]);
    await db.runAsync(
      "DELETE FROM sync_conflicts WHERE entity = 'life_item' AND target_id = ? AND reason = ?",
      [targetId, "life_item_name_conflict"],
    );
  });
}

const ORDINARY_CONFLICT = "entity = ? AND target_id = ? AND reason <> 'life_item_name_conflict'";

/** 游标推进前只更新待决定的桌面快照，本机内容、冲突守卫与同名商品关联保持不变。 */
async function refreshConflictInTx(db: SQLiteDatabase, change: Change): Promise<void> {
  const row = await db.getFirstAsync<SyncConflictRow>(
    `SELECT * FROM sync_conflicts c WHERE ${ORDINARY_CONFLICT} AND EXISTS (
       SELECT 1 FROM outbox WHERE entity = c.entity AND target_id = c.target_id AND state = 'conflict'
     ) ORDER BY rowid DESC LIMIT 1`,
    [change.entity, change.id],
  );
  if (!row || (parseServerRecord(row.server_json)?.rev ?? 0) >= change.rev) return;
  const reason = ["revision_mismatch", "deleted_on_server", "record_missing"].includes(row.reason)
    ? (change.deleted ? "deleted_on_server" : "revision_mismatch")
    : row.reason;
  await db.runAsync(
    "UPDATE sync_conflicts SET server_json = ?, reason = ? WHERE op_id = ?",
    [JSON.stringify(change), reason, row.op_id],
  );
}

/** 同一记录可能多次收到冲突。只接受最新快照，处理失败时随业务写入一同回滚。 */
export async function takeConflictInTx(db: SQLiteDatabase, conflict: SyncConflictRow): Promise<Change | null> {
  const params = [conflict.entity, conflict.target_id];
  const latest = await db.getFirstAsync<SyncConflictRow>(
    `SELECT * FROM sync_conflicts WHERE ${ORDINARY_CONFLICT} ORDER BY rowid DESC LIMIT 1`,
    params,
  );
  if (latest?.op_id !== conflict.op_id || latest.server_json !== conflict.server_json || latest.reason !== conflict.reason) {
    throw new Error("冲突已更新，请重新打开冲突页处理最新记录");
  }
  const change = parseServerRecord(latest.server_json);
  if (latest.server_json !== null && (change?.id !== latest.target_id || change.entity !== latest.entity)) {
    throw new Error("冲突记录与桌面端版本不匹配，请重新同步");
  }
  await db.runAsync(`DELETE FROM sync_conflicts WHERE ${ORDINARY_CONFLICT}`, params);
  return change;
}

/** 采用桌面端版本必须实际写入。新的本机编辑不能被旧冲突覆盖。 */
export async function resolveConflictWithServer(conflict: SyncConflictRow): Promise<void> {
  const db = getDatabase();
  const { entity, target_id: id } = conflict;
  if (!isSyncEntity(entity)) throw new Error("无法识别冲突记录类型");
  await db.withTransactionAsync(async () => {
    const change = await takeConflictInTx(db, conflict);
    await db.runAsync(
      "DELETE FROM outbox WHERE entity = ? AND target_id = ? AND state = 'conflict'",
      [entity, id],
    );
    if ((await outboxState(db, entity, id)) !== undefined) {
      throw new Error("本机还有新编辑，请先重新同步或选择保留本机");
    }
    if (!change) {
      if (conflict.reason !== "record_missing") throw new Error("缺少桌面端版本，请重新同步");
      await softDeleteLocalCopy(entity, id);
      return;
    }
    const status = isLifeEntity(entity)
      ? (await applyLifeChange(db, change)).status
      : await applyBasicChange(db, change);
    if (status !== "applied" && status !== "deleted") throw new Error("桌面端版本未能应用，请重新同步");
    if (isLifeEntity(entity)) await clearDeferredLifeChangeForTarget(db, id);
    await retryDeferredLifeChangesInTx(db);
  });
}

async function isLocalDeleted(db: SQLiteDatabase, entity: WritableSyncEntity, id: string): Promise<boolean> {
  if (isLifeEntity(entity)) return isLifeLocalDeleted(entity, id);
  const row = await db.getFirstAsync<{ deleted_at: number | null }>(
    `SELECT deleted_at FROM ${BASIC_TABLES[entity]} WHERE id = ?`,
    [id],
  );
  return !row || row.deleted_at != null;
}

/**
 * 保留本机版本：把本地 server_rev 对齐到冲突里的服务端版本，并重新入队一次写操作。
 * 桌面已硬删任务或笔记时，保留本机需按基线 0 重建；本机仍记住墓碑版本以免旧日志回退。
 * 若期间桌面端又改过，会再次产生冲突而不是静默覆盖。
 */
export async function resolveConflictWithLocal(conflict: SyncConflictRow): Promise<void> {
  const entity = conflict.entity;
  // 小说草稿与接力位置是独立传输快照，不是 task/note 的可重建实体。
  // 不能掉进未知遗留实体分支：删掉冲突但仍将 outbox 留在 conflict，调用方会虚报重发成功。
  // 用户应从原小说功能重新核对当前来源和目标，原队列及冲突不得在此被更改。
  if (entity === "novel_draft") {
    throw new AppError("validation", "这里不能直接重发小说草稿，请在小说编辑器确认当前电脑和草稿后再次发送；本次未改动本机记录");
  }
  if (entity === "novel_progress") {
    throw new AppError("validation", "这里不能直接重发小说接力位置，请先同步核对作品与章节，再从阅读或编辑页更新接力位置；本次未改动本机记录");
  }
  if (entity === NOVEL_INTAKE_ENTITY) {
    throw new AppError("validation", "这里不能直接重发小说摘录提交，请在摘录页确认当前电脑后重新创建提交；本次未改动本机记录");
  }
  if (!isSyncEntity(entity)) {
    // 未知实体（旧版本遗留）：没有可重建的本地写路径，只清掉冲突记录。
    await getDatabase().runAsync("DELETE FROM sync_conflicts WHERE op_id = ?", [conflict.op_id]);
    return;
  }

  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    const change = await takeConflictInTx(db, conflict);
    const baseRev = Math.max(change?.rev ?? 0, 0);
    const deleted = await isLocalDeleted(db, entity, conflict.target_id);
    if (isLifeEntity(entity)) {
      await prepareLifeLocalResolution(db, entity, conflict.target_id, baseRev);
    } else {
      await db.runAsync(`UPDATE ${BASIC_TABLES[entity]} SET server_rev = ? WHERE id = ?`, [
        baseRev,
        conflict.target_id,
      ]);
    }
    // 用户明确保留当前整条记录。合并旧待发编辑，否则下一轮会再次取到旧 base_rev。
    const recreate = !deleted && change?.deleted && (entity === "task" || entity === "note");
    await requeueCurrentVersion(db, entity, conflict.target_id, recreate ? 0 : baseRev, Date.now(), deleted ? "delete" : undefined);
  });
}
