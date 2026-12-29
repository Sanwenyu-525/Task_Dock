/** Read-only recovery for the two persisted private position slots. Never a
 * navigation/attachment permit and never an outbox or delivery receipt. */
import type { SQLiteDatabase } from "expo-sqlite";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { LOCAL_PROGRESS_PREFIX, HELD_LOCAL_PROGRESS_PREFIX, getNovelProgressScopeChapter,
  resolveNovelMirrorSourceContextInTransaction, type NovelMirrorReadContext } from "./novelProgress";
import { withLocalNovelConnection, isNovelLocalObject } from "./novelLocalStore";
import { assertRawFields } from "./novelLocalRawSlot";
import { connectionSignal, loadConnection, withLocalConnectionQueue } from "./syncConnection";
import { validNovelDraftDestination } from "../lib/sync/novelDraftDestination";

type PositionSlot = "recent-local" | "held-local";
interface Identity { slot: PositionSlot; projectId: string; destination: string | null }
export interface LocalPositionArchiveEntry extends Identity {
  chapterId: string;
  chapterTitle: string;
  paragraphIndex: number;
  percent: number;
  mode: "read" | "edit" | null;
  updatedAt: number;
  versionToken: string;
  visibility: "unknown-origin" | "other-or-unverified" | "not-active" | "active-chapter";
}
export interface LocalPositionArchiveSelection extends Identity {
  versionToken: string;
  sourceSignal: AbortSignal;
}
export interface LocalPositionArchivePage {
  entries: LocalPositionArchiveEntry[];
  unreadableCount: number;
  nextOffset: number | null;
  sourceSignal: AbortSignal;
}
export type LocalPositionArchiveDetail =
  | { status: "ready"; entry: LocalPositionArchiveEntry; exportText: string }
  | { status: "missing" | "changed" | "unreadable" };
interface PositionRow { key: string; raw: string | null }
const MAX_RECORD_BYTES = 256 * 1024;
const knownFields = ["chapterId", "chapterTitle", "paragraphIndex", "mode", "percent", "updatedAt", "destination"] as const;

function assertLease(signal: AbortSignal) {
  if (signal.aborted || signal !== connectionSignal()) throw new Error("配对已变化，请重新核对历史位置");
}

async function snapshot<T>(signal: AbortSignal, read: (db: SQLiteDatabase, context: NovelMirrorReadContext | null) => Promise<T>): Promise<T> {
  assertLease(signal);
  const result = await withLocalConnectionQueue(async () => {
    assertLease(signal);
    const connection = await loadConnection();
    assertLease(signal);
    return withLocalNovelConnection(async db => {
      await db.execAsync("BEGIN");
      try {
        // A failed mirror identity does not discard historical local records.
        // It only prevents declaring any historic position active.
        const context = await resolveNovelMirrorSourceContextInTransaction(db, signal, connection);
        const value = await read(db, context);
        assertLease(signal);
        await db.execAsync("COMMIT");
        return value;
      } catch (error) {
        try { await db.execAsync("ROLLBACK"); } catch { /* read-only transaction may have ended */ }
        throw error;
      }
    }, "查看状态");
  });
  assertLease(signal);
  return result;
}
function isId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function rowKey(identity: Identity): string {
  if (!isId(identity.projectId) || (identity.destination !== null && !validNovelDraftDestination(identity.destination)))
    throw new Error("无效的历史位置身份");
  if (identity.slot === "recent-local") return LOCAL_PROGRESS_PREFIX + identity.projectId;
  if (identity.slot === "held-local") return HELD_LOCAL_PROGRESS_PREFIX + JSON.stringify([identity.destination, identity.projectId]);
  throw new Error("无效的历史位置类别");
}
function parseRow(row: PositionRow): Omit<LocalPositionArchiveEntry, "visibility" | "versionToken"> | null {
  if (row.raw === null) return null;
  try {
    assertRawFields(row.raw, knownFields); // Duplicate identity/position fields are ambiguous.
    const raw: unknown = JSON.parse(row.raw);
    if (!isNovelLocalObject(raw)) return null;
    const valueDestination = raw.destination;
    const destination = valueDestination == null ? null : validNovelDraftDestination(valueDestination);
    if (valueDestination != null && !destination) return null;
    let identity: Identity;
    if (row.key.startsWith(LOCAL_PROGRESS_PREFIX)) {
      identity = { slot: "recent-local", projectId: row.key.slice(LOCAL_PROGRESS_PREFIX.length), destination };
    } else if (row.key.startsWith(HELD_LOCAL_PROGRESS_PREFIX)) {
      const decoded: unknown = JSON.parse(row.key.slice(HELD_LOCAL_PROGRESS_PREFIX.length));
      if (!Array.isArray(decoded) || decoded.length !== 2 || decoded[0] !== destination || !isId(decoded[1])) return null;
      identity = { slot: "held-local", projectId: decoded[1], destination };
    } else return null;
    if (rowKey(identity) !== row.key || !isId(raw.chapterId) || typeof raw.chapterTitle !== "string" ||
        typeof raw.paragraphIndex !== "number" || !Number.isSafeInteger(raw.paragraphIndex) || raw.paragraphIndex < 0 || raw.paragraphIndex > 1_000_000 ||
        typeof raw.percent !== "number" || !Number.isFinite(raw.percent) || raw.percent < 0 || raw.percent > 100 ||
        typeof raw.updatedAt !== "number" || !Number.isSafeInteger(raw.updatedAt) || raw.updatedAt <= 0 || !Number.isFinite(new Date(raw.updatedAt).getTime()) ||
        (raw.mode !== "read" && raw.mode !== "edit" && raw.mode !== undefined)) return null;
    return { ...identity, chapterId: raw.chapterId, chapterTitle: raw.chapterTitle,
      paragraphIndex: raw.paragraphIndex, percent: raw.percent, mode: raw.mode ?? null, updatedAt: raw.updatedAt };
  } catch { return null; }
}
async function visibilityFor(db: SQLiteDatabase, context: NovelMirrorReadContext | null, record: Identity & { chapterId: string }): Promise<LocalPositionArchiveEntry["visibility"]> {
  let visibility: LocalPositionArchiveEntry["visibility"] = "unknown-origin";
  if (record.destination !== null) {
    visibility = "other-or-unverified";
    if (context?.source === "mirror" && context.destination === record.destination) {
      visibility = await getNovelProgressScopeChapter(db, record.destination, record.projectId, record.chapterId)
        ? "active-chapter" : "not-active";
    }
  }
  return visibility;
}
async function entryFor(db: SQLiteDatabase, context: NovelMirrorReadContext | null, row: PositionRow): Promise<LocalPositionArchiveEntry | null> {
  const record = parseRow(row);
  if (!record) return null;
  const visibility = await visibilityFor(db, context, record);
  return { ...record, visibility, versionToken: await digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([row.key, row.raw])) };
}
// Bound both rows and value bytes before SQLite transfers historical text.
const columns = "key,CASE WHEN length(CAST(value AS BLOB))<=? THEN value ELSE NULL END raw";
export async function listLocalPositionArchive(limit = 20, offset = 0): Promise<LocalPositionArchivePage> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > Number.MAX_SAFE_INTEGER - limit - 1)
    throw new Error("无效的历史位置分页");
  const sourceSignal = connectionSignal();
  return snapshot(sourceSignal, async (db, context) => {
    const rows = await db.getAllAsync<PositionRow>(
      "SELECT " + columns + " FROM kv WHERE substr(key,1,?)=? OR substr(key,1,?)=? ORDER BY key LIMIT ? OFFSET ?",
      [MAX_RECORD_BYTES, LOCAL_PROGRESS_PREFIX.length, LOCAL_PROGRESS_PREFIX, HELD_LOCAL_PROGRESS_PREFIX.length, HELD_LOCAL_PROGRESS_PREFIX, limit + 1, offset],
    );
    const entries: LocalPositionArchiveEntry[] = [];
    let unreadableCount = 0;
    for (const row of rows.slice(0, limit)) {
      assertLease(sourceSignal);
      const entry = await entryFor(db, context, row);
      if (entry) entries.push(entry); else unreadableCount++;
    }
    return { entries, unreadableCount, sourceSignal, nextOffset: rows.length > limit ? offset + limit : null };
  });
}
export async function readLocalPositionArchive(selection: LocalPositionArchiveSelection): Promise<LocalPositionArchiveDetail> {
  const sourceSignal = selection.sourceSignal;
  assertLease(sourceSignal);
  if (!/^[0-9a-f]{64}$/.test(selection.versionToken)) throw new Error("无效的历史位置快照");
  const key = rowKey(selection);
  type Checked = { row: PositionRow; entry: LocalPositionArchiveEntry; raw: string } | Exclude<LocalPositionArchiveDetail, { status: "ready" }>;
  const checked = await snapshot<Checked>(sourceSignal, async (db, context) => {
    const row = await db.getFirstAsync<PositionRow>("SELECT " + columns + " FROM kv WHERE key=?", [MAX_RECORD_BYTES, key]);
    if (!row) return { status: "missing" };
    const entry = await entryFor(db, context, row);
    if (!entry || row.raw === null) return { status: "unreadable" };
    if (entry.versionToken !== selection.versionToken || entry.slot !== selection.slot ||
        entry.projectId !== selection.projectId || entry.destination !== selection.destination) return { status: "changed" };
    return { row, entry, raw: row.raw };
  });
  if ("status" in checked) return checked;
  // Hashing is asynchronous. A separate new read fences a writer committing
  // while the original snapshot was being verified; do not export a stale preview.
  return snapshot<LocalPositionArchiveDetail>(sourceSignal, async (db, context) => {
    const row = await db.getFirstAsync<PositionRow>("SELECT " + columns + " FROM kv WHERE key=?", [MAX_RECORD_BYTES, key]);
    if (!row) return { status: "missing" };
    if (row.raw === null) return { status: "unreadable" };
    if (row.raw !== checked.raw) return { status: "changed" };
    const entry = { ...checked.entry, visibility: await visibilityFor(db, context, checked.entry) };
    const envelope = JSON.stringify({ format: "taskdock.local-novel-position.v1", slot: entry.slot,
      projectId: entry.projectId, destination: entry.destination, versionToken: entry.versionToken });
    // Preserve lexical original JSON, including unknown numeric values/fields.
    return { status: "ready", entry, exportText: envelope.slice(0, -1) + ',"position":' + checked.raw + "}" };
  });
}
