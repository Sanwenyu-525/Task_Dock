// Isolated source-aware local draft domain. No production callers yet.
// v1 remains a separate local-unknown recovery store; never read or modify it here.
import type { SQLiteDatabase } from "expo-sqlite";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { AppError } from "../lib/errors";
import { countNovelDraftWords, upsertNovelDraft, type NovelEditDraft } from "../lib/novelEditDrafts";
import { validNovelDraftDestination } from "../lib/sync/novelDraftDestination";
import { resolveNovelMirrorSourceContextInTransaction, withCurrentNovelMirrorSourceReadSnapshot, type NovelMirrorReadContext } from "./novelProgress";
import { compareAndSwapNovelLocalRaw, isNovelLocalObject, withLocalNovelConnection } from "./novelLocalStore";
import { connectionSignal, loadConnection, withLocalConnectionQueue } from "./syncConnection";
import type { NovelChapter } from "./novels";

export const SCOPED_NOVEL_DRAFT_PREFIX = "novel.editDrafts.v2:";
export type ScopedNovelDraftSource =
  | { readonly kind: "local" }
  | { readonly kind: "mirror"; readonly destination: string };
export interface ScopedNovelDraftIdentity {
  readonly source: ScopedNovelDraftSource;
  readonly projectId: string;
  readonly chapterId: string;
}
export interface ScopedNovelDraftSnapshot extends ScopedNovelDraftIdentity {
  readonly sourceSignal: AbortSignal;
  readonly pairingId: string | undefined;
  /** null means an actually absent slot, not an unreadable one. */
  readonly versionToken: string | null;
  readonly draft: NovelEditDraft | null;
}

const own = (record: object, field: string) => Object.prototype.hasOwnProperty.call(record, field);
const knownFields = new Set(["title", "content", "savedAt", "baseUpdatedAt", "baseContent"]);
const hash = (key: string, raw: string) =>
  digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([key, raw]));

export function scopedNovelDraftKey(identity: ScopedNovelDraftIdentity): string {
  const { source, projectId, chapterId } = identity;
  if (typeof projectId !== "string" || !projectId || typeof chapterId !== "string" || !chapterId ||
      !source || (source.kind !== "local" && source.kind !== "mirror")) {
    throw new AppError("validation", "本机草稿位置不合法");
  }
  const tuple = source.kind === "local" ? ["local"] : ["mirror", validNovelDraftDestination(source.destination)];
  if (source.kind === "mirror" && !tuple[1]) throw new AppError("validation", "本机草稿来源不合法");
  return SCOPED_NOVEL_DRAFT_PREFIX + JSON.stringify([tuple, projectId, chapterId]);
}

function assertLease(signal: AbortSignal): void {
  if (signal !== connectionSignal() || signal.aborted) {
    throw new AppError("validation", "配对已变更，原有草稿已保留", undefined, "cancelled");
  }
}

function conflict(): never {
  throw new AppError("conflict", "本机草稿已变化，请重新核对；原有草稿已保留");
}

function invalidRecord(): never {
  throw new AppError("storage", "本机草稿原始记录无法精确核对，原始数据已保留");
}

function sourceFromContext(context: NovelMirrorReadContext): ScopedNovelDraftSource {
  if (context.source === "local" && context.destination === null) return Object.freeze({ kind: "local" });
  if (context.source === "mirror" && context.destination && validNovelDraftDestination(context.destination)) {
    return Object.freeze({ kind: "mirror", destination: context.destination });
  }
  throw new AppError("storage", "草稿来源无法核验，原有草稿已保留");
}

const VISIBLE_SCOPED_CHAPTER=`c.deleted_at IS NULL AND
  (c.volume_id IS NULL OR EXISTS (SELECT 1 FROM novel_volumes v
    WHERE v.id=c.volume_id AND v.project_id=c.project_id AND v.deleted_at IS NULL))`;
/** Transaction-only shared visible-chapter admission; does not acquire a connection gate. */
export async function assertScopedNovelChapterVisible(db: SQLiteDatabase, projectId: string, chapterId: string): Promise<void> {
  const target = await db.getFirstAsync<{ id: string }>(
    `SELECT c.id FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
      WHERE p.id=? AND p.deleted_at IS NULL AND c.id=? AND ${VISIBLE_SCOPED_CHAPTER}`,
    [projectId, chapterId],
  );
  if (!target) throw new AppError("conflict", "章节已变化或不可用，原有本机草稿已保留");
}

function normalizeInput(draft: NovelEditDraft): NovelEditDraft {
  if (!draft || typeof draft.title !== "string" || typeof draft.content !== "string" ||
      !Number.isSafeInteger(draft.savedAt) || draft.savedAt < 0 ||
      !Number.isSafeInteger(draft.baseUpdatedAt) || draft.baseUpdatedAt < 0 ||
      (own(draft, "baseContent") && typeof draft.baseContent !== "string") ||
      Object.keys(draft).some(field => !knownFields.has(field))) {
    throw new AppError("validation", "草稿内容不合法");
  }
  const prepared = upsertNovelDraft({}, "p", "c", draft)?.p?.c;
  if (!prepared || (own(draft, "baseContent") && !own(prepared, "baseContent"))) {
    throw new AppError("validation", "草稿内容不合法");
  }
  return prepared;
}

/** A future-format record is not safe to overwrite. Reject duplicate keys and
 * unknown fields instead of coercing them or losing integer precision. The
 * per-slot physical key means siblings need never be parsed or rewritten. */
async function decodeSlot(db: SQLiteDatabase, raw: string): Promise<NovelEditDraft> {
  let record: unknown;
  try {
    record = JSON.parse(raw);
    if (!isNovelLocalObject(record)) invalidRecord();
    const summary = await db.getFirstAsync<{ entries: number; unique_keys: number }>(
      "SELECT COUNT(*) AS entries, COUNT(DISTINCT key) AS unique_keys FROM json_each(?)", [raw],
    );
    if (!summary || summary.entries !== summary.unique_keys || Object.keys(record).some(field => !knownFields.has(field))) {
      invalidRecord();
    }
    const value = record as unknown as NovelEditDraft;
    const checked = normalizeInput(value);
    if (checked.title !== value.title || checked.content !== value.content ||
        checked.savedAt !== value.savedAt || checked.baseUpdatedAt !== value.baseUpdatedAt ||
        own(checked, "baseContent") !== own(value, "baseContent") ||
        checked.baseContent !== value.baseContent) invalidRecord();
    return checked;
  } catch { return invalidRecord(); }
}

async function readSlot(db: SQLiteDatabase, key: string): Promise<{
  raw: string | null; draft: NovelEditDraft | null; versionToken: string | null;
}> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key=?", [key]);
  if (!row) return { raw: null, draft: null, versionToken: null };
  if (typeof row.value !== "string") invalidRecord();
  const draft = await decodeSlot(db, row.value);
  return { raw: row.value, draft, versionToken: await hash(key, row.value) };
}

function snapshot(identity: ScopedNovelDraftIdentity, signal: AbortSignal, pairingId: string | undefined,
  slot: { draft: NovelEditDraft | null; versionToken: string | null }): ScopedNovelDraftSnapshot {
  return Object.freeze({ ...identity, sourceSignal: signal, pairingId, versionToken: slot.versionToken,
    draft: slot.draft ? Object.freeze({ ...slot.draft }) : null });
}

/** One connection queue + own transaction. The source-only real resolver rejects
 * legacy/malformed authorization and unpaired residual mirror markers. Holding
 * the connection queue through commit makes the captured lease nontransferable. */
/** Internal composition boundary: callback must not start a nested transaction. */
export async function withScopedDraft<T>(projectId: string, chapterId: string, signal: AbortSignal, write: boolean,
  use: (db: SQLiteDatabase, identity: ScopedNovelDraftIdentity, context: NovelMirrorReadContext, key: string) => Promise<T>): Promise<T> {
  if (!projectId || !chapterId) throw new AppError("validation", "本机草稿位置不合法");
  assertLease(signal);
  return withLocalConnectionQueue(async () => {
    assertLease(signal);
    const connection = await loadConnection();
    assertLease(signal);
    return withLocalNovelConnection(async db => {
      await db.execAsync(write ? "BEGIN IMMEDIATE" : "BEGIN");
      try {
        const context = await resolveNovelMirrorSourceContextInTransaction(db, signal, connection);
        assertLease(signal);
        if (!context) throw new AppError("storage", "草稿来源无法核验，原有草稿已保留");
        await assertScopedNovelChapterVisible(db, projectId, chapterId);
        const identity = Object.freeze({ source: sourceFromContext(context), projectId, chapterId });
        const key = scopedNovelDraftKey(identity);
        const result = await use(db, identity, context, key);
        assertLease(signal);
        await db.execAsync("COMMIT");
        return result;
      } catch (error) {
        try { await db.execAsync("ROLLBACK"); } catch { /* original failure wins */ }
        throw error;
      }
    });
  });
}

export async function readScopedNovelDraft(projectId: string, chapterId: string,
  signal: AbortSignal = connectionSignal()): Promise<ScopedNovelDraftSnapshot> {
  const result = await withScopedDraft(projectId, chapterId, signal, false, async (db, identity, context, key) =>
    snapshot(identity, signal, context.pairingId, await readSlot(db, key)));
  assertLease(signal);
  return result;
}

/** The atomic single-chapter presentation contract. No whole-book/body scan. */
export type ScopedWorkspaceDraft =
  |Readonly<{status:"saved"|"absent";snapshot:ScopedNovelDraftSnapshot}>
  |Readonly<{status:"unreadable"}>;
interface ScopedChapterWorkspaceContext extends ScopedNovelDraftIdentity {
  readonly sourceSignal:AbortSignal;readonly pairingId:string|undefined;
}
export interface ScopedChapterWorkspaceReady extends ScopedChapterWorkspaceContext {
  readonly status:"ready";
  readonly original:Readonly<NovelChapter>;
  readonly projectStatus:string;
  readonly serverRevision:number;
  /** Exact observed original and source. Not a future authorization grant. */
  readonly originalVersionToken:string;
  readonly draft:ScopedWorkspaceDraft;
}
export type ScopedChapterWorkspaceSnapshot=ScopedChapterWorkspaceReady|
  Readonly<ScopedChapterWorkspaceContext&{status:"missing"}>;

/** Internal read-only composition boundary. Caller already holds the real
 * withCurrentNovelMirrorSourceReadSnapshot context; never re-enter the FIFO.
 * A damaged current slot is distinct from absence and no v1/foreign key is read. */
export async function readScopedChapterWorkspaceAtSnapshot(context:NovelMirrorReadContext,projectId:string,chapterId:string,
  signal:AbortSignal):Promise<ScopedChapterWorkspaceSnapshot>{
  assertLease(signal);
  const {db,pairingId}=context, source=sourceFromContext(context),identity=Object.freeze({source,projectId,chapterId});
  const key=scopedNovelDraftKey(identity),common={...identity,sourceSignal:signal,pairingId};
  const row=await db.getFirstAsync<{
    id:string;project_id:string;volume_id:string|null;title:string;content:string;word_count:number;sort_order:number;
    updated_at:number;server_rev:number;project_status:string;
  }>(`SELECT c.id,c.project_id,c.volume_id,c.title,c.content,c.word_count,c.sort_order,c.updated_at,c.server_rev,p.status project_status
      FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
      WHERE p.id=? AND p.deleted_at IS NULL AND c.id=? AND ${VISIBLE_SCOPED_CHAPTER}`,[projectId,chapterId]);
  assertLease(signal);
  if(!row)return Object.freeze({...common,status:"missing" as const});
  if(row.id!==chapterId||row.project_id!==projectId||typeof row.title!=="string"||typeof row.content!=="string"||typeof row.project_status!=="string"||
    (row.volume_id!==null&&typeof row.volume_id!=="string")||!Number.isSafeInteger(row.word_count)||row.word_count<0||
    !Number.isSafeInteger(row.sort_order)||!Number.isSafeInteger(row.server_rev)||row.server_rev<0||!Number.isSafeInteger(row.updated_at)||row.updated_at<0)
    throw new AppError("storage","当前章节原稿无法核对，请重新同步后重试");
  const original:NovelChapter={id:row.id,projectId:row.project_id,volumeId:row.volume_id,title:row.title,content:row.content,
    wordCount:row.word_count,sortOrder:row.sort_order,updatedAt:row.updated_at};
  const originalVersionToken=await hash("novel.original.v2:"+key.slice(SCOPED_NOVEL_DRAFT_PREFIX.length),
    JSON.stringify([pairingId??null,original,row.server_rev,row.project_status]));
  let draft:ScopedWorkspaceDraft;
  try{
    const slot=await readSlot(db,key);
    draft=Object.freeze({status:slot.draft?"saved" as const:"absent" as const,snapshot:snapshot(identity,signal,pairingId,slot)});
  }catch(error){
    if(!(error instanceof AppError)||error.kind!=="storage")throw error;
    draft=Object.freeze({status:"unreadable" as const});
  }
  assertLease(signal);
  return Object.freeze({...common,status:"ready" as const,original:Object.freeze(original),projectStatus:row.project_status,
    serverRevision:row.server_rev,originalVersionToken,draft});
}

/** Only metadata is handed to the shelf/TOC. An unreadable slot is neither
 * absent nor authority to overwrite it; the exact body stays on disk. */
export type ScopedNovelDraftCatalogEntry =
  | Readonly<{ chapterId:string; status:"absent"; versionToken:null }>
  | Readonly<{ chapterId:string; status:"unreadable" }>
  | Readonly<{ chapterId:string; status:"saved"; versionToken:string; title:string; wordCount:number; savedAt:number }>;
interface ScopedNovelDraftCatalogContext {
  readonly source:ScopedNovelDraftSource;
  readonly projectId:string;
  readonly sourceSignal:AbortSignal;
  readonly pairingId:string|undefined;
}
export interface ScopedNovelDraftCatalogReady extends ScopedNovelDraftCatalogContext {
  readonly status:"ready";
  /** Keyed by chapterId for presentation; list order is independent of TOC order. */
  readonly entries:readonly ScopedNovelDraftCatalogEntry[];
  readonly visibleChapterCount:number;
  readonly verifiedDraftCount:number;
  readonly verifiedDraftWordCount:number;
  readonly unreadableCount:number;
  readonly allSlotsVerified:boolean;
}
export type ScopedNovelDraftCatalog =
  | ScopedNovelDraftCatalogReady
  | (ScopedNovelDraftCatalogContext & Readonly<{ status:"missing" }>)
  | Readonly<{ status:"unverified"; projectId:string; sourceSignal:AbortSignal }>;

const CATALOG_CHUNK = 32; // Bound private raw-text memory and SQL placeholders.

/** One source-verified read transaction across the entire visible project.
 * Construct every physical key with the actual writer, query only those exact
 * keys, and never scan or normalize the unclaimed v1 archive or another mirror.
 * The returned metadata contains no chapter or draft bodies. */
export async function readScopedNovelDraftCatalog(projectId:string,
  signal:AbortSignal=connectionSignal()):Promise<ScopedNovelDraftCatalog> {
  if (!projectId || typeof projectId!=="string") throw new AppError("validation","本机草稿目录位置不合法");
  assertLease(signal);
  const view=await withCurrentNovelMirrorSourceReadSnapshot<ScopedNovelDraftCatalogReady | (ScopedNovelDraftCatalogContext & {status:"missing"})>(async context=>{
    const {db,pairingId}=context;
    const source=sourceFromContext(context);
    const common={source,projectId,sourceSignal:signal,pairingId};
    const project=await db.getFirstAsync<{id:string}>("SELECT id FROM novel_projects WHERE id=? AND deleted_at IS NULL",[projectId]);
    if (!project) return Object.freeze({...common,status:"missing" as const});
    const chapterRows=await db.getAllAsync<{id:string}>(
      `SELECT c.id FROM novel_chapters c WHERE c.project_id=? AND ${VISIBLE_SCOPED_CHAPTER}
        ORDER BY c.id`,[projectId]);
    const entries:ScopedNovelDraftCatalogEntry[]=[];
    let verifiedDraftWordCount=0,verifiedDraftCount=0,unreadableCount=0;
    for(let i=0;i<chapterRows.length;i+=CATALOG_CHUNK){
      assertLease(signal);
      const batch=chapterRows.slice(i,i+CATALOG_CHUNK);
      const keys=batch.map(chapter=>scopedNovelDraftKey({source,projectId,chapterId:chapter.id}));
      const rows=await db.getAllAsync<{key:string;value:string}>(
        `SELECT key,value FROM kv WHERE key IN (${keys.map(()=>"?").join(",")})`,keys);
      const present=new Map(rows.map(row=>[row.key,row.value]));
      for(let index=0;index<batch.length;index++){
        assertLease(signal);
        const chapterId=batch[index].id,key=keys[index];
        if(!present.has(key)){
          entries.push(Object.freeze({chapterId,status:"absent",versionToken:null}));
          continue;
        }
        try {
          const raw=present.get(key);
          if(typeof raw!=="string") invalidRecord();
          const draft=await decodeSlot(db,raw);
          const versionToken=await hash(key,raw);
          const wordCount=countNovelDraftWords(draft.content);
          entries.push(Object.freeze({chapterId,status:"saved",versionToken,title:draft.title,wordCount,savedAt:draft.savedAt}));
          verifiedDraftCount++;verifiedDraftWordCount+=wordCount;
        } catch {
          // Keep the record exactly as-is. Expose the inability to verify this
          // slot; never present it as an empty draft or include partial counts.
          entries.push(Object.freeze({chapterId,status:"unreadable"}));
          unreadableCount++;
        }
      }
    }
    assertLease(signal);
    return Object.freeze({...common,status:"ready" as const,entries:Object.freeze(entries),visibleChapterCount:chapterRows.length,
      verifiedDraftCount,verifiedDraftWordCount,unreadableCount,allSlotsVerified:unreadableCount===0});
  },signal);
  assertLease(signal);
  return view.status==="ready" ? view.value : Object.freeze({status:"unverified",projectId,sourceSignal:signal});
}

/** A delayed navigation from a catalogue card may not adopt a newly saved
 * draft at the same chapter. Load the selected body only if its observed
 * token and actual source/generation still match. */
export async function readScopedDraftFromCatalog(catalog:ScopedNovelDraftCatalogReady, chapterId:string):Promise<ScopedNovelDraftSnapshot> {
  if(!catalog || catalog.status!=="ready" || typeof chapterId!=="string" || !chapterId)
    throw new AppError("validation","本机草稿目录选择无效");
  const signal=catalog.sourceSignal;
  assertLease(signal);
  const selected=catalog.entries.find(entry=>entry.chapterId===chapterId);
  if(!selected) conflict();
  if(selected.status==="unreadable") invalidRecord();
  const expectedKey=scopedNovelDraftKey({source:catalog.source,projectId:catalog.projectId,chapterId});
  const token=selected.versionToken,pairingId=catalog.pairingId;
  const current=await readScopedNovelDraft(catalog.projectId,chapterId,signal);
  if(scopedNovelDraftKey(current)!==expectedKey || current.pairingId!==pairingId || current.versionToken!==token) conflict();
  return current;
}

/** Immutable, exact write basis; the caller-supplied draft object is never trusted. */
export function captureScopedDraftExpectation(expected: ScopedNovelDraftSnapshot) {
  if (!expected || !expected.sourceSignal || (expected.versionToken !== null &&
      (typeof expected.versionToken !== "string" || !/^[0-9a-f]{64}$/.test(expected.versionToken)))) {
    throw new AppError("validation", "本机草稿版本无效");
  }
  return Object.freeze({ key: scopedNovelDraftKey(expected), versionToken: expected.versionToken,
    projectId: expected.projectId, chapterId: expected.chapterId, signal: expected.sourceSignal, pairingId: expected.pairingId });
}
type DraftExpectation = ReturnType<typeof captureScopedDraftExpectation>;

/** Internal transaction-only writer. Scope and token are checked from the live
 * transaction before exposing the verified raw draft; all mutations share the
 * same normalizer and exact raw CAS. Never call outside withScopedDraft. */
export async function verifyScopedDraftInTransaction(db: SQLiteDatabase, identity: ScopedNovelDraftIdentity,
  context: NovelMirrorReadContext, key: string, expected: DraftExpectation) {
  assertLease(expected.signal);
  if (key !== expected.key || scopedNovelDraftKey(identity) !== key || context.pairingId !== expected.pairingId) conflict();
  const prior = await readSlot(db, key);
  if (prior.versionToken !== expected.versionToken) conflict();
  return {
    draft: prior.draft ? Object.freeze({ ...prior.draft }) : null,
    async write(draft: NovelEditDraft | null): Promise<ScopedNovelDraftSnapshot> {
      assertLease(expected.signal);
      if (draft === null) {
        if (prior.raw !== null) {
          const result = await db.runAsync("DELETE FROM kv WHERE key=? AND value=?", [key, prior.raw]);
          if (result.changes !== 1) conflict();
        }
        return snapshot(identity, expected.signal, context.pairingId, { draft: null, versionToken: null });
      }
      const prepared = normalizeInput(draft);
      const raw = JSON.stringify(prepared);
      if (!await compareAndSwapNovelLocalRaw(db, key, prior.raw, raw)) conflict();
      return snapshot(identity, expected.signal, context.pairingId, { draft: prepared, versionToken: await hash(key, raw) });
    },
  };
}

async function mutateScopedDraft(expected: ScopedNovelDraftSnapshot, draft: NovelEditDraft | null): Promise<ScopedNovelDraftSnapshot> {
  const basis = captureScopedDraftExpectation(expected);
  return withScopedDraft(basis.projectId, basis.chapterId, basis.signal, true, async (db, identity, context, key) => {
    const verified = await verifyScopedDraftInTransaction(db, identity, context, key, basis);
    return verified.write(draft);
  });
}

export function saveScopedNovelDraft(expected: ScopedNovelDraftSnapshot, draft: NovelEditDraft): Promise<ScopedNovelDraftSnapshot> {
  // Capture normalized fields at invocation, not after an asynchronous queue wait.
  return mutateScopedDraft(expected, normalizeInput(draft));
}

export function deleteScopedNovelDraft(expected: ScopedNovelDraftSnapshot): Promise<ScopedNovelDraftSnapshot> {
  return mutateScopedDraft(expected, null);
}
