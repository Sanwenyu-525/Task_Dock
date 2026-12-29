// Only private, local novel KV writes. No sync, business table, migration, or new database.
import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import { getDatabase } from "./database";
import { DATABASE_NAME, SCHEMA_VERSION } from "./schema";

import { assertRawFields, localFields, localHistoryEncoding, localRawSlot, replaceRawFields } from "./novelLocalRawSlot";

export type NovelLocalRecordLabel = "草稿发送记录" | "草稿" | "查看状态" | "摘录" | "书签" | "草稿历史" | "历史设置" | "每日字数" | "接力位置" | "搜索历史";
export type NovelLocalObject = Record<string, unknown>;
export const LOCAL_MAP_CAS_ATTEMPTS = 8;

export function isNovelLocalObject(value: unknown): value is NovelLocalObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function ownNovelLocalValue(object: NovelLocalObject, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
}
export function copyNovelLocalObject(object: NovelLocalObject = {}): NovelLocalObject {
  // Opaque identifiers are own JSON keys, never prototype setters or SQL text.
  return Object.assign(Object.create(null) as NovelLocalObject, object);
}
export function decodeNovelLocalObject(raw: string | null, label: NovelLocalRecordLabel): NovelLocalObject {
  if (raw === null) return copyNovelLocalObject();
  let decoded: unknown;
  try { decoded = JSON.parse(raw); } catch {
    throw new Error(`原有本机${label}数据无法读取，已保留原始数据，请恢复后重试`);
  }
  if (!isNovelLocalObject(decoded)) throw new Error(`原有本机${label}结构异常，已保留原始数据，请恢复后重试`);
  return copyNovelLocalObject(decoded);
}

/** Preserve unknown record fields when explicitly replacing its known fields. */
export function replaceNovelLocalRecord(prior: unknown, next: object, knownFields: readonly string[]): NovelLocalObject {
  const record = isNovelLocalObject(prior) ? copyNovelLocalObject(prior) : copyNovelLocalObject();
  for (const field of knownFields) delete record[field];
  return Object.assign(record, next);
}

/** Expo's main handle can be in an unrelated transaction. Use an independent
 * connection to the SAME initialized database for acknowledged local writes. */
export async function withLocalNovelConnection<T>(
  write: (db: SQLiteDatabase) => Promise<T>,
  label: NovelLocalRecordLabel = "草稿",
): Promise<T> {
  const main = getDatabase();
  let db: SQLiteDatabase | undefined;
  try {
    db = await openDatabaseAsync(DATABASE_NAME, { ...main.options, useNewConnection: true });
    if (db === main || db.databasePath !== main.databasePath) {
      throw new Error(`本机${label}数据库连接不一致，未写入${label}`);
    }
    await db.execAsync("PRAGMA busy_timeout = 250");
    const version = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
    if (version?.user_version !== SCHEMA_VERSION) throw new Error(`本机${label}数据库版本不匹配，未写入${label}`);
    return await write(db);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/SQLITE_(?:BUSY|LOCKED)|database(?: table| schema)? is (?:busy|locked)/i.test(message)) {
      const preserved = label === "查看状态" ? "上次确认状态已保留" : `原有${label}已保留`;
      throw new Error(`本机数据库正在处理其他写入，请稍后重试；${preserved}`);
    }
    throw error;
  } finally {
    // A close error cannot conceal a known committed autocommit or override
    // an earlier write error. Never close the main handle on a bad open.
    if (db && db !== main) {
      try { await db.closeAsync(); } catch { console.warn(`本机${label}独立数据库连接关闭失败`); }
    }
  }
}

/** Optional internal SQL predicate, checked in the same write as the raw CAS.
 * Only a fixed predicate built by the history source verifier is used here;
 * all row identities/contents are bound parameters, never interpolated data. */
export interface NovelLocalCasGuard {
  predicate: string;
  params: (string | number | null)[];
}

/** Whole persisted value CAS; callers may merge a fresh map on unrelated races. */
export async function compareAndSwapNovelLocalRaw(
  db: SQLiteDatabase, key: string, raw: string | null, value: string, guard?: NovelLocalCasGuard,
): Promise<boolean> {
  const result = raw === null
    ? guard
      ? await db.runAsync(`INSERT INTO kv(key,value) SELECT ?,? WHERE ${guard.predicate} ON CONFLICT(key) DO NOTHING`, [key, value, ...guard.params])
      : await db.runAsync("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING", [key, value])
    : await db.runAsync(`UPDATE kv SET value=? WHERE key=? AND value=?${guard ? ` AND (${guard.predicate})` : ""}`,
      [value, key, raw, ...(guard?.params ?? [])]);
  return result.changes === 1;
}

type SlotDecision<T> = { kind: "keep"; guard?: NovelLocalCasGuard; result: (root: NovelLocalObject, raw: string | null) => T } |
  { kind: "replace"; value: unknown; guard?: NovelLocalCasGuard; result: (root: NovelLocalObject, raw: string | null) => T } |
  { kind: "remove"; result: (root: NovelLocalObject, raw: string | null) => T };
const tails = new Map<string, Promise<void>>();

/** Only callers carrying the current observed source require a cancellable
 * transaction. Keep unrelated legacy/autocommit CAS behavior unchanged. */
async function withLocalSlotWriteLease<T>(db:SQLiteDatabase, assertCurrent:(()=>void)|undefined, write:()=>Promise<T>):Promise<T> {
  if(!assertCurrent) return write();
  assertCurrent();
  await db.execAsync("BEGIN IMMEDIATE");
  try {
    assertCurrent();
    const result=await write();
    // The independent CAS statement may have already run, but the write can
    // still be rolled back if the source was invalidated before COMMIT.
    assertCurrent();
    await db.execAsync("COMMIT");
    return result;
  } catch(error) {
    try { await db.execAsync("ROLLBACK"); } catch { /* preserve original failure, do not retry COMMIT */ }
    throw error;
  }
}

/** Serialize invocations per physical KV key, even across separate chapters.
 * Exact entry replacement/deletion rejects an external same-slot conflict.
 * Only deliberately composable history transforms may reread/recompute the
 * latest chapter array; CAS protects every other original raw field. */
export function mutateNovelLocalSlot<T>(
  key: string,
  label: NovelLocalRecordLabel,
  path: readonly string[],
  decide: (prior: unknown, db: SQLiteDatabase, priorRaw: string | undefined) => SlotDecision<T> | Promise<SlotDecision<T>>,
  conflict: "reject" | "recompute" = "reject",
  assertCurrent?:()=>void,
): Promise<T> {
  // Empty path is reserved for the single history settings object, never a
  // bulk manuscript/history map overwrite.
  if ((!path.length && label !== "历史设置") || path.some(part => !part)) {
    return Promise.reject(new Error(`本机${label}位置不合法`));
  }
  const previous = tails.get(key) ?? Promise.resolve();
  const operation = previous.then(() => withLocalNovelConnection((db) => withLocalSlotWriteLease(db,assertCurrent,async () => {
    let initialSlot: string | undefined;
    for (let attempt = 0; attempt < LOCAL_MAP_CAS_ATTEMPTS; attempt++) {
      const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key=?", [key]);
      const raw = row?.value ?? null;
      const root = decodeNovelLocalObject(raw, label);
      const slot = localRawSlot(raw,path);
      const fingerprint = slot.raw;
      const prior: unknown = fingerprint === undefined ? undefined : JSON.parse(fingerprint);
      const fields = label === "书签" || label === "摘录" || label === "历史设置" ? localFields[label] : undefined;
      if (!fields && label !== "草稿历史") throw new Error("未定义的本机记录类型，已保留原始数据");
      if (fields && fingerprint !== undefined) assertRawFields(fingerprint,fields);
      const history = label === "草稿历史" ? localHistoryEncoding(fingerprint) : undefined;
      if (attempt === 0) initialSlot = fingerprint;
      else if (conflict === "reject" && fingerprint !== initialSlot) {
        throw new Error(`该位置的本机${label}已被其他操作更新，请重新核对后保存`);
      }
      const decision = await decide(prior, db, fingerprint);
      if (decision.kind === "keep") {
        // A no-write verified duplicate still depends on the exact read
        // version and source. Recheck both together before acknowledging it.
        if (decision.guard) {
          const current = raw === null ? "NOT EXISTS (SELECT 1 FROM kv WHERE key=?)"
            : "EXISTS (SELECT 1 FROM kv WHERE key=? AND value=?)";
          const checked = await db.getFirstAsync<{ matched: number }>(`SELECT 1 AS matched WHERE ${current} AND (${decision.guard.predicate})`,
            [key, ...(raw === null ? [] : [raw]), ...decision.guard.params]);
          if (!checked) continue;
        }
        return decision.result(root,raw);
      }
      const value = decision.kind === "replace"
        ? slot.write(history ? history(decision.value) : replaceRawFields(fingerprint,fields!,decision.value))
        : slot.write(null);
      // The return model is normalized by the caller only after the exact
      // original-byte CAS succeeds. Never persist this decoded view.
      if (await compareAndSwapNovelLocalRaw(db,key,raw,value,decision.kind === "replace" ? decision.guard : undefined)) {
        return decision.result(decodeNovelLocalObject(value,label),value);
      }
    }
    throw new Error(`本机${label}正在被其他操作更新，请重试；未覆盖已有数据`);
  }), label));
  const tail = operation.then(() => undefined, () => undefined);
  tails.set(key, tail);
  void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return operation;
}
