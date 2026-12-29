// 小说只读副本查询层（v14）：书架、目录与正文。
//
// 数据由桌面端 pull 推进来（novel_project / novel_volume / novel_chapter），手机端只读：
// 本文件不写业务表、不入 outbox；唯一会写的是本机 kv 里的「上次读到」——只用于本机续读，
// 不同步、不上传。列表查询一律不 SELECT content，正文只在打开单章时按 id 单独取。
import {
  normalizeNovelReaderSettings,
  type NovelReaderSettings,
} from "../lib/novelReaderSettings";
import {
  normalizeNovelProgressPercent,
  parseNovelReadingPosition,
  type NovelReadingPosition,
} from "../lib/novelReadingProgress";
import {
  buildNovelSearchResult,
  normalizeNovelQuery,
  NOVEL_SEARCH_HISTORY_LIMIT,
  type NovelSearchChapterInput,
  type NovelSearchProjectInput,
  type NovelSearchResult,
  type NovelSearchVolumeInput,
} from "../lib/novelSearch";
import {
  DRAFT_CONTENT_MAX, DRAFT_TITLE_MAX, normalizeNovelEditDrafts,
  sameNovelEditDraftVersion,
  upsertNovelDraft,
  type NovelEditDraft,
  type NovelEditDraftMap,
} from "../lib/novelEditDrafts";
import {
  normalizeNovelAnnotations,
  isNovelAnnotationKind,
  upsertNovelAnnotation,
  type AnnotationScope,
  type NovelAnnotationKind,
  type NovelAnnotationMap,
} from "../lib/novelAnnotations";
import {
  normalizeNovelBookmarks,
  upsertNovelBookmark,
  type NovelBookmarkMap,
  type NovelBookmarkScope,
} from "../lib/novelBookmarks";
import {
  normalizeNovelDraftOutbox,
  upsertNovelDraftOutboxRecord,
  type DraftOutboxScope,
  type NovelDraftOutboxMap,
} from "../lib/novelDraftOutbox";

import type { SQLiteDatabase } from "expo-sqlite";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { buildReviewSeen, parseNovelCompanionSnapshot, type CompanionData } from "../lib/novelCompanion";
import { NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination, validNovelDraftDestination } from "../lib/sync/novelDraftDestination";

import { getDatabase } from "./database";
import {
  compareAndSwapNovelLocalRaw,
  decodeNovelLocalObject, isNovelLocalObject as isDraftObject,
  LOCAL_MAP_CAS_ATTEMPTS, mutateNovelLocalSlot, ownNovelLocalValue as ownValue,
  replaceNovelLocalRecord, withLocalNovelConnection,
  type NovelLocalObject as RawDraftObject,
} from "./novelLocalStore";
import { assertRawFields, DRAFT_FIELDS, exactLocalRecordVersion, localRawSlot, recoveryDraftSpans, replaceRawFields, stampLocalVersions } from "./novelLocalRawSlot";
import { readLegacyDraftOutboxSlot } from "../lib/legacyNovelDraftOutboxRaw";
import { getSetting, setSetting } from "./kv";
import { AppError } from "../lib/errors";
import { newId } from "../lib/id";
import { connectionSignal, isConnectionCancelled, loadConnection, withLocalConnectionQueue } from "./syncConnection";
import { resolveNovelMirrorContextInTransaction, resolveNovelMirrorSourceContextInTransaction, withCurrentNovelMirrorReadSnapshot, withCurrentNovelMirrorSourceReadSnapshot, withNovelProgressTransaction } from "./novelProgress";

export interface NovelProject {
  id: string;
  name: string;
  status: string;
  note: string;
  volumeCount: number;
  chapterCount: number;
  wordCount: number;
  updatedAt: number;
  /** 最近更新的章节（按目录顺序连续编号；没有章节时为 null / 0 / ""） */
  lastChapterId: string | null;
  lastChapterNo: number;
  lastChapterTitle: string;
}

export interface NovelVolumeMeta {
  id: string;
  title: string;
  sortOrder: number;
}

export interface NovelChapterMeta {
  id: string;
  volumeId: string | null;
  title: string;
  wordCount: number;
  sortOrder: number;
  updatedAt: number;
}

export interface NovelChapter extends NovelChapterMeta {
  projectId: string;
  content: string;
}

interface ProjectRow {
  id: string;
  name: string;
  status: string;
  note: string;
  updated_at: number;
}

interface StatsRow {
  volume_count: number;
  chapter_count: number;
  word_count: number;
}

interface VolumeRow {
  id: string;
  title: string;
  sort_order: number;
}

interface ChapterMetaRow {
  id: string;
  volume_id: string | null;
  title: string;
  word_count: number;
  sort_order: number;
  updated_at: number;
}

interface ChapterRow extends ChapterMetaRow {
  project_id: string;
  content: string;
}

/**
 * 「章节在手机侧可见」的统一条件：章节本身未删，且它所属的卷（如果有）也未删。
 * 桌面端删除卷时不会逐章发墓碑，这里按卷存活过滤，避免目录里出现挂在已删卷下的孤儿章。
 */
export const VISIBLE_CHAPTER = `c.deleted_at IS NULL
  AND (c.volume_id IS NULL OR EXISTS (
    SELECT 1 FROM novel_volumes v
     WHERE v.id = c.volume_id AND v.project_id = c.project_id AND v.deleted_at IS NULL
  ))`;

/** 目录顺序：卷（sort_order, created_at）→ 章（sort_order, created_at）；未分卷章节排在最后。 */
const CHAPTER_ORDER = `
  ORDER BY
    CASE WHEN c.volume_id IS NULL THEN 1 ELSE 0 END ASC,
    COALESCE(v.sort_order, 0) ASC,
    COALESCE(v.created_at, 0) ASC,
    COALESCE(v.id, '') ASC,
    c.sort_order ASC,
    c.created_at ASC,
    c.id ASC`;

// A user-visible catalogue must have the same source boundary as search and
// chapter reads. Use one committed snapshot even for derived book statistics,
// and let callers tell an unverified source apart from a genuinely empty book.
async function readNovelCatalogSnapshot<T>(read: (db: SQLiteDatabase) => Promise<T>, signal: AbortSignal): Promise<T> {
  assertNovelChapterReadSource(signal);
  try {
    const snapshot = await withCurrentNovelMirrorSourceReadSnapshot(({ db }) => read(db), signal);
    assertNovelChapterReadSource(signal);
    if (snapshot.status !== "ready") {
      throw new AppError("storage", "小说目录来源无法核验，请重新打开或同步后重试");
    }
    return snapshot.value;
  } catch (error) {
    assertNovelChapterReadSource(signal);
    throw error;
  }
}

async function loadProjectStats(db: SQLiteDatabase, projectId: string): Promise<StatsRow> {
  const volumes = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM novel_volumes WHERE project_id = ? AND deleted_at IS NULL",
    [projectId],
  );
  const chapters = await db.getFirstAsync<{ n: number; words: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(c.word_count), 0) AS words
       FROM novel_chapters c
      WHERE c.project_id = ? AND ${VISIBLE_CHAPTER}`,
    [projectId],
  );
  return {
    volume_count: volumes?.n ?? 0,
    chapter_count: chapters?.n ?? 0,
    word_count: chapters?.words ?? 0,
  };
}

async function buildProject(db: SQLiteDatabase, row: ProjectRow): Promise<NovelProject> {
  const stats = await loadProjectStats(db, row.id);
  // 最近更新章节：在目录顺序里找 updated_at 最大的一章；「第 n 章」序号取目录顺序（跨卷连续）。
  const chapters = await readNovelChaptersAtSnapshot(db, row.id);
  let lastIndex = -1;
  for (let index = 0; index < chapters.length; index += 1) {
    if (lastIndex < 0 || chapters[index].updatedAt > chapters[lastIndex].updatedAt) lastIndex = index;
  }
  const last = lastIndex >= 0 ? chapters[lastIndex] : null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    note: row.note,
    volumeCount: stats.volume_count,
    chapterCount: stats.chapter_count,
    wordCount: stats.word_count,
    updatedAt: row.updated_at,
    lastChapterId: last?.id ?? null,
    lastChapterNo: lastIndex >= 0 ? lastIndex + 1 : 0,
    lastChapterTitle: last?.title ?? "",
  };
}

/** 书架：全部未删小说项目，按最近更新时间倒序；不读取任何章节正文。 */
export async function listNovelProjects(signal: AbortSignal = connectionSignal()): Promise<NovelProject[]> {
  return readNovelCatalogSnapshot(async db => {
    const rows = await db.getAllAsync<ProjectRow>(
      `SELECT id, name, status, note, updated_at
         FROM novel_projects
        WHERE deleted_at IS NULL
        ORDER BY updated_at DESC, id ASC`,
    );
    const result: NovelProject[] = [];
    for (const row of rows) result.push(await buildProject(db, row));
    return result;
  }, signal);
}

/** 单本元信息 + 统计；项目不存在或已删返回 null。 */
export async function getNovel(projectId: string, signal: AbortSignal = connectionSignal()): Promise<NovelProject | null> {
  return readNovelCatalogSnapshot(async db => {
    const row = await db.getFirstAsync<ProjectRow>(
      `SELECT id, name, status, note, updated_at
         FROM novel_projects
        WHERE id = ? AND deleted_at IS NULL`,
      [projectId],
    );
    return row ? buildProject(db, row) : null;
  }, signal);
}

/** 卷列表（目录分组标题用），按 sort_order, created_at 排序。 */
export async function listNovelVolumes(projectId: string, signal: AbortSignal = connectionSignal()): Promise<NovelVolumeMeta[]> {
  return readNovelCatalogSnapshot(async db => {
    const rows = await db.getAllAsync<VolumeRow>(
      `SELECT id, title, sort_order
         FROM novel_volumes
        WHERE project_id = ? AND deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM novel_projects p WHERE p.id = novel_volumes.project_id AND p.deleted_at IS NULL)
        ORDER BY sort_order ASC, created_at ASC, id ASC`,
      [projectId],
    );
    return rows.map((row) => ({ id: row.id, title: row.title, sortOrder: row.sort_order }));
  }, signal);
}

/** 目录章列表：不取正文；按卷内顺序 + 章顺序排列，未分卷章节在最后。 */
export async function listNovelChapters(projectId: string, signal: AbortSignal = connectionSignal()): Promise<NovelChapterMeta[]> {
  return readNovelCatalogSnapshot(db => readNovelChaptersAtSnapshot(db, projectId), signal);
}

async function readNovelChaptersAtSnapshot(db: SQLiteDatabase, projectId: string): Promise<NovelChapterMeta[]> {
  const rows = await db.getAllAsync<ChapterMetaRow>(
    `SELECT c.id, c.volume_id, c.title, c.word_count, c.sort_order, c.updated_at
       FROM novel_chapters c
       LEFT JOIN novel_volumes v
         ON v.id = c.volume_id AND v.project_id = c.project_id AND v.deleted_at IS NULL
      WHERE c.project_id = ? AND ${VISIBLE_CHAPTER}
        AND EXISTS (SELECT 1 FROM novel_projects p WHERE p.id = c.project_id AND p.deleted_at IS NULL)
      ${CHAPTER_ORDER}`,
    [projectId],
  );
  return rows.map((row) => ({
    id: row.id,
    volumeId: row.volume_id,
    title: row.title,
    wordCount: row.word_count,
    sortOrder: row.sort_order,
    updatedAt: row.updated_at,
  }));
}

export interface NovelChapterReadScope {
  readonly projectId: string;
  readonly signal: AbortSignal;
}

function assertNovelChapterReadSource(signal: AbortSignal): void {
  if (signal.aborted || signal !== connectionSignal()) {
    throw new AppError("validation", "配对已变更，本次章节读取已取消", undefined, "cancelled");
  }
}

async function readVisibleNovelChapterRow(chapterId: string, scope: NovelChapterReadScope): Promise<ChapterRow | null> {
  const { projectId, signal } = scope;
  assertNovelChapterReadSource(signal);
  if (!chapterId || !projectId) return null;
  try {
    const snapshot = await withCurrentNovelMirrorSourceReadSnapshot(({ db }) =>
      db.getFirstAsync<ChapterRow>(
        `SELECT c.id, c.project_id, c.volume_id, c.title, c.content, c.word_count, c.sort_order, c.updated_at
           FROM novel_chapters c
           JOIN novel_projects p ON p.id = c.project_id AND p.deleted_at IS NULL
          WHERE c.id = ? AND c.project_id = ? AND ${VISIBLE_CHAPTER}`,
        [chapterId, projectId],
      ), signal);
    assertNovelChapterReadSource(signal);
    if (snapshot.status !== "ready") {
      throw new AppError("storage", "章节来源无法核验，请重新打开或同步后重试");
    }
    return snapshot.value;
  } catch (error) {
    assertNovelChapterReadSource(signal);
    throw error;
  }
}

/** 用户可见的正文读取必须提供项目与已捕获的来源。单参兼容只读镜像
 * 诊断（允许乱序到达的章行先落库），不得作为用户导航或编辑授权。 */
export async function getNovelChapter(chapterId: string, scope?: NovelChapterReadScope): Promise<NovelChapter | null> {
  const row = scope
    ? await readVisibleNovelChapterRow(chapterId, scope)
    : await getDatabase().getFirstAsync<ChapterRow>(
        `SELECT id, project_id, volume_id, title, content, word_count, sort_order, updated_at
           FROM novel_chapters
          WHERE id = ? AND deleted_at IS NULL`,
        [chapterId],
      );
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    volumeId: row.volume_id,
    title: row.title,
    content: row.content,
    wordCount: row.word_count,
    sortOrder: row.sort_order,
    updatedAt: row.updated_at,
  };
}

const LAST_READ_PREFIX = "novel.lastRead.";
export const NOVEL_READER_SETTINGS_KEY = "novel.readerSettings.v1";
// 新进度也挂在 lastRead 前缀下（后缀 .position），解除配对时现有清理
// `DELETE FROM kv WHERE key LIKE 'novel.lastRead.%'` 会一并清掉，无需改同步层清理逻辑。
const POSITION_SUFFIX = ".position";

function positionKey(projectId: string): string {
  return `${LAST_READ_PREFIX}${projectId}${POSITION_SUFFIX}`;
}

/** 本机阅读设置：四字体 / 字号 / 行距；损坏或缺失时收敛到默认值，不上传。 */
export async function getNovelReaderSettings(): Promise<NovelReaderSettings> {
  const raw = await getSetting(NOVEL_READER_SETTINGS_KEY);
  if (!raw) return normalizeNovelReaderSettings(null);
  try {
    return normalizeNovelReaderSettings(JSON.parse(raw));
  } catch {
    return normalizeNovelReaderSettings(null);
  }
}

export async function setNovelReaderSettings(settings: unknown): Promise<NovelReaderSettings> {
  const normalized = normalizeNovelReaderSettings(settings);
  await setSetting(NOVEL_READER_SETTINGS_KEY, JSON.stringify(normalized));
  return normalized;
}

/**
 * 本机阅读位置：章节 id + 章内比例（0..1）。
 * 优先读新 key；旧版本只有 `novel.lastRead.<projectId>` 字符串，按章首（0%）兼容。
 */
export async function getNovelReadingPosition(
  projectId: string,
  signal: AbortSignal = connectionSignal(),
): Promise<NovelReadingPosition | null> {
  if (!projectId) return null;
  // Resume KV is cleared on device changes. Read it behind the same source
  // gate as the catalogue so a newly queued pairing cannot display A's
  // stored percent next to B's newly loaded, coincidentally equal chapter ID.
  return readNovelCatalogSnapshot(async db => {
    const stored = parseNovelReadingPosition(await resumeRaw(db, positionKey(projectId)));
    if (stored) return stored;
    const legacy = await resumeRaw(db, `${LAST_READ_PREFIX}${projectId}`);
    return legacy && legacy.length > 0 ? { chapterId: legacy, percent: 0 } : null;
  }, signal);
}

/** 本机阅读进度：某本小说上次读到的章节 id（只存本机，不上传）。 */
export async function getNovelReadingProgress(projectId: string, signal: AbortSignal = connectionSignal()): Promise<string | null> {
  const position = await getNovelReadingPosition(projectId, signal);
  return position?.chapterId ?? null;
}

/** Ordinary local chapter/percent resume lease. It confirms the loaded
 * reader's local mirror/session, never authorizes a draft or a network send. */
export interface NovelReadingSession {
  readonly projectId:string;
  readonly source:"local"|"mirror";
  readonly destination:string|null;
  readonly signal:AbortSignal;
  readonly pairingId?:string;
}

export interface NovelReadingEvent {
  readonly projectId:string;
  readonly signal:AbortSignal;
  readonly epoch:string;
  readonly sequence:number;
  readonly observedAt:number;
}
export type NovelReadingPositionOutcome = "saved" | "unchanged" | "protected-newer" | "protected-scope";
const READING_EVENT_EPOCH = newId("reading_epoch");
let readingEventSequence=0;

/** Capture at the actual visible scroll/selection intent, synchronously.
 * A scheduled save or repeated flush reuses that exact project/signal ticket;
 * never create a fresh sequence merely because an older callback fired. */
export function captureNovelReadingEvent(projectId:string,signal=connectionSignal()):NovelReadingEvent {
  return Object.freeze({projectId,signal,epoch:READING_EVENT_EPOCH,sequence:++readingEventSequence,observedAt:Date.now()});
}

/** Called for the actual loaded reader project under its already captured
 * signal. Genuine local-only meta absence differs from unknown mirror scope. */
export async function captureNovelReadingSession(projectId:string,signal=connectionSignal()):Promise<NovelReadingSession|null> {
  if (!projectId || signal.aborted || signal !== connectionSignal()) return null;
  const result=await withCurrentNovelMirrorReadSnapshot(projectId, async context=>{
    const project=await context.db.getFirstAsync<{id:string}>("SELECT id FROM novel_projects WHERE id=? AND deleted_at IS NULL",[projectId]);
    if (!project) return null;
    return Object.freeze({projectId,source:context.source,destination:context.destination,signal,
      ...(context.pairingId !== undefined ? {pairingId:context.pairingId} : {})});
  },signal);
  return result.status === "ready" && !signal.aborted ? result.value : null;
}

function currentReadingEvent(event:NovelReadingEvent):boolean {
  return event.epoch === READING_EVENT_EPOCH && Number.isSafeInteger(event.sequence) &&
    event.sequence > 0 && event.sequence <= readingEventSequence && Number.isFinite(event.observedAt);
}

async function resumeRaw(db:SQLiteDatabase,key:string):Promise<string|null> {
  return (await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[key]))?.value ?? null;
}
async function resumeWrite(db:SQLiteDatabase,key:string,value:string):Promise<void> {
  const write=await db.runAsync("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[key,value]);
  if (write.changes !== 1 || await resumeRaw(db,key) !== value) throw new AppError("storage","本机续读位置未实际写入，原有位置已保留");
}

async function persistNovelReadingPosition(
  projectId:string,chapterId:string,percent:number,session:NovelReadingSession|null|undefined,
  event:NovelReadingEvent|undefined,writeLegacy:boolean,
):Promise<NovelReadingPositionOutcome> {
  if (!projectId || !chapterId || session === null || (session && (!event || session.projectId !== projectId))) return "protected-scope";
  // The legacy three-param API is only a private genuinely-unpaired write;
  // paired Reader production calls must provide the actually loaded lease.
  const lease=session && {...session};
  const signal=lease?.signal ?? event?.signal ?? connectionSignal();
  const ticket=event ? {...event} : captureNovelReadingEvent(projectId,signal);
  if (ticket.projectId !== projectId || ticket.signal !== signal || signal.aborted || signal !== connectionSignal()) return "protected-scope";
  if (!currentReadingEvent(ticket)) return "protected-newer";
  const position:NovelReadingPosition={chapterId,percent:normalizeNovelProgressPercent(percent)};
  // Pair gate then the existing independent progress FIFO, never reversed.
  try {
    return await withLocalConnectionQueue<NovelReadingPositionOutcome>(async()=>{
      if (signal.aborted || signal !== connectionSignal()) return "protected-scope";
      const connection=await loadConnection();
      return withNovelProgressTransaction<NovelReadingPositionOutcome>("接力位置",async db=>{
        const context=await resolveNovelMirrorContextInTransaction(db,projectId,signal,connection);
        if (!context) return "protected-scope";
        if (lease) {
          if (context.source !== lease.source || context.destination !== lease.destination || context.pairingId !== lease.pairingId) return "protected-scope";
          // Private reading may view an archived book, but the chapter and its
          // parent project/volume must still be part of the actual directory.
          const target=await db.getFirstAsync<{id:string}>(
            `SELECT c.id FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
              WHERE p.id=? AND c.id=? AND p.deleted_at IS NULL AND ${VISIBLE_CHAPTER}`,[projectId,chapterId]);
          if (!target) return "protected-scope";
        } else if (context.source !== "local") return "protected-scope";

        const key=positionKey(projectId),raw=await resumeRaw(db,key);
        const previousPosition=parseNovelReadingPosition(raw);
        if (raw !== null && !previousPosition) throw new AppError("storage","原有本机续读位置无法读取，已保留原始数据");
        const previous=raw === null ? undefined : decodeNovelLocalObject(raw,"接力位置");
        const resumeFields=["chapterId","percent","readingEvent"] as const;
        const eventFields=["projectId","epoch","sequence","observedAt"] as const;
        if(raw!==null)assertRawFields(raw,resumeFields);
        const eventRaw=localRawSlot(raw,["readingEvent"]).raw;
        if(eventRaw!==undefined) assertRawFields(eventRaw,eventFields);
        const priorEvent=previous?.readingEvent;
        if(eventRaw!==undefined && (!isDraftObject(priorEvent) || priorEvent.projectId!==projectId ||
          typeof priorEvent.epoch!=="string" || !priorEvent.epoch ||
          typeof priorEvent.sequence!=="number" || !Number.isSafeInteger(priorEvent.sequence) || priorEvent.sequence<=0 ||
          typeof priorEvent.observedAt!=="number" || !Number.isSafeInteger(priorEvent.observedAt) || priorEvent.observedAt<=0)) {
          throw new AppError("storage","原有续读事件结构异常，已保留原始数据");
        }
        if (isDraftObject(priorEvent) && priorEvent.epoch === ticket.epoch) {
          if (priorEvent.projectId !== projectId || typeof priorEvent.sequence !== "number" || !Number.isSafeInteger(priorEvent.sequence) || priorEvent.sequence <= 0 || priorEvent.sequence > readingEventSequence) {
            throw new AppError("storage","原有续读事件顺序异常，已保留原始数据");
          }
          if (priorEvent.sequence > ticket.sequence) return "protected-newer";
          if (priorEvent.sequence === ticket.sequence) {
            if (previousPosition?.chapterId === position.chapterId && previousPosition.percent === position.percent) return "unchanged";
            throw new AppError("validation","同一阅读事件不可对应两个不同位置，原位置已保留",undefined,"novel_reading_event_conflict");
          }
        }
        // Old format/no event and a previous app-runtime epoch are retained as
        // legitimate older local state; a new verified user action may replace
        // them without guessing source or relying on a device clock rollback.
        // AbortSignal is an in-memory guard, never a persistent route or data
        // marker. Only the private event ordering metadata goes into old KV.
        const readingEvent={projectId,epoch:ticket.epoch,sequence:ticket.sequence,observedAt:ticket.observedAt};
        const value=replaceRawFields(raw??undefined,["chapterId","percent"],position);
        await resumeWrite(db,key,localRawSlot(value,["readingEvent"]).write(replaceRawFields(eventRaw,eventFields,readingEvent)));
        if (writeLegacy) await resumeWrite(db,`${LAST_READ_PREFIX}${projectId}`,chapterId);
        return "saved";
      },signal);
    });
  } catch(error) {
    if (isConnectionCancelled(error)) return "protected-scope";
    throw error;
  }
}

/** Ordinary resume only. Legacy reads remain unchanged; the application reader
 * supplies the frozen lease and event, rather than submitting later against
 * the current pairing. */
export async function setNovelReadingPosition(
  projectId:string,chapterId:string,percent:number,session?:NovelReadingSession|null,event?:NovelReadingEvent,
):Promise<NovelReadingPositionOutcome> {
  return persistNovelReadingPosition(projectId,chapterId,percent,session,event,false);
}

/** Legacy private unpaired API updates the old string and position atomically. */
export async function setNovelReadingProgress(projectId:string,chapterId:string):Promise<NovelReadingPositionOutcome> {
  return persistNovelReadingPosition(projectId,chapterId,0,undefined,undefined,true);
}

/** Explicit existing clear action, both original keys; authorized pairing
 * reset remains in its existing sync-owned transaction unchanged. */
export async function clearNovelReadingProgress(projectId:string):Promise<void> {
  if (!projectId) return;
  const signal=connectionSignal();
  await withLocalConnectionQueue(()=>withNovelProgressTransaction("接力位置",async db=>{
    const legacy=`${LAST_READ_PREFIX}${projectId}`,key=positionKey(projectId);
    await db.runAsync("DELETE FROM kv WHERE key=? OR key=?",[legacy,key]);
    if (await resumeRaw(db,legacy) !== null || await resumeRaw(db,key) !== null) {
      throw new AppError("storage","本机续读位置未实际清除");
    }
  },signal));
}

// ── 编辑草稿（仅本机 kv；不改原稿、不写业务表、不入 outbox、不进同步） ──────────────

/** 本机编辑草稿 kv 键；解除配对 / 重置同步不清理该键，重新同步后同 projectId + chapterId 恢复显示。 */
export const NOVEL_EDIT_DRAFTS_KEY = "novel.editDrafts.v1";

/** 读取全部本机草稿；仅不存在的 KV 表示空库。损坏根必须与空库区分。 */
export async function getNovelEditDrafts(): Promise<NovelEditDraftMap> {
  const raw = await getSetting(NOVEL_EDIT_DRAFTS_KEY);
  const root=decodeRawDrafts(raw);
  if(raw===null)return {};
  const {slots,ambiguousBooks}=recoveryDraftSpans(raw,null,null);
  const drafts: NovelEditDraftMap=Object.create(null);
  let unreadable=ambiguousBooks.size;
  for(const [projectId,book] of Object.entries(root)){
    if(ambiguousBooks.has(projectId))continue;
    if(!isDraftObject(book)){unreadable++;continue;}
    for(const [chapterId,value] of Object.entries(book)){
      if(!slots.get(recoveryPairKey(projectId,chapterId))){unreadable++;continue;}
      const draft=normalizeNovelEditDrafts({p:{c:value}}).p?.c;
      if(!draft){unreadable++;continue;}
      (drafts[projectId]??=Object.create(null))[chapterId]=draft;
    }
  }
  // Preserve usable drafts for other chapters. The private recovery catalog
  // separately reports skipped records; never return an apparent empty vault
  // if every candidate was malformed or ambiguous.
  if(unreadable && !Object.keys(drafts).length) throw new Error("本机草稿无法精确核对，已保留原始数据，请查看本机草稿恢复");
  return drafts;
}

/** Local recovery is not a project/desktop authorization. These original IDs
 * identify one private KV slot only; current mirror visibility is advisory. */
export interface LocalNovelDraftRecoveryEntry {
  projectId: string;
  chapterId: string;
  title: string;
  savedAt: number | null;
  provenance: "local-unknown";
  mirrorVisibility: "not-visible" | "visible-id-only" | "unknown";
  versionToken: string;
}

export interface LocalNovelDraftRecoveryCatalog {
  entries: LocalNovelDraftRecoveryEntry[];
  unreadableCount: number;
  /** Leases this interaction, NOT the historical origin of a draft. */
  sourceSignal: AbortSignal;
}

export interface LocalNovelDraftRecoverySelection {
  projectId: string;
  chapterId: string;
  versionToken: string;
  sourceSignal: AbortSignal;
}

type LocalNovelDraftRecoveryUnavailable = { status: "missing" | "changed" | "unreadable" };
type LocalNovelDraftRecoveryReady = {
  status: "ready";
  projectId: string;
  chapterId: string;
  versionToken: string;
  provenance: "local-unknown";
  /** Exact selected JSON member from the stored KV text; not a SQLite/JS reserialization. */
  rawJson: string;
};
type LocalNovelDraftRecoveryDetail = LocalNovelDraftRecoveryReady | LocalNovelDraftRecoveryUnavailable;

function assertRecoveryLease(signal: AbortSignal): void {
  if (signal !== connectionSignal() || signal.aborted) {
    throw new AppError("validation", "配对已变更，请重新选择本机草稿", undefined, "cancelled");
  }
}

/** Read committed local KV even when the current desktop/mirror is unavailable.
 * One queue acquisition per snapshot; do not invoke a queued mirror-read helper here. */
async function withLocalDraftRecoverySnapshot<T>(
  signal: AbortSignal,
  read: (db: SQLiteDatabase, root: RawDraftObject, raw: string) => Promise<T>,
): Promise<T> {
  assertRecoveryLease(signal);
  const result = await withLocalConnectionQueue(() => withLocalNovelConnection(async db => {
    assertRecoveryLease(signal);
    await db.execAsync("BEGIN");
    try {
      const row = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM kv WHERE key = ?", [NOVEL_EDIT_DRAFTS_KEY],
      );
      let root: RawDraftObject;
      try { root = decodeRawDrafts(row?.value ?? null); }
      catch { throw new AppError("storage", "本机草稿无法读取，原始数据已保留"); }
      const value = await read(db, root, row?.value ?? "{}");
      assertRecoveryLease(signal);
      await db.execAsync("COMMIT");
      return value;
    } catch (error) {
      try { await db.execAsync("ROLLBACK"); } catch { /* read-only snapshot */ }
      throw error;
    }
  }));
  assertRecoveryLease(signal);
  return result;
}

/** Recovery deliberately does not normalize, trim, truncate or substitute text.
 * A readable legacy record remains recoverable even if today's editor rejects it. */
function readableRecoveryRecord(value: unknown): value is RawDraftObject & { title: string; content: string } {
  return isDraftObject(value) && typeof ownValue(value, "title") === "string" &&
    typeof ownValue(value, "content") === "string";
}

const recoveryPairKey = (projectId: string, chapterId: string) => JSON.stringify([projectId, chapterId]);
const recoveryToken = (projectId: string, chapterId: string, rawJson: string) =>
  digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([projectId, chapterId, rawJson]));

/** All private entries, not a filtered directory or an inferred destination.
 * Query only visible chapter IDs (no mirror body), under the same read snapshot. */
export async function listLocalNovelDraftRecovery(): Promise<LocalNovelDraftRecoveryCatalog> {
  const signal = connectionSignal();
  const snapshot = await withLocalDraftRecoverySnapshot(signal, async (db, root, raw) => {
    const { slots, ambiguousBooks } = recoveryDraftSpans(raw, null, null);
    const records: { projectId: string; chapterId: string; title: string; savedAt: number | null; rawJson: string }[] = [];
    let unreadableCount = ambiguousBooks.size;
    for (const [projectId, book] of Object.entries(root)) {
      if (ambiguousBooks.has(projectId)) continue;
      if (!isDraftObject(book)) { unreadableCount++; continue; }
      for (const [chapterId, record] of Object.entries(book)) {
        const rawJson = slots.get(recoveryPairKey(projectId, chapterId));
        if (!readableRecoveryRecord(record) || !rawJson) { unreadableCount++; continue; }
        const savedAt = ownValue(record, "savedAt");
        records.push({
          projectId, chapterId, title: record.title,
          savedAt: typeof savedAt === "number" && Number.isSafeInteger(savedAt) && savedAt >= 0 ? savedAt : null,
          rawJson,
        });
      }
    }
    let visible: Set<string> | null = null;
    if (records.length > 0) {
      try {
        const connection = await loadConnection();
        const context = await resolveNovelMirrorSourceContextInTransaction(db, signal, connection);
        if (context) {
          const pairs = new Set<string>();
          const chapterIds = [...new Set(records.map(record => record.chapterId))];
          for (let offset = 0; offset < chapterIds.length; offset += 250) {
            const ids = chapterIds.slice(offset, offset + 250);
            const rows = await db.getAllAsync<{ project_id: string; id: string }>(
              `SELECT c.project_id, c.id FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
                WHERE p.deleted_at IS NULL AND c.id IN (${ids.map(() => "?").join(",")}) AND ${VISIBLE_CHAPTER}`,
              ids,
            );
            for (const row of rows) pairs.add(recoveryPairKey(row.project_id, row.id));
          }
          visible = pairs;
        }
      } catch { /* Advisory visibility failure must not hide a readable local draft. */ }
      assertRecoveryLease(signal);
    }
    return { records, unreadableCount, visible };
  });
  // Do not hold the connection queue while hashing a large catalogue.
  const entries: LocalNovelDraftRecoveryEntry[] = [];
  for (const { rawJson, ...metadata } of snapshot.records) {
    assertRecoveryLease(signal);
    const versionToken = await recoveryToken(metadata.projectId, metadata.chapterId, rawJson);
    entries.push({
      ...metadata, versionToken, provenance: "local-unknown",
      mirrorVisibility: snapshot.visible === null ? "unknown" :
        snapshot.visible.has(recoveryPairKey(metadata.projectId, metadata.chapterId)) ? "visible-id-only" : "not-visible",
    });
  }
  assertRecoveryLease(signal);
  return { entries, unreadableCount: snapshot.unreadableCount, sourceSignal: signal };
}

/** Read the exact local slot selected by the user, never its current directory
 * replacement or a transmitted/history snapshot. No writes or sends. */
export async function readLocalNovelDraftRecovery(
  selection: LocalNovelDraftRecoverySelection,
): Promise<LocalNovelDraftRecoveryDetail> {
  const { projectId, chapterId, versionToken, sourceSignal: signal } = selection;
  assertRecoveryLease(signal);
  if (typeof projectId !== "string" || typeof chapterId !== "string" ||
      typeof versionToken !== "string" || !/^[0-9a-f]{64}$/.test(versionToken)) {
    throw new AppError("validation", "本机草稿选择无效，请重新选择");
  }
  const read = async (_db: SQLiteDatabase, root: RawDraftObject, raw: string) => {
    const { slots, ambiguousBooks } = recoveryDraftSpans(raw, projectId, chapterId);
    if (ambiguousBooks.has(projectId)) return { status: "unreadable" as const };
    const book = ownValue(root, projectId);
    if (book === undefined) return { status: "missing" as const };
    if (!isDraftObject(book)) return { status: "unreadable" as const };
    const record = ownValue(book, chapterId);
    if (record === undefined) return { status: "missing" as const };
    if (!readableRecoveryRecord(record)) return { status: "unreadable" as const };
    const rawJson = slots.get(recoveryPairKey(projectId, chapterId));
    return rawJson ? { status: "ready" as const, rawJson } : { status: "unreadable" as const };
  };
  const snapshot = await withLocalDraftRecoverySnapshot(signal, read);
  assertRecoveryLease(signal);
  if (snapshot.status !== "ready") return { status: snapshot.status };
  if (await recoveryToken(projectId, chapterId, snapshot.rawJson) !== versionToken) {
    assertRecoveryLease(signal);
    return { status: "changed" };
  }
  // Hashing is asynchronous. Re-read the exact slot to refuse a competing
  // edit/delete completed meanwhile; another slot changing is irrelevant.
  const current = await withLocalDraftRecoverySnapshot(signal, read);
  assertRecoveryLease(signal);
  if (current.status !== "ready") return { status: current.status };
  if (current.rawJson !== snapshot.rawJson) return { status: "changed" };
  assertRecoveryLease(signal);
  return { status: "ready", projectId, chapterId, versionToken, provenance: "local-unknown", rawJson: snapshot.rawJson };
}

/** Explicit export preparation revalidates the exact selection. The caller may
 * let the local user copy/save it; this function never touches a clipboard,
 * creates a normal (syncable) note, invokes the share sheet, or writes a file. */
export async function prepareLocalNovelDraftRecoveryExport(
  selection: LocalNovelDraftRecoverySelection, format: "text" | "json",
): Promise<LocalNovelDraftRecoveryUnavailable | {
  status: "ready"; projectId: string; chapterId: string; versionToken: string;
  provenance: "local-unknown"; format: "text" | "json"; text: string;
}> {
  if (format !== "text" && format !== "json") throw new AppError("validation", "本机草稿导出格式无效");
  const signal = selection.sourceSignal;
  const detail = await readLocalNovelDraftRecovery(selection);
  assertRecoveryLease(signal);
  if (detail.status !== "ready") return detail;
  const record = JSON.parse(detail.rawJson) as { content: string };
  const { projectId, chapterId, versionToken, provenance } = detail;
  const envelope = JSON.stringify({
    format: "taskdock.local-novel-draft.v1", projectId, chapterId, versionToken, provenance,
  });
  // The selected object is valid JSON text from SQLite. Embed without parsing
  // and re-serializing unknown numbers or fields in a JS Number.
  const text = format === "text" ? record.content : `${envelope.slice(0, -1)},"draft":${detail.rawJson}}`;
  return { status: "ready", projectId, chapterId, versionToken, provenance, format, text };
}

// A full-map read/modify/write is not atomic: two saves can both resolve
// successfully while one chapter silently disappears. Serialize these two
// mutation APIs in this runtime, and use a SQLite compare-and-swap so a
// second runtime/connection cannot overwrite another writer's full map.
let draftMutationTail: Promise<void> = Promise.resolve();
const DRAFT_CAS_ATTEMPTS = LOCAL_MAP_CAS_ATTEMPTS;
function decodeRawDrafts(raw: string | null): RawDraftObject {
  return decodeNovelLocalObject(raw, "草稿");
}

async function compareAndSwapLocalDraft(
  db: SQLiteDatabase, projectId: string, chapterId: string, nextDraft: NovelEditDraft | null,
  expectedDraft?: NovelEditDraft | null,
): Promise<void> {
  let first = true;
  let initialSlot: string | undefined;
  for (let attempt = 0; attempt < DRAFT_CAS_ATTEMPTS; attempt++) {
    const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key = ?", [NOVEL_EDIT_DRAFTS_KEY]);
    const raw = row?.value ?? null;
    decodeRawDrafts(raw); // Validate the entire stored root before scanning a member.
    const target = localRawSlot(raw, [projectId, chapterId]);
    const slot = target.raw;
    const prior: unknown = slot === undefined ? undefined : JSON.parse(slot);
    if (first) { initialSlot = slot; first = false; }
    else if (slot !== initialSlot) {
      throw new Error("该章节的本机草稿已被其他操作更新，请重新核对后保存");
    }
    const actual = prior === undefined ? undefined : normalizeNovelEditDrafts({ p: { c: prior } }).p?.c;
    if (prior !== undefined && (!isDraftObject(prior) || !actual)) {
      throw new Error("该章节的原有本机草稿数据异常，已保留原始数据");
    }
    if (slot !== undefined && isDraftObject(prior)) {
      assertRawFields(slot, DRAFT_FIELDS);
      // Old absent timestamps are valid. Never authorize a normalized fallback
      // in place of a malformed, truncated or imprecise original version.
      if (typeof prior.title !== "string" || prior.title.trim().replace(/\s+/g, " ").length > DRAFT_TITLE_MAX ||
          typeof prior.content !== "string" || prior.content.replace(/\r\n?/g, "\n").length > DRAFT_CONTENT_MAX ||
          ["savedAt","baseUpdatedAt"].some(key => Object.prototype.hasOwnProperty.call(prior,key) &&
            (typeof prior[key] !== "number" || !Number.isSafeInteger(prior[key]) || (prior[key] as number) < 0)) ||
          (Object.prototype.hasOwnProperty.call(prior,"baseContent") && (typeof prior.baseContent !== "string" || prior.baseContent.length > DRAFT_CONTENT_MAX))) {
        throw new Error("该章节的原有本机草稿数据异常，已保留原始数据");
      }
    }
    if (expectedDraft !== undefined && (expectedDraft === null ? prior !== undefined : !sameNovelEditDraftVersion(actual, expectedDraft))) {
      throw new AppError("conflict", "本机草稿已变化，请重新核对；当前草稿已保留");
    }
    if (!nextDraft && prior === undefined) return;
    const updated = target.write(nextDraft ? replaceRawFields(slot, DRAFT_FIELDS, nextDraft) : null);
    if (await compareAndSwapNovelLocalRaw(db, NOVEL_EDIT_DRAFTS_KEY, raw, updated)) return;
    // Another connection changed the map; retry only if our exact target slot
    // is unchanged. For a different-chapter change the new raw map is merged.
  }
  throw new Error("本机草稿正在被其他操作更新，请重试；未覆盖已有草稿");
}

/** One draft FIFO; scoped restores hold the connection queue before entering
 * it. Ordinary local saves never acquire the connection queue in reverse. */
function enqueueLocalDraftMutation(work: () => Promise<void>): Promise<void> {
  const write = draftMutationTail.then(work);
  // A disk error or malformed input must not poison later queued writes.
  draftMutationTail = write.then(() => undefined, () => undefined);
  return write;
}

/** Update one exact project/chapter slot; never normalize away unrelated raw entries. */
function mutateLocalDraft(projectId: string, chapterId: string, nextDraft: NovelEditDraft | null): Promise<void> {
  return enqueueLocalDraftMutation(() => withLocalNovelConnection(
    (db) => compareAndSwapLocalDraft(db, projectId, chapterId, nextDraft),
  ));
}

/**
 * 写入一条本机草稿。仍按原规则校验，未写入成功就向上抛错。
 * 对其它章节/作品使用精确更新，防止整张 map 的竞争覆盖。
 * 编辑器必须传加载时来源与实际已读/已存版本；无 scope 只保留原低层
 * 本机存储调用（导入、测试和恢复工具），不能用于异步编辑器入口。
 */
export async function saveNovelEditDraft(
  projectId: string,
  chapterId: string,
  draft: {
    title: string;
    content: string;
    savedAt?: number;
    baseUpdatedAt?: number;
    baseContent?: string;
  },
  scope?: NovelDraftSaveScope,
): Promise<void> {
  // Validate using a safe temporary identity; actual opaque IDs remain exact
  // JSON object keys when writing.
  const prepared = projectId && chapterId ? upsertNovelDraft({}, "p", "c", draft) : null;
  const entry = prepared?.p?.c;
  if (!entry) throw new Error("草稿内容不合法：标题不能为空且不能超过 80 字，正文不能超过 20 万字");
  if (scope) {
    await mutateScopedLocalDraft(projectId, chapterId, entry, scope);
  } else {
    await mutateLocalDraft(projectId, chapterId, entry);
  }
}

/** A confirmed absent slot is null; never infer absence from a stale editor. */
export interface NovelDraftSaveScope {
  readonly projectId: string;
  readonly chapterId: string;
  readonly signal: AbortSignal;
  readonly expectedDraft: NovelEditDraft | null;
}

/** User-confirmed restore target. Never substitute current route/connection
 * for this snapshot after a confirmation window was opened. */
export interface NovelDraftRestoreScope extends NovelDraftSaveScope {
  readonly expectedDraft: NovelEditDraft;
}

function assertDraftMutationSource(signal: AbortSignal): void {
  if (!signal || signal.aborted || signal !== connectionSignal()) {
    throw new AppError("validation", "配对已变更，未修改本机草稿", undefined, "cancelled");
  }
}

/** Shared confirmed mutation for ordinary saves and the R18 exact restore.
 * Capture the caller's identity before queueing and retain the existing
 * pairing -> draft-FIFO lock order through the actual SQLite commit. */
async function mutateScopedLocalDraft(
  projectId:string, chapterId:string, nextDraft:NovelEditDraft|null, scope:NovelDraftSaveScope,
): Promise<void> {
  if (!projectId || !chapterId || scope.projectId !== projectId || scope.chapterId !== chapterId ||
      scope.expectedDraft === undefined || (nextDraft === null && !scope.expectedDraft)) {
    throw new AppError("conflict", "草稿目标已变化，请重新核对；原有草稿已保留");
  }
  const { signal } = scope;
  const expectedDraft = scope.expectedDraft === null ? null : { ...scope.expectedDraft };
  assertDraftMutationSource(signal);
  await withLocalConnectionQueue(async () => {
    assertDraftMutationSource(signal);
    const connection = await loadConnection();
    assertDraftMutationSource(signal);
    return enqueueLocalDraftMutation(() => withLocalNovelConnection(async (db) => {
      assertDraftMutationSource(signal);
      await db.execAsync("BEGIN IMMEDIATE");
      try {
        const context = await resolveNovelMirrorSourceContextInTransaction(db, signal, connection);
        assertDraftMutationSource(signal);
        if (!context) throw new AppError("storage", "草稿来源无法核验，原有草稿已保留");
        const visibleChapter = await db.getFirstAsync<{ id: string }>(
          `SELECT c.id FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
              WHERE p.id=? AND p.deleted_at IS NULL AND c.id=? AND ${VISIBLE_CHAPTER}`,
          [projectId, chapterId],
        );
        if (!visibleChapter) throw new AppError("conflict", "章节已变化或不可用，原有本机草稿已保留");
        await compareAndSwapLocalDraft(db, projectId, chapterId, nextDraft, expectedDraft);
        assertDraftMutationSource(signal);
        // Pairing remains queued until this commit completes. A later signal
        // change doesn't turn the acknowledged mutation into a rollback.
        await db.execAsync("COMMIT");
      } catch (error) {
        try { await db.execAsync("ROLLBACK"); } catch { /* preserve original failure */ }
        throw error;
      }
    }));
  });
}

/** 还原原稿：真实用户入口必须提供确认时的作品、章节、来源与草稿版本。
 * 双参兼容低层本机存储删除（不存在时幂等），不能作为延迟确认入口使用。 */
export async function deleteNovelEditDraft(
  projectId: string, chapterId: string, scope?: NovelDraftRestoreScope,
): Promise<void> {
  if (!scope) {
    if (!projectId || !chapterId) return;
    return mutateLocalDraft(projectId, chapterId, null);
  }
  await mutateScopedLocalDraft(projectId, chapterId, null, scope);
}

// ── 摘录与想法（仅本机 kv；不改原稿、不写业务表、不入 outbox、不进同步与搜索 / 字数统计） ──

/** 本机摘录与想法 kv 键；解除配对 / 重置同步不清理该键，只存本机、不写回电脑原稿。 */
export const NOVEL_ANNOTATIONS_KEY = "novel.annotations.v1";

/**
 * 读取全部本机摘录与想法（规范化后）；旧只读接口保持容错。
 * 请求精确版本令牌的编辑者必须能区分缺失根记录与损坏根记录，不能依据假空列表写入。
 * 传入 scope 时，未知作品 / 失效章节在读取时丢弃。
 */
export async function getNovelAnnotations(
  scope?: AnnotationScope, includeLocalRecordVersion = false,
): Promise<NovelAnnotationMap> {
  const raw = includeLocalRecordVersion
    ? await withLocalNovelConnection(async db=>(await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[NOVEL_ANNOTATIONS_KEY]))?.value??null,"摘录")
    : await getSetting(NOVEL_ANNOTATIONS_KEY);
  if (raw===null) return {};
  try {
    const decoded=includeLocalRecordVersion?decodeNovelLocalObject(raw,"摘录"):JSON.parse(raw);
    const normalized=normalizeNovelAnnotations(decoded, scope);
    // The production editor reads one explicit work. Unknown/broken records in
    // another work must not block it, but a damaged slot in this exact work
    // cannot become apparent absence when the normalizer skips it.
    if(includeLocalRecordVersion&&scope?.projectIds)assertScopedLocalAnnotationRead(decoded,normalized,scope);
    return includeLocalRecordVersion ? stampLocalVersions(raw,normalized,3,"摘录",true) : normalized;
  } catch (error) {
    if(includeLocalRecordVersion) throw error;
    return {};
  }
}

function assertScopedLocalAnnotationRead(raw:unknown,normalized:NovelAnnotationMap,scope:AnnotationScope):void {
  const invalid=()=>new Error("所选作品的原有本机摘录结构异常，已保留原始数据，请恢复后重试");
  if(!isDraftObject(raw))throw invalid();
  for(const projectId of scope.projectIds??[]){
    const book=ownValue(raw,projectId);
    if(book===undefined)continue;
    if(!isDraftObject(book))throw invalid();
    for(const [chapterId,chapter] of Object.entries(book)){
      const allowed=scope.chapters?.[projectId];
      if(allowed&&!allowed.has(chapterId))continue;
      if(!isDraftObject(chapter))throw invalid();
      const cleanBook=ownValue(normalized,projectId),cleanChapter=isDraftObject(cleanBook)?ownValue(cleanBook,chapterId):undefined;
      for(const key of Object.keys(chapter)){
        if(!isDraftObject(cleanChapter)||ownValue(cleanChapter,key)===undefined)throw invalid();
      }
    }
  }
}

function requireValidAnnotation(prior: unknown): void {
  if(prior===undefined)return;
  const existing=normalizeNovelAnnotations({ p: { c: { 0: prior } } }).p?.c?.["0"];
  if(!existing||existing.kindUnverified){
    throw new Error("该段落的原有本机摘录数据或类型异常，已保留原始数据");
  }
}

/** A Reader's exact source lease applies through its independent CAS commit.
 * Only old low-level compatibility callers may omit the source entirely. */
function assertLocalAnnotationSource(signal?: AbortSignal): void {
  if (signal&&(signal.aborted||signal!==connectionSignal())) throw new Error("批注来源已变化，原有本机数据已保留");
}
function requireLocalAnnotationProof(signal:AbortSignal|undefined,expected:string|null|undefined):void {
  if(signal&&expected===undefined)throw new Error("本机摘录版本无法核对，原有数据已保留");
}

/** undefined retains the old low-level API; null explicitly confirms absence.
 * A string must match the entire raw leaf observed by the caller. This guard
 * runs on every storage read before the existing whole-KV CAS, not just in UI. */
function requireExpectedLocalAnnotation(prior: unknown, raw: string | undefined, path: readonly string[], expected?: string | null): void {
  if (expected === undefined) return;
  const matches = expected === null ? prior === undefined :
    /^[0-9a-f]{64}$/.test(expected) && raw !== undefined && exactLocalRecordVersion("摘录",path,raw) === expected;
  if (!matches) throw new Error("本机此段摘录已被其他操作更新，请重新核对；原有数据已保留");
}

/**
 * 写入一条摘录 / 想法并返回写入后的全量 map。
 * 摘录为空、段落序号非法或想法超 500 字抛错；SQLite 写失败由底层抛出，界面保持面板与输入，不写假成功。
 */
export async function saveNovelAnnotation(
  projectId: string,
  chapterId: string,
  paraIndex: number,
  annotation: { excerpt: string; note: string; savedAt?: number; kind?:NovelAnnotationKind },
  expectedLocalRecordVersion?: string | null,
  sourceSignal?: AbortSignal,
): Promise<NovelAnnotationMap> {
  assertLocalAnnotationSource(sourceSignal);
  requireLocalAnnotationProof(sourceSignal,expectedLocalRecordVersion);
  const entry = projectId && chapterId && Number.isSafeInteger(paraIndex) && paraIndex >= 0
    ? upsertNovelAnnotation({}, "p", "c", 0, annotation)?.p?.c?.["0"] : undefined;
  if (!entry) throw new Error("摘录内容不合法：摘录不能为空且不能超过 120 字，想法不能超过 500 字");
  const write=()=>mutateNovelLocalSlot(NOVEL_ANNOTATIONS_KEY, "摘录", [projectId, chapterId, String(paraIndex)], (prior,_db,priorRaw) => {
    assertLocalAnnotationSource(sourceSignal);
    requireValidAnnotation(prior);
    requireExpectedLocalAnnotation(prior, priorRaw, [projectId,chapterId,String(paraIndex)], expectedLocalRecordVersion);
    const previousKind=isDraftObject(prior)&&isNovelAnnotationKind(prior.kind)?prior.kind:undefined;
    if(previousKind&&entry.kind&&previousKind!==entry.kind)
      throw new Error("原有摘录类型已明确，不能通过编辑想法改变类型；原始记录已保留");
    const kind=previousKind??entry.kind;
    if(kind==="annotation"&&!entry.note)throw new Error("批注内容不能为空；原始记录已保留");
    return { kind: "replace", value: replaceNovelLocalRecord(prior, {...entry,...(kind?{kind}:{})}, ["excerpt", "note", "savedAt", "kind"]),
      result: (root,raw)=>expectedLocalRecordVersion!==undefined ? stampLocalVersions(raw,normalizeNovelAnnotations(root),3,"摘录",false) : normalizeNovelAnnotations(root) };
  },"reject",sourceSignal?()=>assertLocalAnnotationSource(sourceSignal):undefined);
  return sourceSignal?withLocalConnectionQueue(write):write();
}

/** 移除一条摘录 / 想法并返回写入后的全量 map；不存在视为成功，写盘失败由底层抛出。 */
export async function deleteNovelAnnotation(
  projectId: string,
  chapterId: string,
  paraIndex: number,
  expectedLocalRecordVersion?: string | null,
  sourceSignal?: AbortSignal,
): Promise<NovelAnnotationMap> {
  assertLocalAnnotationSource(sourceSignal);
  requireLocalAnnotationProof(sourceSignal,expectedLocalRecordVersion);
  if (!projectId || !chapterId || !Number.isSafeInteger(paraIndex) || paraIndex < 0) {
    if (expectedLocalRecordVersion !== undefined) throw new Error("本机摘录位置不合法，原有数据已保留");
    return getNovelAnnotations();
  }
  const write=()=>mutateNovelLocalSlot(NOVEL_ANNOTATIONS_KEY, "摘录", [projectId, chapterId, String(paraIndex)], (prior,_db,priorRaw) => {
    assertLocalAnnotationSource(sourceSignal);
    requireValidAnnotation(prior);
    requireExpectedLocalAnnotation(prior, priorRaw, [projectId,chapterId,String(paraIndex)], expectedLocalRecordVersion);
    return { kind: prior === undefined ? "keep" : "remove", result: (root,raw)=>expectedLocalRecordVersion!==undefined ? stampLocalVersions(raw,normalizeNovelAnnotations(root),3,"摘录",false) : normalizeNovelAnnotations(root) };
  },"reject",sourceSignal?()=>assertLocalAnnotationSource(sourceSignal):undefined);
  return sourceSignal?withLocalConnectionQueue(write):write();
}

// ── 书签与章节标记（仅本机 kv；不改原稿与阅读进度、不入 outbox、不进同步） ──────────

/** 本机书签 kv 键；解除配对 / 重置同步不清理该键，只存本机。 */
export const NOVEL_BOOKMARKS_KEY = "novel.bookmarks.v1";

export async function getNovelBookmarks(scope?: NovelBookmarkScope,includeLocalRecordVersion=false): Promise<NovelBookmarkMap> {
  const raw = await getSetting(NOVEL_BOOKMARKS_KEY);
  if (raw===null) return {};
  try {
    const decoded=includeLocalRecordVersion?decodeNovelLocalObject(raw,"书签"):JSON.parse(raw);
    const normalized=normalizeNovelBookmarks(decoded, scope);
    return includeLocalRecordVersion ? stampLocalVersions(raw,normalized,2,"书签",true) : normalized;
  } catch (error) {
    if(includeLocalRecordVersion)throw error;
    return {};
  }
}

function requireValidBookmark(prior: unknown, projectId: string, chapterId: string): void {
  if (prior === undefined) return;
  if (!isDraftObject(prior) || prior.bookId !== projectId || prior.chapterId !== chapterId ||
      !normalizeNovelBookmarks({ p: { c: { ...prior, bookId: "p", chapterId: "c" } } }).p?.c) {
    throw new Error("该章节的原有本机书签数据异常，已保留原始数据");
  }
}

function assertLocalBookmarkSource(signal?:AbortSignal):void {
  if(signal&&(signal.aborted||signal!==connectionSignal()))throw new Error("书签来源已变化；原有本机数据已保留");
}

/** undefined is the legacy low-level API; null is an observed empty slot. */
function requireExpectedLocalBookmark(prior:unknown,raw:string|undefined,path:readonly string[],expected?:string|null):void {
  if(expected===undefined)return;
  const matches=expected===null?prior===undefined: /^[0-9a-f]{64}$/.test(expected)&&raw!==undefined&&exactLocalRecordVersion("书签",path,raw)===expected;
  if(!matches)throw new Error("本机此章书签已被其他操作更新，请重新核对；原有数据已保留");
}

/** 写入 / 更新本章书签并返回写入后的全量 map；百分比非法抛错，写盘失败由底层抛出。 */
export async function saveNovelBookmark(
  projectId: string,
  chapterId: string,
  percent: number,
  savedAt: number = Date.now(),
  expectedLocalRecordVersion?:string|null,
  sourceSignal?:AbortSignal,
): Promise<NovelBookmarkMap> {
  assertLocalBookmarkSource(sourceSignal);
  if(sourceSignal&&expectedLocalRecordVersion===undefined)throw new Error("本机书签版本无法核对，原有数据已保留");
  const entry = projectId && chapterId ? upsertNovelBookmark({}, "p", "c", { percent, savedAt })?.p?.c : undefined;
  if (!entry) throw new Error("书签位置不合法");
  const write=()=>mutateNovelLocalSlot(NOVEL_BOOKMARKS_KEY, "书签", [projectId, chapterId], (prior,_db,priorRaw) => {
    assertLocalBookmarkSource(sourceSignal);
    requireValidBookmark(prior, projectId, chapterId);
    requireExpectedLocalBookmark(prior,priorRaw,[projectId,chapterId],expectedLocalRecordVersion);
    return { kind: "replace", value: replaceNovelLocalRecord(prior, { ...entry, bookId: projectId, chapterId },
      ["bookId", "chapterId", "savedAt", "percent"]), result:(root,raw)=>expectedLocalRecordVersion!==undefined ? stampLocalVersions(raw,normalizeNovelBookmarks(root),2,"书签",false) : normalizeNovelBookmarks(root) };
  },"reject",sourceSignal?()=>assertLocalBookmarkSource(sourceSignal):undefined);
  return sourceSignal?withLocalConnectionQueue(write):write();
}

/** 移除本章书签并返回写入后的全量 map；不存在视为成功。 */
export async function deleteNovelBookmark(
  projectId: string,
  chapterId: string,
  expectedLocalRecordVersion?:string|null,
  sourceSignal?:AbortSignal,
): Promise<NovelBookmarkMap> {
  assertLocalBookmarkSource(sourceSignal);
  if(sourceSignal&&expectedLocalRecordVersion===undefined)throw new Error("本机书签版本无法核对，原有数据已保留");
  if (!projectId || !chapterId) {
    if(expectedLocalRecordVersion!==undefined)throw new Error("书签位置不合法；原有数据已保留");
    return getNovelBookmarks();
  }
  const write=()=>mutateNovelLocalSlot(NOVEL_BOOKMARKS_KEY, "书签", [projectId, chapterId], (prior,_db,priorRaw) => {
    assertLocalBookmarkSource(sourceSignal);
    requireValidBookmark(prior, projectId, chapterId);
    requireExpectedLocalBookmark(prior,priorRaw,[projectId,chapterId],expectedLocalRecordVersion);
    return { kind: prior === undefined ? "keep" : "remove", result:(root,raw)=>expectedLocalRecordVersion!==undefined ? stampLocalVersions(raw,normalizeNovelBookmarks(root),2,"书签",false) : normalizeNovelBookmarks(root) };
  },"reject",sourceSignal?()=>assertLocalBookmarkSource(sourceSignal):undefined);
  return sourceSignal?withLocalConnectionQueue(write):write();
}

// ── 草稿回传待接收快照（仅本机 kv；不改原稿、不写业务表、不入同步 outbox） ────────────

/** 本机待接收快照 kv 键；与 novel.editDrafts.v1 独立，解除配对 / 重置同步不清理。 */
export const NOVEL_DRAFT_OUTBOX_KEY = "novel.draftOutbox.v1";

export async function getNovelDraftOutbox(scope?: DraftOutboxScope): Promise<NovelDraftOutboxMap> {
  const raw = await getSetting(NOVEL_DRAFT_OUTBOX_KEY);
  return normalizeNovelDraftOutbox(decodeNovelLocalObject(raw, "草稿发送记录"), scope);
}

/** Low-level, local-only compatibility adapters. A received/bound/held send
 * must go through its own transaction and destination checks in the transport.
 * Reuse the existing exact-span codec; do not persist its normalized read map. */
async function updateLocalLegacyDraftReceipt(projectId: string, chapterId: string,
  update: (slot: ReturnType<typeof readLegacyDraftOutboxSlot>) => string,
): Promise<NovelDraftOutboxMap> {
  return withLocalNovelConnection(async db => {
    let initial: string | undefined;
    for(let attempt=0; attempt<DRAFT_CAS_ATTEMPTS; attempt++) {
      const row=await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[NOVEL_DRAFT_OUTBOX_KEY]);
      const raw=row?.value??null;
      decodeNovelLocalObject(raw,"草稿发送记录");
      const exact=localRawSlot(raw,[projectId,chapterId]).raw;
      if(attempt===0) initial=exact;
      else if(exact!==initial) throw new Error("本机发送记录已被其他操作更新，请重新核对");
      const slot=readLegacyDraftOutboxSlot(raw,projectId,chapterId);
      if(slot.record?.held || slot.record?.destination) throw new Error("已冻结或配对的发送记录不能由本机旧入口更改");
      const value=update(slot);
      if(value===(raw??"{}") || await compareAndSwapNovelLocalRaw(db,NOVEL_DRAFT_OUTBOX_KEY,raw,value)) {
        return normalizeNovelDraftOutbox(JSON.parse(value));
      }
    }
    throw new Error("本机发送记录正在更新，请重试；未覆盖已有记录");
  },"草稿发送记录");
}

/** 写入 / 覆盖本章待接收快照并返回全量 map；内容非法抛错，写盘失败由底层抛出。 */
export async function saveNovelDraftOutboxRecord(
  projectId: string,
  chapterId: string,
  record: {
    title: string;
    content: string;
    draftSavedAt: number;
    baseUpdatedAt: number | null;
    sentAt?: number;
    baseContent?: string;
    reviewIssueIds?: string[];
  },
): Promise<NovelDraftOutboxMap> {
  return updateLocalLegacyDraftReceipt(projectId,chapterId,slot=>{
    const old=slot.record;
    // Temporary stable keys avoid treating opaque identifiers as JS prototype names.
    const next=upsertNovelDraftOutboxRecord(old ? {p:{c:{...old,projectId:"p",chapterId:"c"}}} : {}, {
      ...record, projectId:"p",chapterId:"c",
    })?.p.c;
    if (!next || !Number.isSafeInteger(next.sentAt) || !Number.isSafeInteger(next.draftSavedAt) ||
        (next.baseUpdatedAt!==null && !Number.isSafeInteger(next.baseUpdatedAt))) {
      throw new Error("草稿快照不合法：请核对标题、正文与版本时间");
    }
    return slot.replace({...next,projectId,chapterId});
  });
}

/** 撤回本章待接收快照并返回全量 map；不存在视为成功。 */
export async function deleteNovelDraftOutboxRecord(
  projectId: string,
  chapterId: string,
): Promise<NovelDraftOutboxMap> {
  return updateLocalLegacyDraftReceipt(projectId,chapterId,slot=>slot.remove());
}

// ── 电脑端只读快照（设定速查 + 审校意见）：由 novel_companion 实体 pull 落库 ──────────

export interface NovelCompanionSnapshotRow {
  projectId: string;
  /** 电脑端打包的 JSON 原文（结构见 prototypes/novel-mobile/ 原型与交接说明） */
  payload: string;
  generatedAt: number;
}

/** 读取某书最近一次同步下来的电脑端只读快照；没有返回 null。 */
export async function getNovelCompanionSnapshot(
  projectId: string,
): Promise<NovelCompanionSnapshotRow | null> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{
    project_id: string;
    payload: string;
    generated_at: number;
  }>(
    `SELECT project_id, payload, generated_at FROM novel_companion_snapshots
      WHERE project_id = ? AND deleted_at IS NULL`,
    [projectId],
  );
  if (!row) return null;
  return { projectId: row.project_id, payload: row.payload, generatedAt: row.generated_at };
}

/** 历史 v1 map 没有可信来源。保留原始值，不自动认领到任何桌面，也不清除。 */
export const NOVEL_SETTING_ACK_KEY = "novel.settingSnapshotAck.v1";
export const NOVEL_REVIEW_SEEN_KEY = "novel.reviewSeen.v1";
export const NOVEL_SETTING_ACK_V2_PREFIX = "novel.settingSnapshotAck.v2.";
export const NOVEL_REVIEW_SEEN_V2_PREFIX = "novel.reviewSeen.v2.";

/** 本机查看状态只绑定到这次实际载入、可证明来源的镜像快照。 */
export interface NovelCompanionScope {
  readonly projectId: string;
  readonly destination: string;
  readonly signal: AbortSignal;
  readonly snapshot: Readonly<NovelCompanionSnapshotRow>;
  readonly data: CompanionData;
}

export function createNovelCompanionScope(
  projectId: string,
  snapshotRow: NovelCompanionSnapshotRow | null | undefined,
  connection: Parameters<typeof novelDraftDestination>[0],
  mirrorDestination: string | null | undefined,
  signal: AbortSignal,
): NovelCompanionScope | null {
  const destination = novelDraftDestination(connection);
  if (!projectId || !snapshotRow || snapshotRow.projectId !== projectId || signal.aborted ||
      !destination || destination !== mirrorDestination) return null;
  const data = parseNovelCompanionSnapshot(snapshotRow.payload);
  if (!data || data.projectId !== projectId) return null;
  return Object.freeze({ projectId, destination, signal, snapshot: Object.freeze({ ...snapshotRow }), data });
}

function usableCompanionScope(projectId: string, scope: NovelCompanionScope | null | undefined): scope is NovelCompanionScope {
  return !!scope && !!projectId && scope.projectId === projectId && scope.snapshot.projectId === projectId &&
    scope.data.projectId === projectId && !scope.signal.aborted &&
    validNovelDraftDestination(scope.destination) === scope.destination;
}

function companionScopeKey(prefix: string, scope: NovelCompanionScope): string {
  return prefix + JSON.stringify([scope.destination, scope.projectId]);
}

// Bind both the current derived mirror identity and the exact raw snapshot row.
// A per-project ID or generatedAt on its own is not proof of the current view.
const COMPANION_SCOPE_PREDICATE = `
  EXISTS (SELECT 1 FROM kv WHERE key=? AND value=?) AND
  EXISTS (SELECT 1 FROM novel_companion_snapshots
    WHERE project_id=? AND generated_at=? AND payload=? AND deleted_at IS NULL)`;

function companionScopeParams(scope: NovelCompanionScope): (string | number)[] {
  return [NOVEL_MIRROR_DESTINATION_KEY, scope.destination, scope.projectId,
    scope.snapshot.generatedAt, scope.snapshot.payload];
}

function staleCompanionScope(): Error {
  return new Error("当前配对或快照已变化，请重新打开后确认；原有查看状态已保留");
}

async function readScopedCompanionValue(prefix: string, projectId: string, scope: NovelCompanionScope | null): Promise<string | null> {
  if (!usableCompanionScope(projectId, scope)) return null;
  const row = await getDatabase().getFirstAsync<{ value: string }>(
    `SELECT value FROM kv WHERE key=? AND ${COMPANION_SCOPE_PREDICATE}`,
    [companionScopeKey(prefix, scope), ...companionScopeParams(scope)],
  );
  return scope.signal.aborted ? null : row?.value ?? null;
}

async function writeScopedCompanionValue(prefix: string, projectId: string, scope: NovelCompanionScope | null, value: string): Promise<void> {
  if (!usableCompanionScope(projectId, scope)) throw staleCompanionScope();
  await withLocalNovelConnection(async (db) => {
    if (scope.signal.aborted) throw staleCompanionScope();
    // Guard and write are one autocommit statement on a distinct connection.
    // Pair changes, fresh pulls or the rollback of an unrelated transaction
    // cannot turn a stale source into a successful acknowledgement for B.
    const result = await db.runAsync(
      `INSERT INTO kv(key,value) SELECT ?,? WHERE ${COMPANION_SCOPE_PREDICATE}
       ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
      [companionScopeKey(prefix, scope), value, ...companionScopeParams(scope)],
    );
    if (result.changes !== 1) throw staleCompanionScope();
  }, "查看状态");
  // Even if the old route committed while a pairing change was in flight, do not
  // report confirmation in the newly rendered view. Other routes are never written.
  if (scope.signal.aborted) throw staleCompanionScope();
}

/** 当前来源的设定确认必须对应完整快照；同毫秒内容变化仍需重新确认。 */
export async function getNovelSettingAck(projectId: string, scope: NovelCompanionScope | null): Promise<number | null> {
  if (!usableCompanionScope(projectId, scope)) return null;
  try {
    const generation = parseNovelCompanionSnapshot(scope.snapshot.payload)?.generatedAt;
    const hash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, scope.snapshot.payload);
    // Check the current SQLite row after the asynchronous digest; a same-route
    // pull while hashing must not return an acknowledgement for the old row.
    const raw = await readScopedCompanionValue(NOVEL_SETTING_ACK_V2_PREFIX, projectId, scope);
    if (!raw) return null;
    const ack = JSON.parse(raw) as { generatedAt?: unknown; snapshotHash?: unknown };
    if (scope.signal.aborted || !ack || ack.generatedAt !== generation || ack.snapshotHash !== hash) return null;
    return typeof ack.generatedAt === "number" && Number.isFinite(ack.generatedAt) && ack.generatedAt > 0
      ? ack.generatedAt : null;
  } catch {
    return null;
  }
}

export async function setNovelSettingAck(projectId: string, generatedAt: number, scope: NovelCompanionScope | null): Promise<void> {
  if (!usableCompanionScope(projectId, scope) || !Number.isFinite(generatedAt) || generatedAt <= 0 ||
      generatedAt !== parseNovelCompanionSnapshot(scope.snapshot.payload)?.generatedAt) throw staleCompanionScope();
  const snapshotHash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, scope.snapshot.payload);
  await writeScopedCompanionValue(NOVEL_SETTING_ACK_V2_PREFIX, projectId, scope, JSON.stringify({ generatedAt, snapshotHash }));
}

/** 同一可信来源的审校已见基线可跨本来源后续快照比较；其他来源一律未初始化。 */
export interface NovelReviewSeenEntry {
  status?: string;
  updatedAt?: number;
  title?: string;
}

export async function getNovelReviewSeen(projectId: string, scope: NovelCompanionScope | null): Promise<Record<string, NovelReviewSeenEntry> | null> {
  const raw = await readScopedCompanionValue(NOVEL_REVIEW_SEEN_V2_PREFIX, projectId, scope);
  if (!raw) return null;
  try {
    const book = JSON.parse(raw);
    if (!book || typeof book !== "object" || Array.isArray(book)) return null;
    const entries: [string, NovelReviewSeenEntry][] = [];
    for (const [issueId, value] of Object.entries(book as Record<string, unknown>)) {
      if (!issueId || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      entries.push([issueId, {
        status: typeof item.status === "string" ? item.status : undefined,
        updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : undefined,
        title: typeof item.title === "string" ? item.title : undefined,
      }]);
    }
    return Object.fromEntries(entries);
  } catch {
    return null;
  }
}

export async function saveNovelReviewSeen(projectId: string, seen: Record<string, NovelReviewSeenEntry>, scope: NovelCompanionScope | null): Promise<void> {
  if (!usableCompanionScope(projectId, scope)) throw staleCompanionScope();
  // Do not allow a caller's stale review map to be stamped with a fresh scope.
  const actual = parseNovelCompanionSnapshot(scope.snapshot.payload);
  if (!actual || actual.projectId !== projectId) throw staleCompanionScope();
  const expected = buildReviewSeen(actual.reviewIssues);
  const keys = Object.keys(expected);
  if (Object.keys(seen).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(seen, key) ||
      seen[key]?.status !== expected[key].status || seen[key]?.updatedAt !== expected[key].updatedAt ||
      seen[key]?.title !== expected[key].title)) throw staleCompanionScope();
  await writeScopedCompanionValue(NOVEL_REVIEW_SEEN_V2_PREFIX, projectId, scope, JSON.stringify(expected));
}

// ── 搜索（只读本地副本；最近搜索只存本机 kv，不上传） ─────────────────────

export const NOVEL_SEARCH_HISTORY_KEY = "novel.searchHistory";

interface SearchProjectRow {
  id: string;
  name: string;
  status: string;
}

interface SearchVolumeRow {
  id: string;
  project_id: string;
  title: string;
}

interface SearchChapterMetaRow {
  id: string;
  project_id: string;
  volume_id: string | null;
  title: string;
  word_count: number;
}

interface SearchChapterContentRow {
  id: string;
  content: string;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * 正文 SQL 预筛：把归一化后的查询按空格拆词、用 % 连接（跨段落换行也能命中），
 * 再由纯函数逐条精确计数。Unicode 大小写折叠（如 Café / café）SQLite LIKE 不支持，
 * 这类查询退回读取范围内全部正文，避免漏结果。
 */
function canUseContentLike(query: string): boolean {
  return !(query.toUpperCase() !== query.toLowerCase() && /[^\x00-\x7f]/.test(query));
}

interface NovelSearchOptions {
  scopeProjectId?: string | null;
  maxRows?: number;
  /** 原始搜索请求/路由的来源租约，不能用之后的配对替代。 */
  signal?: AbortSignal;
}

function assertNovelSearchSource(signal: AbortSignal): void {
  if (signal.aborted || signal !== connectionSignal()) {
    throw new AppError("validation", "配对已变更，本次搜索已取消", undefined, "cancelled");
  }
}

/**
 * 本地搜索：作品名 / 卷名 / 章节名 / 正文。
 * 不写业务表、不产生 outbox；范围可限定单本，缺省搜全部未删作品（含已归档）。
 * 所有搜索读必须在同一已核验的来源快照；调用方不得重复获取连接队列。
 */
export async function searchNovels(
  rawQuery: string,
  options: NovelSearchOptions = {},
): Promise<NovelSearchResult> {
  const signal = options.signal ?? connectionSignal();
  assertNovelSearchSource(signal);
  try {
    const snapshot = await withCurrentNovelMirrorSourceReadSnapshot(
      ({ db }) => searchNovelsAtSnapshot(db, rawQuery, options, signal),
      signal,
    );
    assertNovelSearchSource(signal);
    if (snapshot.status !== "ready") {
      throw new AppError("storage", "小说搜索来源无法核验，请重新打开或同步后重试");
    }
    return snapshot.value;
  } catch (error) {
    assertNovelSearchSource(signal);
    throw error;
  }
}

/** 章节可见性与目录一致；已删项目 / 卷 / 章不参与。 */
async function searchNovelsAtSnapshot(
  db: SQLiteDatabase,
  rawQuery: string,
  options: NovelSearchOptions,
  signal: AbortSignal,
): Promise<NovelSearchResult> {
  assertNovelSearchSource(signal);
  const query = normalizeNovelQuery(rawQuery);
  const scopeProjectId =
    typeof options.scopeProjectId === "string" && options.scopeProjectId.length > 0
      ? options.scopeProjectId
      : null;

  const empty = buildNovelSearchResult({
    query,
    projects: [],
    volumes: [],
    chapters: [],
    contentById: new Map<string, string>(),
    maxRows: options.maxRows,
  });
  if (!query) return empty;

  const projectWhere = scopeProjectId ? " AND id = ?" : "";
  const projectParams = scopeProjectId ? [scopeProjectId] : [];
  const projects = await db.getAllAsync<SearchProjectRow>(
    `SELECT id, name, status
       FROM novel_projects
      WHERE deleted_at IS NULL${projectWhere}
      ORDER BY updated_at DESC, id ASC`,
    projectParams,
  );
  assertNovelSearchSource(signal);
  if (projects.length === 0) return empty;

  const volumeScopeWhere = scopeProjectId ? " AND project_id = ?" : "";
  const volumes = await db.getAllAsync<SearchVolumeRow>(
    `SELECT id, project_id, title
       FROM novel_volumes
      WHERE deleted_at IS NULL${volumeScopeWhere}
      ORDER BY project_id ASC, sort_order ASC, created_at ASC, id ASC`,
    projectParams,
  );

  assertNovelSearchSource(signal);
  const chapterScopeWhere = scopeProjectId ? " AND c.project_id = ?" : "";
  const chapters = await db.getAllAsync<SearchChapterMetaRow>(
    `SELECT c.id, c.project_id, c.volume_id, c.title, c.word_count
       FROM novel_chapters c
       LEFT JOIN novel_volumes v
         ON v.id = c.volume_id AND v.project_id = c.project_id AND v.deleted_at IS NULL
      WHERE c.deleted_at IS NULL
        AND (c.volume_id IS NULL OR v.id IS NOT NULL)${chapterScopeWhere}
      ORDER BY c.project_id ASC,
        CASE WHEN c.volume_id IS NULL THEN 1 ELSE 0 END ASC,
        COALESCE(v.sort_order, 0) ASC,
        COALESCE(v.created_at, 0) ASC,
        COALESCE(v.id, '') ASC,
        c.sort_order ASC,
        c.created_at ASC,
        c.id ASC`,
    projectParams,
  );

  assertNovelSearchSource(signal);
  const contentById = new Map<string, string>();
  if (chapters.length > 0) {
    const params: (string)[] = [...projectParams];
    let contentFilter = "";
    if (canUseContentLike(query)) {
      const pattern = `%${query
        .split(" ")
        .map(escapeLikePattern)
        .join("%")}%`;
      contentFilter = " AND c.content LIKE ? ESCAPE '\\'";
      params.push(pattern);
    }
    const contents = await db.getAllAsync<SearchChapterContentRow>(
      `SELECT c.id, c.content
         FROM novel_chapters c
         JOIN novel_projects p
           ON p.id = c.project_id AND p.deleted_at IS NULL
         LEFT JOIN novel_volumes v
           ON v.id = c.volume_id AND v.project_id = c.project_id AND v.deleted_at IS NULL
        WHERE c.deleted_at IS NULL
          AND (c.volume_id IS NULL OR v.id IS NOT NULL)${chapterScopeWhere}${contentFilter}`,
      params,
    );
    assertNovelSearchSource(signal);
    for (const row of contents) contentById.set(row.id, row.content ?? "");
  }

  const projectInputs: NovelSearchProjectInput[] = projects.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
  }));
  const volumeInputs: NovelSearchVolumeInput[] = volumes.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
  }));
  const chapterInputs: NovelSearchChapterInput[] = chapters.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    volumeId: row.volume_id,
    title: row.title,
    wordCount: row.word_count,
  }));

  return buildNovelSearchResult({
    query,
    projects: projectInputs,
    volumes: volumeInputs,
    chapters: chapterInputs,
    contentById,
    maxRows: options.maxRows,
  });
}

function parseSearchHistory(raw: string | null): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const items: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string") continue;
    const normalized = normalizeNovelQuery(entry);
    if (!normalized || items.includes(normalized)) continue;
    items.push(normalized);
    if (items.length >= NOVEL_SEARCH_HISTORY_LIMIT) break;
  }
  return items;
}

/** 最近搜索（最多 5 条、去重、仅本机）；损坏 / 非数组值按空历史处理。 */
export async function getNovelSearchHistory(): Promise<string[]> {
  return parseSearchHistory(await getSetting(NOVEL_SEARCH_HISTORY_KEY));
}

/** History mutation and pairing/reset share a FIFO, using an independent
 * transaction so a delayed old read can't resurrect history or lose entries.
 * Only the one history KV record is touched; other local records stay opaque. */
async function withNovelSearchHistoryMutation<T>(
  signal: AbortSignal,
  mutate: (db: SQLiteDatabase) => Promise<T>,
): Promise<T> {
  assertNovelSearchSource(signal);
  try {
    const value = await withLocalConnectionQueue(async () => {
      assertNovelSearchSource(signal);
      const connection = await loadConnection();
      assertNovelSearchSource(signal);
      return withLocalNovelConnection(async (db) => {
        await db.execAsync("BEGIN IMMEDIATE");
        try {
          const context = await resolveNovelMirrorSourceContextInTransaction(db, signal, connection);
          assertNovelSearchSource(signal);
          if (!context) throw new AppError("storage", "小说搜索历史来源无法核验，请重新打开或同步后重试");
          const result = await mutate(db);
          assertNovelSearchSource(signal);
          await db.execAsync("COMMIT");
          return result;
        } catch (error) {
          try { await db.execAsync("ROLLBACK"); } catch { /* preserve original error */ }
          throw error;
        }
      }, "搜索历史");
    });
    assertNovelSearchSource(signal);
    return value;
  } catch (error) {
    assertNovelSearchSource(signal);
    throw error;
  }
}

async function readNovelSearchHistoryRaw(db: SQLiteDatabase): Promise<string | null> {
  return (await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key = ?", [NOVEL_SEARCH_HISTORY_KEY]))?.value ?? null;
}

/** 记入一条最近搜索：放在最前、去重、截到 5 条；空白查询忽略。 */
export async function addNovelSearchHistory(rawQuery: string, signal = connectionSignal()): Promise<string[]> {
  const query = normalizeNovelQuery(rawQuery);
  return withNovelSearchHistoryMutation(signal, async (db) => {
    const raw = await readNovelSearchHistoryRaw(db);
    const existing = parseSearchHistory(raw);
    if (!query) return existing;
    const next = [query, ...existing.filter((item) => item !== query)].slice(
      0,
      NOVEL_SEARCH_HISTORY_LIMIT,
    );
    assertNovelSearchSource(signal);
    if (!await compareAndSwapNovelLocalRaw(db, NOVEL_SEARCH_HISTORY_KEY, raw, JSON.stringify(next))) {
      throw new AppError("storage", "最近搜索已变化，请重试，原有记录已保留");
    }
    return next;
  });
}

/** 清空最近搜索（仅删除该键；没有记录也算成功）。 */
export async function clearNovelSearchHistory(signal = connectionSignal()): Promise<void> {
  await withNovelSearchHistoryMutation(signal, async (db) => {
    await db.runAsync("DELETE FROM kv WHERE key = ?", [NOVEL_SEARCH_HISTORY_KEY]);
    if (await readNovelSearchHistoryRaw(db) !== null) {
      throw new AppError("storage", "最近搜索未能清空，请重试");
    }
  });
}