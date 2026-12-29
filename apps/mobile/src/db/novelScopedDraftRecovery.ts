// Read-only archive for v2 private drafts. No production callers yet.
// The current connection is a selection lease, never a historical origin claim.
import type { SQLiteDatabase } from "expo-sqlite";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { AppError } from "../lib/errors";
import { isNovelLocalObject, withLocalNovelConnection } from "./novelLocalStore";
import { connectionSignal, withLocalConnectionQueue } from "./syncConnection";
import { SCOPED_NOVEL_DRAFT_PREFIX, scopedNovelDraftKey,
  type ScopedNovelDraftIdentity, type ScopedNovelDraftSource } from "./novelScopedDrafts";

export interface ScopedDraftRecoveryEntry extends ScopedNovelDraftIdentity {
  readonly title: string;
  readonly savedAt: number | null;
  readonly versionToken: string;
}
export interface ScopedDraftRecoveryCatalog {
  readonly entries: readonly ScopedDraftRecoveryEntry[];
  readonly unreadableCount: number;
  readonly sourceSignal: AbortSignal;
}
export interface ScopedDraftRecoverySelection extends ScopedNovelDraftIdentity {
  readonly versionToken: string;
  readonly sourceSignal: AbortSignal;
}
type Unavailable = { status: "missing" | "changed" | "unreadable" };
type Ready = ScopedDraftRecoveryEntry & { status: "ready"; rawJson: string };
type ExportReady = ScopedDraftRecoveryEntry & { status: "ready"; format: "text" | "json"; text: string };

export function assertDraftRecoveryLease(signal: AbortSignal): void {
  if (!signal || signal !== connectionSignal() || signal.aborted) {
    throw new AppError("validation", "配对已变化，请重新选择本机草稿", undefined, "cancelled");
  }
}
const tokenFor = (key: string, raw: string) =>
  digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([key, raw]));

export function parseScopedDraftRecoveryKey(key: string): ScopedNovelDraftIdentity | null {
  if (typeof key !== "string" || !key.startsWith(SCOPED_NOVEL_DRAFT_PREFIX)) return null;
  try {
    const tuple: unknown = JSON.parse(key.slice(SCOPED_NOVEL_DRAFT_PREFIX.length));
    if (!Array.isArray(tuple) || tuple.length !== 3 || !Array.isArray(tuple[0]) ||
        typeof tuple[1] !== "string" || !tuple[1] || typeof tuple[2] !== "string" || !tuple[2]) return null;
    const discriminator = tuple[0];
    let source: ScopedNovelDraftSource;
    if (discriminator.length === 1 && discriminator[0] === "local") source = Object.freeze({kind:"local"});
    else if (discriminator.length === 2 && discriminator[0] === "mirror" && typeof discriminator[1] === "string") {
      source = Object.freeze({kind:"mirror", destination:discriminator[1]});
    } else return null;
    const identity = Object.freeze({source, projectId:tuple[1], chapterId:tuple[2]});
    // Reconstruct through the writer's canonical key function, including strict
    // destination tuple validation. Noncanonical aliases never become records.
    return scopedNovelDraftKey(identity) === key ? identity : null;
  } catch { return null; }
}

/** Never filter data by the current mirror catalog. These are already private
 * local slots; pairing changes only invalidate in-flight user interactions. */
export async function readDraftRecoverySnapshot<T>(signal: AbortSignal, read: (db: SQLiteDatabase) => Promise<T>): Promise<T> {
  assertDraftRecoveryLease(signal);
  const result = await withLocalConnectionQueue(() => withLocalNovelConnection(async db => {
    assertDraftRecoveryLease(signal);
    await db.execAsync("BEGIN");
    try {
      const value = await read(db);
      assertDraftRecoveryLease(signal);
      await db.execAsync("COMMIT");
      return value;
    } catch (error) {
      try { await db.execAsync("ROLLBACK"); } catch { /* original read failure wins */ }
      throw error;
    }
  }));
  assertDraftRecoveryLease(signal);
  return result;
}

type Readable = {title:string;content:string;savedAt:number|null};
const own = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record,key);

/** Preserve raw record bytes for export, including future numeric fields.
 * Reject duplicate object keys at any depth rather than choosing a value. */
async function readable(db: SQLiteDatabase, raw: string): Promise<Readable | null> {
  let record: unknown;
  try { record = JSON.parse(raw); } catch { return null; }
  if (!isNovelLocalObject(record) || !own(record,"title") || !own(record,"content") ||
      typeof record.title !== "string" || typeof record.content !== "string") return null;
  const duplicate = await db.getFirstAsync<{ duplicate:number }>(
    "SELECT 1 AS duplicate FROM json_tree(?) WHERE parent IS NOT NULL GROUP BY parent,key HAVING COUNT(*)>1 LIMIT 1",
    [raw],
  );
  if (duplicate) return null;
  const savedAt = record.savedAt;
  return { title:record.title, content:record.content,
    savedAt: typeof savedAt === "number" && Number.isSafeInteger(savedAt) && savedAt >= 0 ? savedAt : null };
}

export async function listScopedNovelDraftRecovery(signal: AbortSignal = connectionSignal()): Promise<ScopedDraftRecoveryCatalog> {
  const snapshot = await readDraftRecoverySnapshot(signal, async db => {
    const rows = await db.getAllAsync<{key:string;value:string}>(
      "SELECT key,value FROM kv WHERE substr(key,1,?)=? ORDER BY key",
      [SCOPED_NOVEL_DRAFT_PREFIX.length,SCOPED_NOVEL_DRAFT_PREFIX],
    );
    const records: {identity:ScopedNovelDraftIdentity; key:string; raw:string; title:string; savedAt:number|null}[] = [];
    let unreadableCount = 0;
    for (const row of rows) {
      const identity = parseScopedDraftRecoveryKey(row.key);
      const value = identity && typeof row.value === "string" ? await readable(db,row.value) : null;
      if (!identity || !value) { unreadableCount++; continue; }
      records.push({identity,key:row.key,raw:row.value,title:value.title,savedAt:value.savedAt});
    }
    return {records,unreadableCount};
  });
  const entries: ScopedDraftRecoveryEntry[] = [];
  for (const record of snapshot.records) {
    assertDraftRecoveryLease(signal);
    entries.push(Object.freeze({...record.identity,title:record.title,savedAt:record.savedAt,
      versionToken:await tokenFor(record.key,record.raw)}));
  }
  assertDraftRecoveryLease(signal);
  return Object.freeze({entries:Object.freeze(entries),unreadableCount:snapshot.unreadableCount,sourceSignal:signal});
}

export async function readScopedNovelDraftRecovery(selection: ScopedDraftRecoverySelection): Promise<Ready|Unavailable> {
  const signal = selection.sourceSignal;
  assertDraftRecoveryLease(signal);
  const key = scopedNovelDraftKey(selection);
  const identity = parseScopedDraftRecoveryKey(key);
  const token = selection.versionToken;
  if (!identity || typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) {
    throw new AppError("validation","本机草稿选择无效，请重新选择");
  }
  const read = async (db:SQLiteDatabase) => {
    const row = await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[key]);
    if (!row) return {status:"missing" as const};
    const value = typeof row.value === "string" ? await readable(db,row.value) : null;
    if (!value) return {status:"unreadable" as const};
    return {status:"ready" as const,raw:row.value,title:value.title,savedAt:value.savedAt};
  };
  const previous = await readDraftRecoverySnapshot(signal,read);
  if (previous.status !== "ready") return {status:previous.status};
  if (await tokenFor(key,previous.raw) !== token) {
    assertDraftRecoveryLease(signal);
    return {status:"changed"};
  }
  const current = await readDraftRecoverySnapshot(signal,read);
  if (current.status !== "ready") return {status:current.status};
  if (current.raw !== previous.raw) return {status:"changed"};
  assertDraftRecoveryLease(signal);
  return {status:"ready",...identity,versionToken:token,title:previous.title,savedAt:previous.savedAt,rawJson:previous.raw};
}

/** Explicit export revalidates the selected slot, not a cached preview.
 * No clipboard, file, sync, migration, or attribution to the current pairing. */
export async function prepareScopedNovelDraftRecoveryExport(selection: ScopedDraftRecoverySelection,
  format: "text" | "json"): Promise<ExportReady|Unavailable> {
  if (format !== "text" && format !== "json") throw new AppError("validation","本机草稿导出格式无效");
  const signal = selection.sourceSignal;
  const result = await readScopedNovelDraftRecovery(selection);
  assertDraftRecoveryLease(signal);
  if (result.status !== "ready") return result;
  const {source,projectId,chapterId,versionToken,title,savedAt,rawJson} = result;
  const envelope = JSON.stringify({format:"taskdock.local-novel-draft.v2",source,projectId,chapterId,versionToken});
  const text = format === "text" ? (JSON.parse(rawJson) as {content:string}).content
    : envelope.slice(0,-1) + ',"draft":' + rawJson + "}";
  return {status:"ready",source,projectId,chapterId,versionToken,title,savedAt,format,text};
}
