// Non-wired v2 history. Legacy history remains separate, with unknown origin.
import type { SQLiteDatabase } from "expo-sqlite";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { AppError } from "../lib/errors";
import {
  addDraftHistoryVersion, CURRENT_DRAFT_HISTORY_ID, DEFAULT_DRAFT_HISTORY_SETTINGS,
  DRAFT_HISTORY_MAX_OPTIONS, DRAFT_HISTORY_TRIGGERS, recomputeDraftDeltas,
  sortDraftHistoryDesc, type AddDraftHistoryVersionInput, type NovelDraftHistoryMaxVersions,
  type NovelDraftHistoryVersion,
} from "../lib/novelDraftHistory";
import { compareAndSwapNovelLocalRaw, isNovelLocalObject } from "./novelLocalStore";
import { connectionSignal } from "./syncConnection";
import { SCOPED_NOVEL_DRAFT_PREFIX, scopedNovelDraftKey, withScopedDraft, captureScopedDraftExpectation, verifyScopedDraftInTransaction, type ScopedNovelDraftIdentity, type ScopedNovelDraftSnapshot } from "./novelScopedDrafts";

export const SCOPED_NOVEL_HISTORY_PREFIX = "novel.draftHistory.v2:";
export interface ScopedNovelHistorySnapshot extends ScopedNovelDraftIdentity {
  readonly sourceSignal: AbortSignal;
  readonly pairingId: string | undefined;
  readonly versionToken: string | null;
  readonly versions: readonly Readonly<NovelDraftHistoryVersion>[];
}
export type ScopedHistoryAppendInput = Omit<AddDraftHistoryVersionInput, "projectId" | "chapterId" | "sentTag" | "savedAt"> & {
  title: string; content: string; savedAt: number;
};
export type ScopedHistoryAppendResult = {
  snapshot: ScopedNovelHistorySnapshot;
  added: boolean;
  /** Exact persisted version to mark, including the deduplicated one. */
  version: Readonly<NovelDraftHistoryVersion>;
};

const fields = new Set(["id","projectId","chapterId","title","content","savedAt","trigger","wordCount","deltaWords","sentTag"]);
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const hash = (key: string, raw: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([key, raw]));
function conflict(): never { throw new AppError("conflict", "草稿历史已变化，请重新核对；原始记录已保留"); }
function invalid(): never { throw new AppError("storage", "草稿历史记录无法精确核对，原始数据已保留"); }
function validation(): never { throw new AppError("validation", "草稿历史参数不合法"); }
function assertLease(signal: AbortSignal): void {
  if (signal !== connectionSignal() || signal.aborted) {
    throw new AppError("validation", "配对已变更，草稿历史已保留", undefined, "cancelled");
  }
}
export function scopedNovelHistoryKey(identity: ScopedNovelDraftIdentity): string {
  return SCOPED_NOVEL_HISTORY_PREFIX + scopedNovelDraftKey(identity).slice(SCOPED_NOVEL_DRAFT_PREFIX.length);
}
function candidate(identity: ScopedNovelDraftIdentity, input: ScopedHistoryAppendInput): NovelDraftHistoryVersion {
  if (!input || typeof input.id !== "string" || !input.id || input.id === CURRENT_DRAFT_HISTORY_ID ||
      typeof input.title !== "string" || typeof input.content !== "string" ||
      !Number.isSafeInteger(input.savedAt) || input.savedAt <= 0 ||
      !DRAFT_HISTORY_TRIGGERS.includes(input.trigger)) validation();
  const result = addDraftHistoryVersion([], {
    id: input.id, projectId: identity.projectId, chapterId: identity.chapterId,
    title: input.title, content: input.content, savedAt: input.savedAt, trigger: input.trigger,
  });
  if (!result.added) validation();
  return result.version;
}
async function decodeHistory(db: SQLiteDatabase, identity: ScopedNovelDraftIdentity, raw: string): Promise<NovelDraftHistoryVersion[]> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) invalid();
    // Reject duplicate names even when differently escaped in the raw JSON.
    const duplicate = await db.getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM (SELECT j.parent,j.key FROM json_tree(?) j WHERE typeof(j.key)='text' GROUP BY j.parent,j.key HAVING COUNT(*)>1)", [raw]);
    if (!duplicate || duplicate.n !== 0) invalid();
    const ids = new Set<string>();
    const versions: NovelDraftHistoryVersion[] = [];
    for (const item of parsed) {
      if (!isNovelLocalObject(item) || Object.keys(item).some(key => !fields.has(key)) ||
          item.projectId !== identity.projectId || item.chapterId !== identity.chapterId ||
          typeof item.id !== "string" || ids.has(item.id) || typeof item.sentTag !== "boolean" ||
          !Number.isSafeInteger(item.wordCount) || !(item.deltaWords === null || Number.isSafeInteger(item.deltaWords)) ||
          [...fields].some(key => !own(item, key))) invalid();
      const value = item as unknown as NovelDraftHistoryVersion;
      const canonical = candidate(identity, value);
      if (canonical.title !== value.title || canonical.content !== value.content ||
          canonical.wordCount !== value.wordCount || canonical.savedAt !== value.savedAt) invalid();
      ids.add(value.id);
      versions.push(value);
    }
    const checked = recomputeDraftDeltas(sortDraftHistoryDesc(versions));
    if (checked.some((v,index) => v.id !== versions[index].id || v.deltaWords !== versions[index].deltaWords)) invalid();
    return checked;
  } catch { return invalid(); }
}
type Slot = {raw: string | null; token: string | null; versions: NovelDraftHistoryVersion[]};
async function readSlot(db: SQLiteDatabase, identity: ScopedNovelDraftIdentity, key: string): Promise<Slot> {
  const row = await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?", [key]);
  if (!row) return {raw:null, token:null, versions:[]};
  if (typeof row.value !== "string") invalid();
  return {raw:row.value, token:await hash(key,row.value), versions:await decodeHistory(db,identity,row.value)};
}
function snapshot(identity: ScopedNovelDraftIdentity, signal: AbortSignal, pairingId: string | undefined, slot: Slot): ScopedNovelHistorySnapshot {
  return Object.freeze({...identity, sourceSignal:signal, pairingId, versionToken:slot.token,
    versions:Object.freeze(slot.versions.map(v=>Object.freeze({...v})))});
}

export async function readScopedNovelHistory(projectId:string, chapterId:string, signal:AbortSignal=connectionSignal()): Promise<ScopedNovelHistorySnapshot> {
  const result = await withScopedDraft(projectId,chapterId,signal,false,async(db,identity,context)=>
    snapshot(identity,signal,context.pairingId,await readSlot(db,identity,scopedNovelHistoryKey(identity))));
  assertLease(signal);
  return result;
}
function captureHistoryExpectation(expected: ScopedNovelHistorySnapshot) {
  if (!expected || !expected.sourceSignal || (expected.versionToken !== null &&
      (typeof expected.versionToken !== "string" || !/^[0-9a-f]{64}$/.test(expected.versionToken)))) validation();
  return Object.freeze({key:scopedNovelHistoryKey(expected),projectId:expected.projectId,chapterId:expected.chapterId,
    signal:expected.sourceSignal,pairingId:expected.pairingId,versionToken:expected.versionToken});
}
type HistoryExpectation = ReturnType<typeof captureHistoryExpectation>;
async function verifyHistoryInTransaction(db:SQLiteDatabase,identity:ScopedNovelDraftIdentity,pairingId:string|undefined,basis:HistoryExpectation) {
  assertLease(basis.signal);
  const key=scopedNovelHistoryKey(identity);
  if (key!==basis.key || pairingId!==basis.pairingId) conflict();
  const slot=await readSlot(db,identity,key);
  if (slot.token!==basis.versionToken) conflict();
  return {
    slot,
    async write(versions:NovelDraftHistoryVersion[]|null):Promise<ScopedNovelHistorySnapshot>{
      assertLease(basis.signal);
      if (versions===null) return snapshot(identity,basis.signal,pairingId,slot);
      const raw=JSON.stringify(versions);
      if (!await compareAndSwapNovelLocalRaw(db,key,slot.raw,raw)) conflict();
      return snapshot(identity,basis.signal,pairingId,{raw,versions,token:await hash(key,raw)});
    },
  };
}

async function mutateHistory<T>(expected:ScopedNovelHistorySnapshot,
  use: (slot:Slot)=>{versions:NovelDraftHistoryVersion[]|null; result:(snap:ScopedNovelHistorySnapshot)=>T}): Promise<T> {
  const basis=captureHistoryExpectation(expected);
  return withScopedDraft(basis.projectId,basis.chapterId,basis.signal,true,async(db,identity,context)=>{
    const verified=await verifyHistoryInTransaction(db,identity,context.pairingId,basis);
    const change=use(verified.slot);
    return change.result(await verified.write(change.versions));
  });
}
export function appendScopedNovelHistory(expected:ScopedNovelHistorySnapshot,input:ScopedHistoryAppendInput,
  maxVersions:NovelDraftHistoryMaxVersions=DEFAULT_DRAFT_HISTORY_SETTINGS.maxVersions): Promise<ScopedHistoryAppendResult> {
  if (!DRAFT_HISTORY_MAX_OPTIONS.includes(maxVersions)) validation();
  const incoming = candidate(expected,input);
  return mutateHistory<ScopedHistoryAppendResult>(expected,slot=>{
    const same = slot.versions.find(v=>v.id===incoming.id);
    const latest = slot.versions[0];
    // Never reuse another version's ID for a different payload, even on dedup.
    if (same && (same.title!==incoming.title || same.content!==incoming.content ||
        same.savedAt!==incoming.savedAt || same.trigger!==incoming.trigger)) conflict();
    const duplicate = same ?? (latest && latest.title===incoming.title && latest.content===incoming.content ? latest : undefined);
    if (duplicate) return {versions:null,result:snap=>({snapshot:snap,added:false,version:snap.versions.find(v=>v.id===duplicate.id)!})};
    const retained = [incoming,...slot.versions.slice(0,maxVersions-1)];
    const versions = recomputeDraftDeltas(sortDraftHistoryDesc(retained));
    return {versions,result:snap=>({snapshot:snap,added:true,version:snap.versions.find(v=>v.id===incoming.id)!})};
  });
}

export function markScopedNovelHistorySent(expected:ScopedNovelHistorySnapshot,
  target:Pick<NovelDraftHistoryVersion,"id"|"title"|"content"|"savedAt">): Promise<ScopedNovelHistorySnapshot> {
  if (!target || typeof target.id !== "string" || typeof target.title !== "string" ||
      typeof target.content !== "string" || !Number.isSafeInteger(target.savedAt)) validation();
  const {id,title,content,savedAt} = target;
  return mutateHistory<ScopedNovelHistorySnapshot>(expected,slot=>{
    const match = slot.versions.find(v=>v.id===id);
    if (!match || match.title!==title || match.content!==content || match.savedAt!==savedAt) conflict();
    return {versions:match.sentTag ? null : slot.versions.map(v=>v.id===id ? {...v,sentTag:true}:v),result:snap=>snap};
  });
}

export interface ScopedHistoryRestoreResult {
  readonly history: ScopedNovelHistorySnapshot;
  readonly draft: ScopedNovelDraftSnapshot;
  readonly backup: Readonly<NovelDraftHistoryVersion>;
}
/** Exact already-saved current draft + explicit selected history version.
 * No absent/current-editor fallback: the future editor must flush and capture
 * its verified current draft before requesting this operation. Both writes
 * share one source lease and BEGIN IMMEDIATE; no v1 or outbox touched. */
export async function restoreScopedNovelHistory(
  expectedHistory:ScopedNovelHistorySnapshot, expectedDraft:ScopedNovelDraftSnapshot,
  target:Pick<NovelDraftHistoryVersion,"id"|"title"|"content"|"savedAt"|"trigger">,
  backupId:string, savedAt:number, maxVersions:NovelDraftHistoryMaxVersions=DEFAULT_DRAFT_HISTORY_SETTINGS.maxVersions,
):Promise<ScopedHistoryRestoreResult>{
  const historyBasis=captureHistoryExpectation(expectedHistory);
  const draftBasis=captureScopedDraftExpectation(expectedDraft);
  if (!target || typeof target.id!=="string" || typeof target.title!=="string" || typeof target.content!=="string" ||
      !Number.isSafeInteger(target.savedAt) || !DRAFT_HISTORY_TRIGGERS.includes(target.trigger) ||
      typeof backupId!=="string" || !backupId || backupId===CURRENT_DRAFT_HISTORY_ID ||
      !Number.isSafeInteger(savedAt) || savedAt<=0 || !DRAFT_HISTORY_MAX_OPTIONS.includes(maxVersions)) validation();
  const selected={id:target.id,title:target.title,content:target.content,savedAt:target.savedAt,trigger:target.trigger};
  if (historyBasis.projectId!==draftBasis.projectId || historyBasis.chapterId!==draftBasis.chapterId ||
      historyBasis.signal!==draftBasis.signal || historyBasis.pairingId!==draftBasis.pairingId ||
      historyBasis.key.slice(SCOPED_NOVEL_HISTORY_PREFIX.length)!==draftBasis.key.slice(SCOPED_NOVEL_DRAFT_PREFIX.length)) conflict();
  return withScopedDraft(historyBasis.projectId,historyBasis.chapterId,historyBasis.signal,true,async(db,identity,context,draftKey)=>{
    const verifiedHistory=await verifyHistoryInTransaction(db,identity,context.pairingId,historyBasis);
    const verifiedDraft=await verifyScopedDraftInTransaction(db,identity,context,draftKey,draftBasis);
    const prior=verifiedDraft.draft;
    const versions=verifiedHistory.slot.versions;
    const match=versions.find(version=>version.id===selected.id);
    if (!prior || !match || match.title!==selected.title || match.content!==selected.content ||
        match.savedAt!==selected.savedAt || match.trigger!==selected.trigger ||
        versions.some(version=>version.id===backupId) || (prior.title===match.title && prior.content===match.content)) conflict();
    if (!match.content.trim()) validation();
    // A restore is a new local edit, even if the system clock has moved back.
    // Keep the new version ahead of both the acknowledged current draft and
    // the retained history head. A rollback cannot masquerade as an older
    // already-submitted revision merely because its wall clock was stale.
    const restoredAt=Math.max(savedAt,prior.savedAt+1,(versions[0]?.savedAt??0)+1);
    if(!Number.isSafeInteger(restoredAt))validation();
    const backup=candidate(identity,{id:backupId,title:prior.title,content:prior.content,savedAt:restoredAt,trigger:"before_restore"});
    // Selected version and exact pre-restore draft are protected even when
    // the selected version was oldest or the clock moved backwards.
    const retained=[backup,match,...versions.filter(version=>version.id!==match.id).slice(0,maxVersions-2)];
    const history=await verifiedHistory.write(recomputeDraftDeltas(sortDraftHistoryDesc(retained)));
    const draft=await verifiedDraft.write({...prior,title:match.title,content:match.content,savedAt:restoredAt});
    return Object.freeze({history,draft,backup:history.versions.find(version=>version.id===backupId)!});
  });
}
