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
import { NOVEL_SEARCH_HISTORY_KEY } from "./novels";
import { pickBaseFields } from "./outboxBase";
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

export async function loadSyncResult(): Promise<SyncLastResult | null> {
  const raw = await getSetting(LAST_RESULT_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<SyncLastResult>;
    if (typeof value.at !== "number") return null;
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
      error: typeof value.error === "string" ? value.error : undefined,
    };
  } catch {
    return null;
  }
}

export async function saveSyncResult(result: SyncLastResult): Promise<void> {
  await setSetting(LAST_RESULT_KEY, JSON.stringify(result));
}

/** 解除配对时清空游标、最近结果与待处理冲突（本机不再保留对端同步状态）。 */
export async function resetSyncState(): Promise<void> {
  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    await db.runAsync("DELETE FROM sync_conflicts");
    // 对端可能换成另一台桌面端：服务端 seq 不保证可比，全部清零后由下一次 pull 重建。
    await db.runAsync("UPDATE tasks SET server_rev = 0 WHERE server_rev <> 0");
    await db.runAsync("UPDATE notes SET server_rev = 0 WHERE server_rev <> 0");
    await db.runAsync("UPDATE captures SET server_rev = 0 WHERE server_rev <> 0");
    await db.runAsync(
      `UPDATE outbox SET base_rev = 0
        WHERE entity IN ('task', 'note', 'capture', 'life_item', 'life_event',
                         'life_event_item', 'life_document_link') AND base_rev <> 0`,
    );
    // 小说只读副本属于对端桌面端：解除配对后本机不再保留，换配对后由下一次 pull 重建。
    await db.runAsync("DELETE FROM novel_projects");
    await db.runAsync("DELETE FROM novel_volumes");
    await db.runAsync("DELETE FROM novel_chapters");
  await db.runAsync("DELETE FROM novel_companion_snapshots");
    // 本机阅读进度与最近搜索按本机记录，解除配对后已无意义，一并清掉避免换配对后残留。
    await db.runAsync("DELETE FROM kv WHERE key LIKE 'novel.lastRead.%' OR key = ?", [
      NOVEL_SEARCH_HISTORY_KEY,
    ]);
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
    const parsed = JSON.parse(raw) as { patch?: unknown };
    if (!parsed || typeof parsed !== "object" || !parsed.patch) return null;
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
  todayWords: number;
  updatedAt: number;
}): Promise<void> {
  if (!input.projectId) throw new Error("projectId 不能为空");
  if (input.chapterTitle.length > 240) {
    throw new Error("chapterTitle 最长 240 字符");
  }
  if (input.day && !NOVEL_PROGRESS_DAY_RE.test(input.day)) {
    throw new Error("day 必须是 YYYY-MM-DD 或空字符串");
  }

  const patch = buildPatchPayload({
    projectId: input.projectId,
    chapterId: input.chapterId,
    chapterTitle: input.chapterTitle,
    paragraphIndex: input.paragraphIndex,
    mode: input.mode,
    percent: input.percent,
    day: input.day,
    todayWords: input.todayWords,
    updatedAt: input.updatedAt,
  });

  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      "DELETE FROM outbox WHERE entity = 'novel_progress' AND target_id = ?",
      [input.projectId],
    );
    await db.runAsync(
      `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
       VALUES (?, 'novel_progress', ?, 0, ?, ?)`,
      [newId("op"), input.projectId, JSON.stringify({ type: "create", patch }), Date.now()],
    );
  });
}

/**
 * 把本章待接收草稿快照写入同步 outbox。
 *
 * 同一章只保留一条待发送快照（覆盖旧行）：已连接后自动同步只上传最新版本，
 * 断线时留在本机，重连 / 回前台自动补传；桌面端只进入「待接收草稿」收件箱，
 * 不会直接覆盖原稿。notifyLocalChange 由调用方在写库后触发防抖自动同步。
 */
export async function queueNovelDraftSync(input: {
  projectId: string;
  chapterId: string;
  title: string;
  content: string;
  draftSavedAt: number;
  baseUpdatedAt: number | null;
  sentAt: number;
  /** 编辑时电脑原稿正文基线（冲突三栏合并用；缺省不发送该字段，桌面端按无基线降级） */
  baseContent?: string;
  /** 关联的电脑端审校意见 id（手机审改回传） */
  reviewIssueIds?: string[];
}): Promise<void> {
  const db = getDatabase();
  const targetId = `${input.projectId}:${input.chapterId}`;
  const patch = buildPatchPayload({
    projectId: input.projectId,
    chapterId: input.chapterId,
    title: input.title,
    content: input.content,
    draftSavedAt: input.draftSavedAt,
    baseUpdatedAt: input.baseUpdatedAt,
    sentAt: input.sentAt,
    ...(typeof input.baseContent === "string" && input.baseContent.length > 0
      ? { baseContent: input.baseContent }
      : {}),
    ...(input.reviewIssueIds && input.reviewIssueIds.length > 0
      ? { reviewIssueIds: input.reviewIssueIds }
      : {}),
  });
  await db.withTransactionAsync(async () => {
    await db.runAsync("DELETE FROM outbox WHERE entity = 'novel_draft' AND target_id = ?", [
      targetId,
    ]);
    await db.runAsync(
      `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
       VALUES (?, 'novel_draft', ?, 0, ?, ?)`,
      [newId("op"), targetId, JSON.stringify({ type: "create", patch }), Date.now()],
    );
  });
}

/** 本机撤回待接收快照时同时移除尚未发送的草稿同步操作（已到桌面端的记录不越权撤回）。 */
export async function removeNovelDraftSync(projectId: string, chapterId: string): Promise<void> {
  await getDatabase().runAsync(
    "DELETE FROM outbox WHERE entity = 'novel_draft' AND target_id = ?",
    [`${projectId}:${chapterId}`],
  );
}

/**
 * 把 outbox 按「实体 + 记录」合并成 push 操作：同一条记录的多次编辑只发一次，
 * base_rev 取最早一次本地编辑时的服务端版本（冲突判定更保守）。
 * 按插入顺序取末行的 op_id，时钟回拨也不影响顺序。原样重试仍幂等，
 * 追加编辑后会换键，避免桌面端把已提交但回执丢失的旧操作当作新内容的确认。
 * 删除/转任务（promote）统一映射为墓碑。
 */
export async function buildPendingOps(): Promise<PendingOp[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<OutboxRow>(
    `SELECT op_id, entity, target_id, base_rev, payload
       FROM outbox
      WHERE entity IN ('task', 'note', 'capture', 'life_item', 'life_event',
                       'life_event_item', 'life_document_link', 'novel_draft',
                       'novel_progress')
        AND state IN ('pending', 'failed')
      ORDER BY rowid ASC`,
  );

  const groups = new Map<string, PendingGroup>();
  for (const row of rows) {
    if (
      row.entity !== "novel_draft" &&
      row.entity !== "novel_progress" &&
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
      if (draftPatch) push(draftPatch);
      continue;
    }

    if (group.entity === "novel_progress") {
      // queueNovelProgressSync 已按 projectId 覆盖旧行；这里仍解析最新完整 payload，
      // 损坏时跳过，不影响同批 novel_draft 与其他实体。
      const progressPatch = parseNovelProgressSyncPatch(group.payload);
      if (progressPatch) push(progressPatch);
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
            WHERE old.state = 'conflict' AND c.op_id IS NULL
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
): Promise<void> {
  const db = getDatabase();
  const byOpId = new Map(pending.map((item) => [item.op.op_id, item]));

  const acked = result.ack.flatMap((id) => byOpId.get(id)?.outboxOpIds ?? []);

  await db.withTransactionAsync(async () => {
    await settleOutboxRows(db, acked, "ack");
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
    }
  });
}

// 一条记录只展示最新可处理的冲突；同名商品关联有独立的解决路径。
const CURRENT_CONFLICT_IDS = `SELECT MAX(rowid) FROM sync_conflicts
  GROUP BY entity, target_id, reason = 'life_item_name_conflict'`;

export async function listSyncConflicts(): Promise<SyncConflictRow[]> {
  const db = getDatabase();
  return db.getAllAsync<SyncConflictRow>(
    `SELECT * FROM sync_conflicts WHERE rowid IN (${CURRENT_CONFLICT_IDS}) ORDER BY rowid DESC`,
  );
}

export async function countSyncConflicts(): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (${CURRENT_CONFLICT_IDS})`,
  );
  return row?.n ?? 0;
}

/** 统计本轮可发送的操作（任务 / 笔记 / 收集箱 / 生活记录）。 */
export async function countPendingSyncOps(): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM outbox
      WHERE entity IN ('task', 'note', 'capture', 'life_item', 'life_event',
                       'life_event_item', 'life_document_link', 'novel_draft',
                       'novel_progress')
        AND state IN ('pending', 'failed')`,
  );
  return row?.n ?? 0;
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
