// 手机端小说接力位置与当日字数（I/K）的本机 KV 持久化。
// 位置 key：novel.localProgress.v1.<projectId>
// 字数 key：novel.dailyWords.v1.<projectId>，值为 { day, words }。
// 网络发送由 db/sync.ts 的 novel_progress outbox 负责；本文件不直接访问网络。

import type { SQLiteDatabase } from "expo-sqlite";
import { getSetting } from "./kv";
import { getLocalDayKey } from "../lib/novelDailyGoal";
import { AppError, describeError } from "../lib/errors";
import { withLocalNovelConnection, isNovelLocalObject } from "./novelLocalStore";
import { assertRawFields, replaceRawFields } from "./novelLocalRawSlot";
import { connectionSignal, isConnectionCancelled, loadConnection, readToken, withLocalConnectionQueue, withSyncConnection, type PairedConnection } from "./syncConnection";
import { notifyLocalSyncPending } from "../lib/sync/localChange";
import { NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination, validNovelDraftDestination } from "../lib/sync/novelDraftDestination";

export interface LocalNovelProgress {
  chapterId: string;
  chapterTitle: string;
  paragraphIndex: number;
  mode: "read" | "edit";
  percent: number;
  updatedAt: number;
}

export interface DailyWordsRecord {
  day: string;
  words: number;
  /** Only for ordering date transitions; earlier same-day positive deltas still add. */
  latestEventAt?: number;
}

export interface NovelDailyWordsOutcome {
  localWords: number;
  local: "recorded" | "unchanged";
  /** All scope states are local persistence, never a network delivery/ack. */
  scope: "recorded" | "local-only" | "protected-scope" | "protected-day" | "failed";
}

export interface NovelProgressReportOutcome {
  local: "saved" | "held" | "preserved-newer";
  /** Queued means the local transport row committed, not a computer reply. */
  delivery: "queued" | "local-only" | "protected-scope" | "protected-newer";
}

export const LOCAL_PROGRESS_PREFIX = "novel.localProgress.v1.";
const DAILY_WORDS_PREFIX = "novel.dailyWords.v1.";
const SCOPED_WORDS_PREFIX = "novel.progressWordsByDestination.v1.";
const SCOPED_PROGRESS_PREFIX = "novel.progressByDestination.v1.";
export const HELD_LOCAL_PROGRESS_PREFIX = "novel.localProgressHeld.v1.";

/** Caller captures this while loading a chapter, never when a delayed send callback fires. */
export interface NovelProgressPermit { connection: PairedConnection; signal: AbortSignal }

export async function captureNovelProgressPermit(signal = connectionSignal()): Promise<NovelProgressPermit | null> {
  const connection = await loadConnection();
  const route = novelDraftDestination(connection);
  const mirror = await getSetting(NOVEL_MIRROR_DESTINATION_KEY);
  if (!connection || signal.aborted || !route || route !== mirror) return null;
  return { connection, signal };
}

// Private count/position writes and the one scoped transport transaction use
// the same local FIFO. Pair-scoped operations acquire the connection gate
// BEFORE this FIFO; private writes never acquire the connection gate in it.
let progressWriteTail: Promise<void> = Promise.resolve();

/** No main-handle queries inside the transaction. BEGIN failure must not issue
 * ROLLBACK against any other owner. Commit failure is never auto-retried. */
export function withNovelProgressTransaction<T>(
  label: "每日字数" | "接力位置", write: (db: SQLiteDatabase) => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  const operation = progressWriteTail.then(() => withLocalNovelConnection(async (db) => {
    const ensureCurrent = () => {
      if (signal?.aborted) throw new AppError("validation", "配对已变更，本次接续操作未提交", undefined, "cancelled");
    };
    ensureCurrent();
    await db.execAsync("BEGIN IMMEDIATE");
    let committing = false;
    try {
      ensureCurrent();
      const result = await write(db);
      ensureCurrent();
      committing = true;
      await db.execAsync("COMMIT");
      return result;
    } catch (error) {
      let rolledBack = false;
      try { await db.execAsync("ROLLBACK"); rolledBack = true; } catch { /* SQLite may already have committed or rolled back. */ }
      if (committing && !rolledBack) {
        // A lost native COMMIT response is not a known failure. Do not replay
        // a non-idempotent increment that may already have reached the disk.
        throw new AppError("storage", `本机${label}写入结果尚未确认，请重新读取状态`,error,"novel_progress_commit_unknown");
      }
      throw error;
    }
  }, label));
  progressWriteTail = operation.then(() => undefined, () => undefined);
  return operation;
}

async function readProgressValue(db: SQLiteDatabase, key: string): Promise<string | null> {
  return (await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key=?", [key]))?.value ?? null;
}

async function writeProgressValue(db: SQLiteDatabase, key: string, value: string): Promise<void> {
  const result = await db.runAsync("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [key,value]);
  if (result.changes !== 1 || await readProgressValue(db,key) !== value) {
    throw new AppError("storage", "本机进度或写作统计未实际写入，原有记录已保留");
  }
}

/** Gate owner has proved the actual pairing/token. Check the exact live mirror
 * and visible chapter in the same independent transaction as the scope write.
 * A volume tombstone deliberately leaves chapter rows in the mobile mirror. */
export async function getNovelProgressScopeChapter(
  db: SQLiteDatabase, destination: string, projectId: string, chapterId: string,
): Promise<{title:string} | null> {
  if (!destination || destination !== await readProgressValue(db, NOVEL_MIRROR_DESTINATION_KEY)) return null;
  return db.getFirstAsync<{title:string}>(
    `SELECT c.title FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
      WHERE p.id=? AND c.id=? AND p.status='active' AND p.deleted_at IS NULL AND c.deleted_at IS NULL
        AND (c.volume_id IS NULL OR EXISTS (SELECT 1 FROM novel_volumes v
          WHERE v.id=c.volume_id AND v.project_id=p.id AND v.deleted_at IS NULL))`,
    [projectId,chapterId],
  );
}

function scopedWordsKey(destination: string, projectId: string): string {
  return SCOPED_WORDS_PREFIX + JSON.stringify([destination, projectId]);
}

/** Never fall back to the legacy unscoped local aggregate for an upload. When
 * used by the queue writer, explicitly read on its transaction connection. */
export async function getNovelDailyWordsForDestination(projectId: string, destination: string, day: string, db?: SQLiteDatabase): Promise<number> {
  const key = scopedWordsKey(destination, projectId);
  const raw = db ? await readProgressValue(db,key) : await getSetting(key);
  const record = db && raw!==null ? verifiedDailyWords(raw) : parseDailyWords(raw);
  return record?.day === day ? record.words : 0;
}

function scopedProgressKey(destination: string, projectId: string): string {
  return SCOPED_PROGRESS_PREFIX + JSON.stringify([destination, projectId]);
}

/** Caller must supply the independent transaction that inserts the outbox row. */
export async function saveNovelProgressForDestination(
  db: SQLiteDatabase, projectId: string, destination: string, progress: LocalNovelProgress,
): Promise<boolean> {
  const key = scopedProgressKey(destination, projectId);
  const raw = await readProgressValue(db,key);
  const previous = storedPosition(raw);
  if (previous?.origin && previous.origin!==destination) throw unreadablePosition();
  if (previous?.progress && progress.updatedAt < previous.progress.updatedAt) return false;
  await writeProgressValue(db,key,replaceRawFields(previous?.raw, POSITION_FIELDS.filter(field=>field!=="destination"), progress));
  return true;
}

/** While paired, don't display old unscoped local progress/words as the current desktop's. */
export async function getNovelProgressForCurrentMirror(projectId: string): Promise<LocalNovelProgress | null> {
  const signal = connectionSignal();
  const connection = await loadConnection();
  if (signal.aborted) return null;
  if (!connection) return getLocalNovelProgress(projectId);
  const route = novelDraftDestination(connection);
  if (!route || route !== await getSetting(NOVEL_MIRROR_DESTINATION_KEY) || signal.aborted) return null;
  const progress = parseProgress(await getSetting(scopedProgressKey(route, projectId)));
  return signal.aborted ? null : progress;
}

export async function getNovelDailyWordsForCurrentMirror(projectId: string, now = Date.now()): Promise<number> {
  const signal = connectionSignal();
  const connection = await loadConnection();
  if (signal.aborted) return 0;
  if (!connection) return getNovelDailyWords(projectId, now);
  const route = novelDraftDestination(connection);
  if (!route || route !== await getSetting(NOVEL_MIRROR_DESTINATION_KEY) || signal.aborted) return 0;
  const words = await getNovelDailyWordsForDestination(projectId, route, getLocalDayKey(now));
  return signal.aborted ? 0 : words;
}

/** Shelf readers need to distinguish a confirmed empty from an unreadable or
 * unverified value. The compatibility helpers above intentionally remain
 * unchanged for their older callers. */
export type NovelMirrorField<T> = {status:"ready";value:T} | {status:"failed";message:string};
export interface NovelMirrorReadContext {
  db: SQLiteDatabase;
  source: "local" | "mirror";
  destination: string | null;
  pairingId?: string;
}
export type NovelMirrorSnapshotRead<T> = {status:"unverified"} |
  {status:"ready";source:"local"|"mirror";destination:string|null;value:T};

/** Resolve the actual committed metadata and mirror in one independent read
 * snapshot. Pair changes are gated and invalidate the captured signal at
 * request time; no old route is given to a new project's read. An absent meta
 * row means genuinely unpaired; malformed/legacy/mismatched meta is not that. */
async function resolveNovelMirrorReadContextInTransaction(
  db:SQLiteDatabase, projectId:string|null, signal:AbortSignal, connection:PairedConnection|null,
):Promise<NovelMirrorReadContext|null> {
  const current=()=>!signal.aborted && signal===connectionSignal();
  const meta=await readProgressValue(db,"sync.connection.v1");
  if (current() && !connection && meta === null) {
    // Source-only search cannot call residual paired rows local if an unpair
    // removed metadata but failed to finish mirror reset. Existing per-project
    // offline reading semantics intentionally remain unchanged.
    if ((projectId === null && await readProgressValue(db,NOVEL_MIRROR_DESTINATION_KEY)) || !current()) return null;
    return {db,source:"local",destination:null};
  }
  if (!current() || !connection || meta === null) return null;
  const destination=novelDraftDestination(connection);
  let validMeta=false;
  try {
    const raw:unknown=JSON.parse(meta);
    if (isNovelLocalObject(raw) && typeof raw.baseUrl === "string" && typeof raw.deviceId === "string" &&
        typeof raw.tlsFingerprint === "string") {
      const identity={baseUrl:raw.baseUrl,deviceId:raw.deviceId,tlsFingerprint:raw.tlsFingerprint,
        instanceId:typeof raw.instanceId === "string" ? raw.instanceId : ""};
      validMeta=identity.baseUrl === connection.baseUrl && novelDraftDestination(identity) === destination &&
        (typeof raw.pairingId === "string" ? raw.pairingId : undefined) === connection.pairingId;
    }
  } catch { /* malformed metadata must not become an unpaired ready read */ }
  if (!destination || !validMeta || await readProgressValue(db,NOVEL_MIRROR_DESTINATION_KEY) !== destination ||
      (projectId !== null && !await db.getFirstAsync<{id:string}>("SELECT id FROM novel_projects WHERE id=? AND deleted_at IS NULL",[projectId])) || !current()) return null;
  return {db,source:"mirror",destination,...(connection.pairingId !== undefined ? {pairingId:connection.pairingId} : {})};
}

export function resolveNovelMirrorContextInTransaction(
  db:SQLiteDatabase, projectId:string, signal:AbortSignal, connection:PairedConnection|null,
):Promise<NovelMirrorReadContext|null> {
  return resolveNovelMirrorReadContextInTransaction(db,projectId,signal,connection);
}

/** Validate the same source-only boundary inside a caller-owned transaction.
 * The caller must already hold the connection queue; this never enqueues. */
export function resolveNovelMirrorSourceContextInTransaction(
  db:SQLiteDatabase, signal:AbortSignal, connection:PairedConnection|null,
):Promise<NovelMirrorReadContext|null> {
  return resolveNovelMirrorReadContextInTransaction(db,null,signal,connection);
}

async function withNovelMirrorReadSnapshot<T>(
  projectId:string|null, read:(context:NovelMirrorReadContext)=>Promise<T>, signal:AbortSignal,
):Promise<NovelMirrorSnapshotRead<T>> {
  const current=()=>!signal.aborted && signal===connectionSignal();
  return withLocalConnectionQueue<NovelMirrorSnapshotRead<T>>(async()=>{
    if (!current()) return {status:"unverified"};
    // Reuse the installed parser, then verify on the actual committed same DB.
    const connection=await loadConnection();
    if (!current()) return {status:"unverified"};
    return withLocalNovelConnection<NovelMirrorSnapshotRead<T>>(async db=>{
      await db.execAsync("BEGIN");
      try {
        const context=await resolveNovelMirrorReadContextInTransaction(db,projectId,signal,connection);
        const value=context && current() ? {status:"ready" as const,source:context.source,destination:context.destination,value:await read(context)} : {status:"unverified" as const};
        await db.execAsync("COMMIT");
        return current() ? value : {status:"unverified"};
      } catch(error) {
        try { await db.execAsync("ROLLBACK"); } catch { /* read-only snapshot may already be closed */ }
        throw error;
      }
    },"查看状态");
  });
}

export async function withCurrentNovelMirrorReadSnapshot<T>(
  projectId:string, read:(context:NovelMirrorReadContext)=>Promise<T>, signal=connectionSignal(),
):Promise<NovelMirrorSnapshotRead<T>> {
  if (!projectId) return {status:"unverified"};
  return withNovelMirrorReadSnapshot(projectId,read,signal);
}

/** Source-only reads (e.g. all-books search) validate the committed mirror
 * without requiring a particular book to exist. Use the supplied read handle
 * for every query; callers must not already hold the connection queue. */
export function withCurrentNovelMirrorSourceReadSnapshot<T>(
  read:(context:NovelMirrorReadContext)=>Promise<T>, signal=connectionSignal(),
):Promise<NovelMirrorSnapshotRead<T>> {
  return withNovelMirrorReadSnapshot(null,read,signal);
}

/** Real absence is null. Corrupt nonempty data must never be presented as
 * absence when the shelf is deciding whether to open an older computer spot. */
export async function readNovelProgressAtSnapshot(context: NovelMirrorReadContext, projectId: string): Promise<LocalNovelProgress | null> {
  const raw = await readProgressValue(context.db,context.destination ? scopedProgressKey(context.destination,projectId) : localProgressKey(projectId));
  if (raw === null) return null;
  const record=storedPosition(raw);
  if (!record || (record.origin && context.destination!==record.origin && context.destination!==null)) throw unreadablePosition();
  return record.progress;
}

/** Today's genuine absent record/older date is 0; nonempty corrupt data is
 * neither confirmed zero nor authority to merge a desktop count. */
export async function readNovelDailyWordsAtSnapshot(context: NovelMirrorReadContext, projectId: string, now: number): Promise<number> {
  const today = dayForEvent(now);
  const raw = await readProgressValue(context.db,context.destination ? scopedWordsKey(context.destination,projectId) : dailyWordsKey(projectId));
  if (raw === null) return 0;
  const record = verifiedDailyWords(raw);
  return record.day === today ? record.words : 0;
}

/** Calendar-day keys must identify a real date; the tolerant legacy parser
 * remains unchanged. Use a UTC date here to avoid DST midnight normalization. */
export function validNovelCalendarDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}

function localProgressKey(projectId: string): string {
  return `${LOCAL_PROGRESS_PREFIX}${projectId}`;
}

function dailyWordsKey(projectId: string): string {
  return `${DAILY_WORDS_PREFIX}${projectId}`;
}

function asNonNegativeInteger(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(max, Math.floor(n));
}

type ProgressInput = Partial<Omit<LocalNovelProgress, "updatedAt">> & {
  updatedAt?: number;
};

function normalizeProgress(
  input: ProgressInput,
  fallbackUpdatedAt: number,
): LocalNovelProgress {
  const updatedAt =
    typeof input.updatedAt === "number" &&
    Number.isFinite(input.updatedAt) &&
    input.updatedAt > 0
      ? Math.floor(input.updatedAt)
      : fallbackUpdatedAt;

  return {
    chapterId: typeof input.chapterId === "string" ? input.chapterId : "",
    chapterTitle: typeof input.chapterTitle === "string" ? input.chapterTitle : "",
    paragraphIndex: asNonNegativeInteger(input.paragraphIndex, 1_000_000),
    mode: input.mode === "edit" ? "edit" : "read",
    percent: Math.min(100, asNonNegativeInteger(input.percent, 100)),
    updatedAt,
  };
}

function parseProgress(raw: string | null): LocalNovelProgress | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LocalNovelProgress>;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      typeof parsed.chapterId !== "string" ||
      typeof parsed.chapterTitle !== "string" ||
      typeof parsed.paragraphIndex !== "number" ||
      typeof parsed.percent !== "number" ||
      typeof parsed.updatedAt !== "number" ||
      !Number.isFinite(parsed.updatedAt) ||
      parsed.updatedAt <= 0
    ) {
      return null;
    }
    return normalizeProgress(parsed, parsed.updatedAt);
  } catch {
    return null;
  }
}

export async function getLocalNovelProgress(
  projectId: string,
): Promise<LocalNovelProgress | null> {
  if (!projectId) return null;
  return parseProgress(await getSetting(localProgressKey(projectId)));
}

const POSITION_FIELDS = ["chapterId", "chapterTitle", "paragraphIndex", "mode", "percent", "updatedAt", "destination"];
interface StoredPosition {
  raw: string;
  origin: string | null;
  progress: LocalNovelProgress;
}
/** Historical rows with absent/null origin are private, unverified legacy
 * records. An invalid explicit origin or duplicate identity field is NOT
 * absence, and must never be reslotted as unknown or overwritten. */
function storedPosition(raw: string | null): StoredPosition | null {
  if (raw === null) return null;
  let object: unknown;
  try {object=JSON.parse(raw);} catch {throw unreadablePosition();}
  if (!isNovelLocalObject(object)) throw unreadablePosition();
  assertRawFields(raw,POSITION_FIELDS);
  const origin=validNovelDraftDestination(object.destination);
  if ((object.destination!=null&&!origin) || typeof object.chapterId!=="string" || !object.chapterId.trim() ||
      typeof object.chapterTitle!=="string" || (object.mode!==undefined&&object.mode!=="read"&&object.mode!=="edit") ||
      typeof object.paragraphIndex!=="number" || !Number.isSafeInteger(object.paragraphIndex) || object.paragraphIndex<0 || object.paragraphIndex>1_000_000 ||
      typeof object.percent!=="number" || !Number.isFinite(object.percent) || object.percent<0 || object.percent>100 ||
      typeof object.updatedAt!=="number" || !Number.isSafeInteger(object.updatedAt) || object.updatedAt<=0) throw unreadablePosition();
  const progress=parseProgress(raw);
  if(!progress)throw unreadablePosition();
  return {raw,origin,progress};
}
function heldProgressKey(origin: string | null, projectId: string): string {
  return HELD_LOCAL_PROGRESS_PREFIX + JSON.stringify([origin,projectId]);
}
function unreadablePosition(): AppError {
  return new AppError("storage", "原有本机接力位置无法安全替换，已保留原始数据");
}
function positionValue(prior: StoredPosition | null, progress: LocalNovelProgress, destination: string | null): string {
  return replaceRawFields(prior?.raw, POSITION_FIELDS,
    { ...progress, ...(destination ? {destination} : {}) });
}

interface LocalPositionWrite { local: NovelProgressReportOutcome["local"]; position: LocalNovelProgress }

/** Preserve the latest position for each actual origin and the newest private
 * active slot. A late old A callback may update A's held position, but never
 * replaces a newer B position or borrows B's content for an upload. */
async function writeLocalNovelPosition(
  projectId: string, progress: Omit<LocalNovelProgress, "updatedAt"> & { updatedAt?: number }, origin?: string | null,
): Promise<LocalPositionWrite> {
  if (!projectId) throw new Error("projectId 不能为空");
  const normalized = normalizeProgress(progress, Date.now());
  const key = localProgressKey(projectId);
  const destination = validNovelDraftDestination(origin);
  if(origin!=null && !destination) throw new AppError("validation","接力来源无法核验，原有数据已保留");
  return withNovelProgressTransaction<LocalPositionWrite>("接力位置", async db => {
    const active = storedPosition(await readProgressValue(db,key));
    const heldKey = heldProgressKey(destination,projectId);
    const held = storedPosition(await readProgressValue(db,heldKey));
    if (held && held.origin !== destination) throw unreadablePosition();
    const sameActive = active && active.origin === destination ? active : null;
    const newestOwn = sameActive && (!held || sameActive.progress.updatedAt >= held.progress.updatedAt) ? sameActive : held;
    if (newestOwn && newestOwn.progress.updatedAt > normalized.updatedAt) {
      return {local:"preserved-newer",position:newestOwn.progress};
    }
    if (active && active.origin !== destination) {
      if (active.progress.updatedAt > normalized.updatedAt) {
        await writeProgressValue(db,heldKey,positionValue(held,normalized,destination));
        return {local:"held",position:normalized};
      }
      // Move the departing active raw value only if it is at least as new as
      // the already preserved same-origin slot. Never overwrite unreadable
      // legacy data or a newer held snapshot to make room for this operation.
      const previousHeldKey = heldProgressKey(active.origin,projectId);
      const previousHeld = storedPosition(await readProgressValue(db,previousHeldKey));
      if (previousHeld && previousHeld.origin !== active.origin) throw unreadablePosition();
      if (!previousHeld || active.progress.updatedAt >= previousHeld.progress.updatedAt) {
        await writeProgressValue(db,previousHeldKey,active.raw);
      }
    }
    // Identity has been validated before choosing an active or held source.
    await writeProgressValue(db,key,positionValue(newestOwn,normalized,destination));
    return {local:"saved",position:normalized};
  });
}

export async function saveLocalNovelProgress(
  projectId: string,
  progress: Omit<LocalNovelProgress, "updatedAt"> & { updatedAt?: number },
  origin?: string | null,
): Promise<LocalNovelProgress> {
  return (await writeLocalNovelPosition(projectId,progress,origin)).position;
}

function parseDailyWords(raw: string | null): DailyWordsRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DailyWordsRecord>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.day !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(parsed.day) ||
      typeof parsed.words !== "number" ||
      !Number.isFinite(parsed.words) ||
      parsed.words < 0
    ) {
      return null;
    }
    return { day: parsed.day, words: Math.floor(parsed.words),
      ...(typeof parsed.latestEventAt === "number" && Number.isSafeInteger(parsed.latestEventAt) ? {latestEventAt:parsed.latestEventAt} : {}) };
  } catch {
    return null;
  }
}

const DAILY_WORDS_FIELDS=["day","words","latestEventAt"] as const;
function verifiedDailyWords(raw:string):DailyWordsRecord {
  const invalid=()=>new AppError("storage","原有本机每日字数无法读取，已保留原始数据");
  let object:unknown;
  try{object=JSON.parse(raw);}catch{throw invalid();}
  if(!isNovelLocalObject(object))throw invalid();
  assertRawFields(raw,DAILY_WORDS_FIELDS);
  if(!validNovelCalendarDay(object.day) || typeof object.words!=="number" || !Number.isSafeInteger(object.words) || object.words<0 ||
      (object.latestEventAt!==undefined && (typeof object.latestEventAt!=="number" || !Number.isSafeInteger(object.latestEventAt))))throw invalid();
  const prior=parseDailyWords(raw);
  if(!prior)throw invalid();
  return prior;
}

export async function getNovelDailyWords(
  projectId: string,
  now: number = Date.now(),
): Promise<number> {
  if (!projectId) return 0;
  const record = parseDailyWords(await getSetting(dailyWordsKey(projectId)));
  if (!record || record.day !== getLocalDayKey(now)) return 0;
  return record.words;
}

function dayForEvent(now: number): string {
  const day = getLocalDayKey(now);
  if (!Number.isFinite(now) || !Number.isSafeInteger(Math.floor(now)) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new AppError("validation", "写作记录的日期不合法");
  }
  return day;
}

/** A single-day aggregate retains the established reset-on-new-day behavior.
 * Event time prevents late older-day work from erasing a newer date. On the
 * same date every positive delta counts, even when it arrives out of order. */
async function incrementDailyWords(
  db: SQLiteDatabase, key: string, delta: number, day: string, eventAt: number, cap?: number,
): Promise<{kind:"recorded"|"protected-day";words:number}> {
  const raw = await readProgressValue(db,key);
  const prior = raw===null ? null : verifiedDailyWords(raw);
  if (prior && prior.day !== day && (prior.latestEventAt !== undefined ? eventAt <= prior.latestEventAt : day < prior.day)) {
    return {kind:"protected-day",words:prior.words};
  }
  const current = prior?.day === day ? prior.words : 0;
  const words = cap === undefined ? current + delta : Math.min(cap,current + delta);
  if (!Number.isSafeInteger(words)) throw new AppError("validation", "写作字数超出可记录范围，原统计已保留");
  const next: DailyWordsRecord = {day,words,latestEventAt: Math.max(eventAt,prior?.day === day ? prior.latestEventAt ?? eventAt : eventAt)};
  await writeProgressValue(db,key,replaceRawFields(raw??undefined,DAILY_WORDS_FIELDS,next));
  return {kind:"recorded",words};
}

/** Commit the private positive delta first. The optional verified scope has
 * its own independent transaction: failure there must not undo or replay an
 * already committed local increment. It is not a network receipt. */
export async function recordNovelDailyWordsDeltaDetailed(
  projectId: string,
  deltaWords: number,
  now: number = Date.now(),
  scope?: { permit: NovelProgressPermit; chapterId: string } | null,
): Promise<NovelDailyWordsOutcome> {
  if (!projectId) return {localWords:0,local:"unchanged",scope:"local-only"};
  const today = dayForEvent(now);
  const capturedScope = scope && {chapterId:scope.chapterId, permit:{connection:{...scope.permit.connection},signal:scope.permit.signal}};
  if (!Number.isFinite(deltaWords) || deltaWords <= 0) {
    return {localWords:await getNovelDailyWords(projectId,now),local:"unchanged",scope:"local-only"};
  }
  const delta = Math.floor(deltaWords);
  if (!Number.isSafeInteger(delta)) throw new AppError("validation", "写作字数超出可记录范围，原统计已保留");
  const eventAt = Math.floor(now);
  const local = await withNovelProgressTransaction("每日字数", db => incrementDailyWords(db,dailyWordsKey(projectId),delta,today,eventAt));
  if (local.kind === "protected-day") {
    throw new AppError("validation", "旧日的写作字数未覆盖较新日期，原有统计已保留", undefined, "stale_day");
  }
  const result: NovelDailyWordsOutcome = {localWords:local.words,local:"recorded",scope:"local-only"};
  if (!capturedScope) return result;
  const {permit,chapterId} = capturedScope;
  if (permit.signal.aborted || permit.signal !== connectionSignal()) return {...result,scope:"protected-scope"};
  try {
    const scoped = await withSyncConnection(permit.signal,permit.connection,async connection => {
      const destination = novelDraftDestination(connection);
      if (!destination || !(await readToken()) || permit.signal.aborted) return "protected-scope" as const;
      return withNovelProgressTransaction("每日字数", async db => {
        if (!await getNovelProgressScopeChapter(db,destination,projectId,chapterId)) return "protected-scope" as const;
        return (await incrementDailyWords(db,scopedWordsKey(destination,projectId),delta,today,eventAt,10_000_000)).kind;
      },permit.signal);
    });
    return {...result,scope:scoped};
  } catch(error) {
    return {...result,scope:isConnectionCancelled(error) ? "protected-scope" : "failed"};
  }
}

/** Compatibility: this number is confirmed private local words, not a scope
 * acknowledgement. Both APIs share the same mutation and must not be called
 * for the same event. */
export async function recordNovelDailyWordsDelta(
  projectId: string, deltaWords: number, now: number = Date.now(),
  scope?: {permit:NovelProgressPermit;chapterId:string} | null,
): Promise<number> {
  return (await recordNovelDailyWordsDeltaDetailed(projectId,deltaWords,now,scope)).localWords;
}

/** Save the actual local position first; optionally commit its own verified
 * scope and the transport snapshot. Queued is deliberately not "synced". */
export async function reportNovelProgress(
  projectId: string,
  input: {
    chapterId: string;
    chapterTitle: string;
    paragraphIndex: number;
    mode: "read" | "edit";
    percent: number;
    now?: number;
  },
  permit?: NovelProgressPermit | null,
): Promise<NovelProgressReportOutcome> {
  if (!projectId) throw new Error("projectId 不能为空");
  const now = input.now ?? Date.now();
  dayForEvent(now);
  const capturedPermit = permit && {connection:{...permit.connection},signal:permit.signal};
  const saved = await writeLocalNovelPosition(projectId,{...input,updatedAt:now},novelDraftDestination(capturedPermit?.connection));
  if (saved.local === "preserved-newer") return {local:saved.local,delivery:"protected-newer"};
  if (!capturedPermit) return {local:saved.local,delivery:"local-only"};
  if (capturedPermit.signal.aborted || capturedPermit.signal !== connectionSignal()) return {local:saved.local,delivery:"protected-scope"};
  const position = saved.position;
  try {
    const { queueNovelProgressSync } = await import("./sync");
    const delivery = await queueNovelProgressSync({
      projectId,chapterId:position.chapterId,chapterTitle:position.chapterTitle,
      paragraphIndex:position.paragraphIndex,mode:position.mode,percent:position.percent,
      day:dayForEvent(position.updatedAt),updatedAt:position.updatedAt,
    },capturedPermit);
    // A confirmed outbox commit should wake transport delivery. Reader
    // position updates must not bump the displayed-mirror/UI revision and
    // recursively trigger another position report.
    if (delivery === "queued" && !capturedPermit.signal.aborted && capturedPermit.signal === connectionSignal()) {
      notifyLocalSyncPending();
    }
    return {local:saved.local,delivery};
  } catch(error) {
    if (isConnectionCancelled(error)) return {local:saved.local,delivery:"protected-scope"};
    throw new AppError("storage", `本机接力位置已保留，电脑提交尚未确认：${describeError(error)}`,error,"novel_progress_queue_failed");
  }
}
