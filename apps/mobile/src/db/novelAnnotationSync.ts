import * as Crypto from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";
import type { Change, Op, PushResult, SyncPatch } from "../lib/sync/protocol";
import { novelDraftDestination, NOVEL_MIRROR_DESTINATION_KEY, validNovelDraftDestination } from "../lib/sync/novelDraftDestination";
import { getDatabase } from "./database";
import { getNovelProgressScopeChapter, resolveNovelMirrorSourceContextInTransaction, type NovelProgressPermit } from "./novelProgress";
import { withLocalNovelConnection } from "./novelLocalStore";
import { AppError } from "../lib/errors";
import { connectionSignal, loadConnection, withLocalConnectionQueue, withSyncConnection } from "./syncConnection";
import { notifyLocalChange } from "../lib/sync/localChange";
import type { NovelAnnotation, NovelAnnotationKind, NovelAnnotationMap, AnnotationConflictView } from "../lib/novelAnnotations";
import { isNovelAnnotationKind, normalizeAnnotationNote } from "../lib/novelAnnotations";
import { sha256Hex } from "../lib/sync/sha256";
import { decodeUTF8 } from "tweetnacl-util";

export const ANNOTATION_ENTITY = "novel_annotation" as const;
export interface AnnotationFields {
  projectId: string; chapterId: string; paragraphIndex: number;
  excerpt: string; note: string; anchorHash: string | null;
  chapterHash: string | null; timestamp: number;
  kind?: NovelAnnotationKind;
}
export interface AnnotationRow {
  id: string; local_json: string; local_deleted: number; server_rev: number;
  server_json: string | null; server_deleted: number; dirty: number;
  pending_json: string | null; awaiting_pull: number; conflict_json: string | null;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hash = (s: unknown): s is string | null => s === null || typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const ANNOTATION_FIELDS=["projectId","chapterId","paragraphIndex","excerpt","note","anchorHash","chapterHash","timestamp"] as const;
const ownField=(record:object,key:string)=>Object.prototype.hasOwnProperty.call(record,key);
export function parseAnnotation(value: Record<string, unknown>): AnnotationFields {
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid novel annotation snapshot");
  const typed=ownField(value,"kind");
  const { projectId, chapterId, paragraphIndex, excerpt, note, anchorHash, chapterHash, timestamp, kind } = value;
  if(Object.keys(value).length!==ANNOTATION_FIELDS.length+(typed?1:0)||
    !ANNOTATION_FIELDS.every(key=>ownField(value,key))||(typed&&!isNovelAnnotationKind(kind)))
    throw new Error("Invalid novel annotation fields or kind");
  if (typeof projectId !== "string" || !projectId || typeof chapterId !== "string" || !chapterId ||
    typeof paragraphIndex !== "number" || !Number.isSafeInteger(paragraphIndex) || paragraphIndex < 0 ||
    typeof excerpt !== "string" || !excerpt || excerpt.length > 120 ||
    typeof note !== "string" || note.length > 500 || !hash(anchorHash) || !hash(chapterHash) ||
    typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp <= 0)
    throw new Error("Invalid novel annotation snapshot");
  return { projectId, chapterId, paragraphIndex, excerpt, note, anchorHash, chapterHash, timestamp,
    ...(isNovelAnnotationKind(kind)?{kind}:{}) };
}
const canonical = (f: AnnotationFields) => JSON.stringify(parseAnnotation({...f}));
const parse = (s: string) => parseAnnotation(JSON.parse(s));
const baseCanonical=(f:AnnotationFields)=>{const {kind:_,...base}=f;return canonical(base);};
/** Unknown type is NOT a legacy absence. This is a read-only projection; the
 * raw row remains unchanged, and it never earns a mutation/delivery token. */
function readableFields(value:unknown):{fields:AnnotationFields;kindUnverified:boolean}{
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid stored annotation snapshot");
  const record=value as Record<string,unknown>,kindUnverified=ownField(record,"kind")&&!isNovelAnnotationKind(record.kind);
  if(kindUnverified){const {kind:_,...base}=record;return {fields:parseAnnotation(base),kindUnverified};}
  return {fields:parseAnnotation(record),kindUnverified:false};
}
function parseReadable(raw:string){return readableFields(JSON.parse(raw));}
function annotationKindConflict(row:AnnotationRow):boolean{
  try{
    const local=parseReadable(row.local_json),server=row.server_json===null?null:parseReadable(row.server_json);
    const pending=row.pending_json===null?null:readableFields(JSON.parse(row.pending_json).patch);
    return local.kindUnverified||!!server?.kindUnverified||!!pending?.kindUnverified;
  }catch{return true;}
}
const currentAnnotationLease = (signal:AbortSignal):boolean => !signal.aborted && signal===connectionSignal();
function assertAnnotationLease(signal?:AbortSignal):void {
  if(signal && !currentAnnotationLease(signal)) throw new AppError("validation","批注同步来源已变化",undefined,"cancelled");
}
async function transaction<T>(fn: (db: SQLiteDatabase) => Promise<T>, signal?:AbortSignal): Promise<T> {
  const db = getDatabase();
  let result!: T;
  // Exclusive native transaction prevents unrelated async statements from entering this commit.
  // Pairing can invalidate the lease while the SQL promise is in flight. Check
  // after its final statement while throwing can still roll back the transaction.
  await db.withExclusiveTransactionAsync(async tx => {
    assertAnnotationLease(signal);
    result = await fn(tx);
    assertAnnotationLease(signal);
  });
  return result;
}
const get = (db: SQLiteDatabase, destination: string, id: string) =>
  db.getFirstAsync<AnnotationRow>("SELECT * FROM novel_annotations WHERE destination=? AND id=?", [destination,id]);

/** The timestamp is a wall-clock field supplied by either client, and may
 * remain identical across a server edit/restore. Authority must be an exact
 * observation of the row and revision, scoped to its original destination.
 * Pending delivery itself does not change this edit token. */
function annotationEditVersion(destination:string,row:AnnotationRow):string {
  return sha256Hex(decodeUTF8(JSON.stringify([destination,row.id,row.local_json,row.local_deleted,
    row.server_rev,row.server_json,row.server_deleted,row.conflict_json])));
}
/** Healthy writes deliberately keep dirty=1 through frozen send and ACK
 * until authoritative readback. An inconsistent old/damaged row may still
 * contain a valid visible excerpt; it is not proof of synchronization. */
function annotationReadState(row:AnnotationRow):NonNullable<NovelAnnotation["syncState"]>{
  const pending=row.pending_json!==null,conflict=row.conflict_json!==null;
  if(annotationKindConflict(row)||[row.dirty,row.awaiting_pull,row.local_deleted,row.server_deleted].some(v=>v!==0&&v!==1)||
    !Number.isSafeInteger(row.server_rev)||row.server_rev<0||(row.server_rev===0)!==(row.server_json===null)||
    (row.awaiting_pull===1&&!pending)||
    (row.dirty===0&&(pending||row.awaiting_pull===1||conflict||row.server_json===null||
      row.local_json!==row.server_json||row.local_deleted!==row.server_deleted)))return "unverified";
  return conflict?"conflict":row.dirty?"pending":"synced";
}
function matchesAnnotationVersion(destination:string,row:AnnotationRow,token:string):boolean {
  return annotationReadState(row)!=="unverified" && typeof token==="string" && /^[0-9a-f]{64}$/.test(token) &&
    token===annotationEditVersion(destination,row);
}

export async function saveScopedAnnotation(permit: NovelProgressPermit, fields: AnnotationFields,
  expected: { id: string; timestamp: number; versionToken: string } | null): Promise<string> {
  const normalized = parseAnnotation({...fields});
  const saved = await withSyncConnection(permit.signal, permit.connection, async connection => {
    const destination = novelDraftDestination(connection);
    if (!destination) throw new Error("Missing annotation source");
    return transaction(async db => {
      if (!await getNovelProgressScopeChapter(db,destination,fields.projectId,fields.chapterId)) throw new Error("Annotation chapter unavailable");
      const id = expected?.id ?? Crypto.randomUUID();
      const prior = await get(db,destination,id);
      if (expected && (!prior || prior.local_deleted || prior.conflict_json || parse(prior.local_json).timestamp !== expected.timestamp || !matchesAnnotationVersion(destination,prior,expected.versionToken))) throw new Error("Annotation changed");
      let next=normalized;
      if (prior) {
        if(!expected||annotationReadState(prior)==="unverified")throw new Error("Annotation changed");
        const old = parse(prior.local_json);
        if (old.projectId !== fields.projectId || old.chapterId !== fields.chapterId) throw new Error("Annotation source changed");
        if(old.kind&&normalized.kind&&old.kind!==normalized.kind)throw new Error("Annotation kind changed");
        if(old.kind&&!normalized.kind)next={...normalized,kind:old.kind};
      }
      if(next.kind==="annotation"&&!normalizeAnnotationNote(next.note))throw new Error("批注内容不能为空");
      if (permit.signal.aborted) throw new Error("Annotation source changed");
      await db.runAsync("INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json) VALUES(?,?,?,?,?,?) ON CONFLICT(destination,id) DO UPDATE SET local_json=excluded.local_json,paragraph_index=excluded.paragraph_index,dirty=1",
        [destination,id,fields.projectId,fields.chapterId,fields.paragraphIndex,canonical(next)]);
      return id;
    },permit.signal);
  });
  if(currentAnnotationLease(permit.signal)) notifyLocalChange();
  return saved;
}
export async function deleteScopedAnnotation(permit: NovelProgressPermit, projectId: string, id: string, expectedTimestamp: number, versionToken: string): Promise<void> {
  await withSyncConnection(permit.signal,permit.connection,async connection => {
    const destination=novelDraftDestination(connection);
    if (!destination) throw new Error("Missing annotation source");
    await transaction(async db => {
      const row=await get(db,destination,id);
      const fields=row && parse(row.local_json);
      if (!row || !fields || fields.projectId !== projectId || fields.timestamp !== expectedTimestamp || row.local_deleted || row.conflict_json || !matchesAnnotationVersion(destination,row,versionToken) ||
          !await getNovelProgressScopeChapter(db,destination,fields.projectId,fields.chapterId) || permit.signal.aborted)
        throw new Error("Annotation changed");
      await db.runAsync("UPDATE novel_annotations SET local_deleted=1,dirty=1 WHERE destination=? AND id=?",[destination,id]);
    },permit.signal);
  });
  if(currentAnnotationLease(permit.signal)) notifyLocalChange();
}

export async function listScopedAnnotations(destination: string): Promise<AnnotationRow[]> {
  return getDatabase().getAllAsync<AnnotationRow>("SELECT * FROM novel_annotations WHERE destination=? AND (local_deleted=0 OR conflict_json IS NOT NULL) ORDER BY id",[destination]);
}
export async function annotationCursor(destination: string): Promise<string> {
  return (await getDatabase().getFirstAsync<{cursor:string}>("SELECT cursor FROM novel_annotation_cursors WHERE destination=?",[destination]))?.cursor ?? "";
}
/** The capability ledger is per exact destination AND pairing generation.
 * It describes an authenticated observation, not a new send authorization or
 * a substitute for the current round's actual remote response. Engine calls
 * these helpers under its existing connection FIFO, never nested. */
export type AnnotationKindCapability="unknown"|"unsupported"|"supported";
export interface AnnotationKindState {
  capability:AnnotationKindCapability;hydration:"needed"|"running"|"complete";
}
const kindCapabilityKey=(destination:string,pairingId:string)=>"novel.annotationKindCapability.v1:"+JSON.stringify([destination,pairingId]);
const unknownKindState=():AnnotationKindState=>({capability:"unknown",hydration:"needed"});
async function kindStateAt(db:SQLiteDatabase,destination:string,pairingId?:string):Promise<AnnotationKindState>{
  if(!pairingId)return unknownKindState();
  const raw=await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[kindCapabilityKey(destination,pairingId)]);
  if(!raw)return unknownKindState();
  try{
    const state=JSON.parse(raw.value) as Partial<AnnotationKindState>;
    if(state.capability==="supported"&&(state.hydration==="needed"||state.hydration==="running"||state.hydration==="complete"))
      return {capability:"supported",hydration:state.hydration};
    if(state.capability==="unsupported"&&state.hydration==="needed")return {capability:"unsupported",hydration:"needed"};
  }catch{/* unreadable observation is not authority to send typed records */}
  return unknownKindState();
}
async function writeKindState(db:SQLiteDatabase,destination:string,pairingId:string,state:AnnotationKindState):Promise<boolean>{
  const before=await kindStateAt(db,destination,pairingId);
  if(before.capability===state.capability&&before.hydration===state.hydration)return false;
  const raw=JSON.stringify(state),key=kindCapabilityKey(destination,pairingId);
  const written=await db.runAsync("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[key,raw]);
  const persisted=await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[key]);
  if(written.changes!==1||persisted?.value!==raw)throw new Error("Annotation kind capability state not persisted");
  // A persisted observation alone does not invalidate an otherwise unchanged
  // Reader. Report only a genuine status transition affecting typed work.
  if(kindAvailability(before)===kindAvailability(state))return false;
  for await(const row of activeAnnotationWork(db,destination)){
    if((!row.local_deleted||row.conflict_json!==null)&&kindAffected(row))return true;
  }
  return false;
}
async function withAnnotationKindScope<T>(destination:string,pairingId:string,use:(db:SQLiteDatabase)=>Promise<T>):Promise<T>{
  const signal=connectionSignal(),connection=await loadConnection();
  if(!pairingId||connection?.pairingId!==pairingId||novelDraftDestination(connection)!==destination)
    throw new AppError("validation","批注类型能力来源已变化",undefined,"cancelled");
  return transaction(async db=>{
    const scope=await resolveNovelMirrorSourceContextInTransaction(db,signal,connection);
    if(scope?.source!=="mirror"||scope.destination!==destination||scope.pairingId!==pairingId)
      throw new AppError("validation","批注类型能力来源无法核对",undefined,"cancelled");
    return use(db);
  },signal);
}
export async function readAnnotationKindState(destination:string,pairingId?:string):Promise<AnnotationKindState>{
  if(!pairingId)return unknownKindState();
  return withAnnotationKindScope(destination,pairingId,db=>kindStateAt(db,destination,pairingId));
}
export async function beginAnnotationKindHydration(destination:string,pairingId:string):Promise<boolean>{
  return withAnnotationKindScope(destination,pairingId,async db=>{
    const prior=await kindStateAt(db,destination,pairingId);
    if(prior.capability==="supported"&&prior.hydration!=="needed")return false;
    // Re-read only the independent annotation stream. No local work, pending
    // payloads, general cursor or previous revision is deleted.
    const reset=await db.runAsync("INSERT INTO novel_annotation_cursors(destination,cursor,complete) VALUES(?,'',0) ON CONFLICT(destination) DO UPDATE SET cursor='',complete=0",[destination]);
    const checked=await db.getFirstAsync<{cursor:string;complete:number}>("SELECT cursor,complete FROM novel_annotation_cursors WHERE destination=?",[destination]);
    if(reset.changes!==1||checked?.cursor!==""||checked.complete!==0)throw new Error("Annotation kind hydration cursor not reset");
    return writeKindState(db,destination,pairingId,{capability:"supported",hydration:"running"});
  });
}
export async function recordAnnotationKindCapability(destination:string,pairingId:string,supported:boolean,completeHydration=false):Promise<boolean>{
  return withAnnotationKindScope(destination,pairingId,async db=>{
    const before=await kindStateAt(db,destination,pairingId);
    if(!supported){
      return writeKindState(db,destination,pairingId,{capability:"unsupported",hydration:"needed"});
    }
    if(completeHydration){
      const cursor=await db.getFirstAsync<{complete:number}>("SELECT complete FROM novel_annotation_cursors WHERE destination=?",[destination]);
      if(before.capability!=="supported"||before.hydration==="needed"||cursor?.complete!==1)
        throw new Error("Annotation kind hydration has no verified terminal page");
      return writeKindState(db,destination,pairingId,{capability:"supported",hydration:"complete"});
    }else return writeKindState(db,destination,pairingId,{capability:"supported",hydration:before.capability==="supported"?before.hydration:"needed"});
  });
}

/** Only called after an exact server ACK (including a durably recorded awaiting_pull).
 * A newer remote snapshot is a genuine conflict only when a separate local successor
 * exists and differs from that snapshot. Without a successor, the acknowledged
 * write is already complete and a subsequent remote edit/deletion wins normally. */
async function settleVerifiedAnnotationRemote(db:SQLiteDatabase,destination:string,row:AnnotationRow,
  pending:Op,rev:number,json:string,deleted:number,kindSupported:boolean):Promise<boolean>{
  if(rev<=pending.base_rev) throw new Error("Annotation ACK lacks a newer remote revision");
  const frozenFields=parseAnnotation(pending.patch),frozen=canonical(frozenFields),frozenDeleted=Number(!!pending.deleted);
  const remote=parse(json),local=parse(row.local_json);
  // A legacy 8-field operation never gains a ninth field or a new ID. A
  // capable server may attach its independent authoritative existing kind.
  // A typed frozen op must receive a typed authoritative result before its
  // exact ACK can be considered read back.
  if(frozenFields.kind&&remote.kind!==frozenFields.kind){
    // Missing kind is insufficient proof of typed delivery; a contradictory
    // explicit kind is visible conflict evidence, never a silent relabel.
    const conflict=remote.kind||kindSupported?JSON.stringify({kind:"after_ack_marker_kind_mismatch",server_rev:rev}):row.conflict_json;
    const changed=row.server_rev!==rev||row.server_json!==json||row.server_deleted!==deleted||!row.awaiting_pull||
      row.conflict_json!==conflict;
    if(changed)await db.runAsync("UPDATE novel_annotations SET server_rev=?,server_json=?,server_deleted=?,awaiting_pull=1,conflict_json=? WHERE destination=? AND id=?",
      [rev,json,deleted,conflict,destination,row.id]);
    return changed;
  }
  const legacyFrozen=!frozenFields.kind;
  const sameFrozen=(json===frozen||(legacyFrozen&&baseCanonical(remote)===frozen))&&deleted===frozenDeleted;
  const localUnchanged=(row.local_json===frozen||(legacyFrozen&&!!remote.kind&&local.kind===remote.kind&&baseCanonical(local)===frozen))&&
    row.local_deleted===frozenDeleted;
  const localMatchesRemote=row.local_json===json && row.local_deleted===deleted;
  if(sameFrozen && !localUnchanged){
    // The acknowledged payload arrived; retain the later local edit and rebase it.
    await db.runAsync("UPDATE novel_annotations SET server_rev=?,server_json=?,server_deleted=?,pending_json=NULL,awaiting_pull=0,dirty=1,conflict_json=NULL WHERE destination=? AND id=?",
      [rev,json,deleted,destination,row.id]);
    return true;
  }
  if(localUnchanged || localMatchesRemote){
    // Includes a later remote tombstone. Never resurrect the acknowledged UUID.
    // If a legacy server later omits a previously explicit type, preserve
    // that type locally rather than claiming that an untyped response changed
    // the user's chosen category. A typed successor waits for capability.
    const retainedKind=!kindSupported&&local.kind&&!remote.kind?local.kind:undefined;
    const nextJson=retainedKind?canonical({...remote,kind:retainedKind}):json;
    await db.runAsync("UPDATE novel_annotations SET server_rev=?,server_json=?,server_deleted=?,local_json=?,local_deleted=?,paragraph_index=?,pending_json=NULL,awaiting_pull=0,dirty=?,conflict_json=NULL WHERE destination=? AND id=?",
      [rev,json,deleted,nextJson,deleted,remote.paragraphIndex,retainedKind?1:0,destination,row.id]);
    return true;
  }
  // Exact ACK is retained, but a differing successor and remote snapshot need a choice.
  const conflict=JSON.stringify({kind:"after_ack_remote_change",server_rev:rev});
  const changed=row.server_rev!==rev || row.server_json!==json || row.server_deleted!==deleted ||
    row.conflict_json!==conflict || !row.awaiting_pull;
  await db.runAsync("UPDATE novel_annotations SET server_rev=?,server_json=?,server_deleted=?,awaiting_pull=1,conflict_json=? WHERE destination=? AND id=?",
    [rev,json,deleted,conflict,destination,row.id]);
  return changed;
}
export interface AnnotationKindPullOptions {kindSupported:boolean;hydrate?:boolean}
/** Apply snapshot + cursor atomically. Never overwrite unpublished local work.
 * Kind-capable pages must come from the actual authenticated current pairing
 * and hydration never rewrites any old frozen operation. */
export async function applyAnnotationPage(destination: string, changes: Change[], cursor: string, complete: boolean,
  options:AnnotationKindPullOptions={kindSupported:false}): Promise<number> {
  const signal=connectionSignal(),connection=options.kindSupported?await loadConnection():null;
  return transaction(async db => {
    let hydration=false;
    if(options.kindSupported){
      const scope=await resolveNovelMirrorSourceContextInTransaction(db,signal,connection);
      if(scope?.source!=="mirror"||scope.destination!==destination||!scope.pairingId)
        throw new AppError("validation","批注类型能力来源无法核对",undefined,"cancelled");
      const state=await kindStateAt(db,destination,scope.pairingId);
      if(state.capability!=="supported")throw new Error("Annotation kind capability not observed");
      hydration=!!options.hydrate&&state.hydration==="running";
      if(options.hydrate&&!hydration)throw new Error("Annotation kind hydration not prepared");
    }
    let applied=0;
    for (const change of changes) {
      if (change.entity !== ANNOTATION_ENTITY) continue;
      if (!UUID.test(change.id) || !Number.isSafeInteger(change.rev) || change.rev <= 0) throw new Error("Invalid annotation revision");
      const fields=parseAnnotation(change.fields), json=canonical(fields), deleted=Number(change.deleted);
      if(fields.kind&&!options.kindSupported)throw new Error("Typed annotation without negotiated capability");
      const row=await get(db,destination,change.id);
      if (row && row.server_rev > change.rev) continue;
      if(row){
        const localRead=parseReadable(row.local_json);
        if(localRead.fields.projectId!==fields.projectId||localRead.fields.chapterId!==fields.chapterId)throw new Error("Annotation identity changed");
        const serverRead=row.server_json===null?null:parseReadable(row.server_json);
        const pendingRead=row.pending_json===null?null:readableFields(JSON.parse(row.pending_json).patch);
        // An existing explicitly unknown type is preserved as private
        // read-only evidence; don't let it erase the rest of the pull stream.
        if(localRead.kindUnverified||serverRead?.kindUnverified||pendingRead?.kindUnverified)continue;
        if(row.server_rev===change.rev&&(row.server_json!==json||row.server_deleted!==deleted)){
          const priorServer=serverRead?.fields;
          // A previous old client discarded only the optional type while
          // advancing its cursor. One authenticated baseline may enrich the
          // SAME revision iff all eight previous fields and tombstone agree.
          if(hydration&&priorServer&&!priorServer.kind&&fields.kind&&row.server_deleted===deleted&&
            baseCanonical(priorServer)===baseCanonical(fields)){
            const local=localRead.fields,pending=row.pending_json?JSON.parse(row.pending_json) as Op:null;
            // A retained exact ACK can authorize real typed readback here.
            // Metadata repair on its own never guesses that an old operation
            // succeeded, nor upgrades a frozen eight-field request.
            if(row.awaiting_pull===1&&pending&&change.rev>pending.base_rev&&
              pendingRead&&pendingRead.fields.kind===fields.kind&&canonical(pendingRead.fields)===json&&Number(!!pending.deleted)===deleted){
              if(await settleVerifiedAnnotationRemote(db,destination,row,pending,change.rev,json,deleted,true))applied++;
              continue;
            }
            // A typed ACK with incomplete/differing hydration evidence
            // cannot be settled by an identical re-read of this revision.
            // Preserve both snapshots and frozen delivery for explicit review.
            if(row.awaiting_pull===1&&pending&&pendingRead?.fields.kind&&change.rev>pending.base_rev){
              await db.runAsync("UPDATE novel_annotations SET server_json=?,conflict_json=? WHERE destination=? AND id=?",
                [json,JSON.stringify({kind:"hydrated_marker_readback_requires_review",server_rev:change.rev}),destination,row.id]);
              applied++;continue;
            }
            const clean=row.dirty===0&&!pending&&!row.awaiting_pull&&!row.conflict_json&&
              row.local_json===row.server_json&&row.local_deleted===row.server_deleted;
            // Only a clean old projection of this very revision can gain
            // known type automatically. A private dirty legacy note hasn't
            // acquired the author's choice just because its base has one.
            const nextLocal=clean?json:row.local_json;
            const conflict=!clean&&!pending&&row.dirty===1&&local.kind!==fields.kind
              ?row.conflict_json??JSON.stringify({kind:"hydrated_marker_kind_requires_review",server_rev:change.rev}):row.conflict_json;
            await db.runAsync("UPDATE novel_annotations SET server_json=?,local_json=?,conflict_json=? WHERE destination=? AND id=?",
              [json,nextLocal,conflict,destination,row.id]);
            applied++;continue;
          }
          // A legacy projection after a capable device downgrade is not
          // authority to discard an already known explicit kind at the same
          // revision. Any other same-revision mismatch is still a violation.
          if(!options.kindSupported&&priorServer?.kind&&!fields.kind&&row.server_deleted===deleted&&
            baseCanonical(priorServer)===baseCanonical(fields))continue;
          throw new Error("Annotation revision changed without increment");
        }
      }
      if (!row) {
        await db.runAsync("INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json,local_deleted,server_rev,server_json,server_deleted,dirty) VALUES(?,?,?,?,?,?,?,?,?,?,0)",
          [destination,change.id,fields.projectId,fields.chapterId,fields.paragraphIndex,json,deleted,change.rev,json,deleted]);
        applied++; continue;
      }
      const prior=parse(row.local_json);
      if (prior.projectId !== fields.projectId || prior.chapterId !== fields.chapterId) throw new Error("Annotation identity changed");
      const pending=row.pending_json ? JSON.parse(row.pending_json) as Op : null;
      if (row.awaiting_pull && pending && change.rev > pending.base_rev) {
        if(row.conflict_json&&row.server_rev===change.rev&&row.server_json===json&&row.server_deleted===deleted&&
          JSON.parse(row.conflict_json).kind==="hydrated_marker_readback_requires_review")continue;
        if(await settleVerifiedAnnotationRemote(db,destination,row,pending,change.rev,json,deleted,options.kindSupported)) applied++;
      } else if (row.dirty || pending) {
        // A rollback can re-emit the exact existing server snapshot at a newer revision.
        // Rebase only proven unchanged, unsent edits; keep existing conflicts and frozen operations.
        const unchangedKnownServer=row.server_rev>0 && row.server_json!==null && row.server_json===json && row.server_deleted===deleted;
        const conflict=(!pending && change.rev>row.server_rev && !unchangedKnownServer) ? JSON.stringify(change) : row.conflict_json;
        // Freeze pending base until exact ACK. Before ACK a changed remote is not proof of rejection.
        // Reader edit tokens also include the verified server snapshot. Even
        // a revision-only advance must invalidate stale open-panel CAS state,
        // without claiming that the frozen write was delivered or resending it.
        const readerChanged=row.server_rev!==change.rev || row.server_json!==json ||
          row.server_deleted!==deleted || row.conflict_json!==conflict;
        if(readerChanged){
          await db.runAsync("UPDATE novel_annotations SET server_rev=?,server_json=?,server_deleted=?,conflict_json=? WHERE destination=? AND id=?",
            [change.rev,json,deleted,conflict,destination,change.id]);
          applied++;
        }
      } else if (change.rev > row.server_rev) {
        // A cap2 server's higher authoritative revision may genuinely
        // restore an earlier legacy snapshot. Only unnegotiated old-peer
        // projections are insufficient evidence to erase a known local kind.
        const keepKind=!options.kindSupported&&prior.kind&&!fields.kind?prior.kind:undefined;
        const nextLocal=keepKind?canonical({...fields,kind:keepKind}):json;
        await db.runAsync("UPDATE novel_annotations SET server_rev=?,server_json=?,server_deleted=?,local_json=?,local_deleted=?,paragraph_index=?,dirty=? WHERE destination=? AND id=?",
          [change.rev,json,deleted,nextLocal,deleted,fields.paragraphIndex,keepKind?1:0,destination,change.id]); applied++;
      }
    }
    await db.runAsync("INSERT INTO novel_annotation_cursors(destination,cursor,complete) VALUES(?,?,?) ON CONFLICT(destination) DO UPDATE SET cursor=excluded.cursor,complete=excluded.complete",
      [destination,cursor,Number(complete)]);
    return applied;
  },options.kindSupported?signal:undefined);
}
/** Frozen operation stored before network. Lost response retries the exact original payload. */
const activeChapterSql = `EXISTS (SELECT 1 FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
  WHERE p.id=a.project_id AND c.id=a.chapter_id AND p.status='active' AND p.deleted_at IS NULL AND c.deleted_at IS NULL
    AND (c.volume_id IS NULL OR EXISTS (SELECT 1 FROM novel_volumes v WHERE v.id=c.volume_id AND v.project_id=p.id AND v.deleted_at IS NULL)))`;
async function currentMirror(db:SQLiteDatabase,destination:string):Promise<boolean>{
  return (await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[NOVEL_MIRROR_DESTINATION_KEY]))?.value===destination;
}
// The scheduler and builder share the same identity, frozen patch and
// capability qualification. Walk bounded keyset pages so blocked typed rows
// cannot consume the 50 actual wire slots ahead of an eligible legacy row.
const kindAvailability=(state:AnnotationKindState):"waiting"|"unsupported"|"ready"=>
  state.capability==="unsupported"?"unsupported":state.capability==="supported"&&state.hydration==="complete"?"ready":"waiting";
async function* activeAnnotationWork(db:SQLiteDatabase,destination:string):AsyncGenerator<ReaderAnnotationRow> {
  let last:string|null=null;
  while(true){
    const rows:ReaderAnnotationRow[]=await db.getAllAsync<ReaderAnnotationRow>(
      `SELECT a.* FROM novel_annotations a WHERE a.destination=? AND a.conflict_json IS NULL
         AND (a.dirty=1 OR a.awaiting_pull=1 OR a.pending_json IS NOT NULL) AND ${activeChapterSql}${last===null?"":" AND a.id>?"}
         ORDER BY a.id LIMIT 64`,last===null?[destination]:[destination,last]);
    if(!rows.length)return;
    for(const row of rows)yield row;
    if(rows.length<64)return;
    last=rows[rows.length-1].id;
  }
}
function deliveryCandidate(row:ReaderAnnotationRow):{fields:AnnotationFields;pending:Op|null}|null{
  if(annotationReadState(row)!=="pending")return null;
  try{
    const local=readerAnnotationFields(row);
    if(local.kindUnverified)return null;
    if(row.pending_json===null)return {fields:local.fields,pending:null};
    const pending=JSON.parse(row.pending_json) as Op;
    if(!UUID.test(pending.op_id)||!Number.isSafeInteger(pending.base_rev)||pending.base_rev<0||
      pending.base_rev>row.server_rev||(pending.deleted!==undefined&&typeof pending.deleted!=="boolean")||
      JSON.stringify(pending)!==row.pending_json)return null;
    return {fields:parseAnnotation(pending.patch),pending};
  }catch{return null;}
}
function kindAffected(row:ReaderAnnotationRow):boolean{
  const candidate=deliveryCandidate(row);
  return !!candidate&&(!!candidate.fields.kind||!!parse(row.local_json).kind);
}
export interface AnnotationSyncWork {
  verified: boolean;
  sendable: number;
  awaitingReadback: number;
  /** Active conflicts require a user decision, not another automatic send/pull. */
  conflicts: number;
  /** Explicit typed operations remain durable but ineligible until this exact
   * pairing positively advertises and hydrates annotation kind v2. */
  blockedKind:number;
  kindCapability:AnnotationKindCapability;
}

export async function countCurrentAnnotationSyncWork(signal = connectionSignal()): Promise<AnnotationSyncWork> {
  const current = () => !signal.aborted && signal === connectionSignal();
  const assertCurrent = () => {
    if (!current()) throw new AppError("validation", "批注同步来源已变化", undefined, "cancelled");
  };
  assertCurrent();
  const result = await withLocalConnectionQueue(() => withLocalNovelConnection(async db => {
    assertCurrent();
    const connection = await loadConnection();
    assertCurrent();
    await db.execAsync("BEGIN");
    try {
      const scope = await resolveNovelMirrorSourceContextInTransaction(db, signal, connection);
      const work:AnnotationSyncWork={verified:false,sendable:0,awaitingReadback:0,conflicts:0,blockedKind:0,kindCapability:"unknown"};
      if(scope?.source==="mirror"&&scope.destination){
        work.verified=true;
        const state=await kindStateAt(db,scope.destination,scope.pairingId);
        work.kindCapability=state.capability;
        for await(const row of activeAnnotationWork(db,scope.destination)){
          const candidate=deliveryCandidate(row);
          if(!candidate){work.verified=false;continue;}
          if(row.awaiting_pull===1){work.awaitingReadback++;continue;}
          if(candidate.fields.kind&&kindAvailability(state)!=="ready"){work.blockedKind++;continue;}
          work.sendable++;
        }
        work.conflicts=(await db.getFirstAsync<{count:number}>(
          `SELECT COUNT(*) count FROM novel_annotations a WHERE a.destination=? AND a.conflict_json IS NOT NULL AND ${activeChapterSql}`,[scope.destination]))?.count??0;
      }
      assertCurrent();
      await db.execAsync("COMMIT");
      return work;
    } catch (error) {
      try { await db.execAsync("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    }
  }, "查看状态"));
  assertCurrent();
  return result;
}

export async function buildAnnotationOps(destination:string,kindSupported=false):Promise<Op[]> {
  const signal=connectionSignal(),connection=kindSupported?await loadConnection():null;
  return transaction(async db => {
    if(!await currentMirror(db,destination)) return [];
    let allowTyped=false;
    if(kindSupported){
      const scope=await resolveNovelMirrorSourceContextInTransaction(db,signal,connection);
      if(scope?.source!=="mirror"||scope.destination!==destination||!scope.pairingId)
        throw new AppError("validation","批注类型能力来源无法核对",undefined,"cancelled");
      allowTyped=kindAvailability(await kindStateAt(db,destination,scope.pairingId))==="ready";
    }
    const ops:Op[]=[];
    for await(const row of activeAnnotationWork(db,destination)){
      if(row.awaiting_pull===1)continue;
      const candidate=deliveryCandidate(row);
      if(!candidate||(candidate.fields.kind&&!allowTyped))continue;
      if(candidate.pending){ops.push(candidate.pending);}
      else{
        const op:Op={op_id:Crypto.randomUUID(),entity:ANNOTATION_ENTITY,id:row.id,base_rev:row.server_rev,
          patch:{...candidate.fields} as SyncPatch,deleted:!!row.local_deleted};
        await db.runAsync("UPDATE novel_annotations SET pending_json=? WHERE destination=? AND id=?",[JSON.stringify(op),destination,row.id]);
        ops.push(op);
      }
      if(ops.length===50)break;
    }
    return ops;
  },kindSupported?signal:undefined);
}
export async function settleAnnotationOps(destination:string, result:PushResult, sent:Op[],kindSupported=false):Promise<number>{
  return transaction(async db=>{
    let visible=0;
    for (const op of sent) {
      const row=await get(db,destination,op.id);
      if (!row || row.pending_json!==JSON.stringify(op)) throw new Error("Annotation delivery identity changed");
      if (result.ack.includes(op.op_id)) {
        if(row.server_json!==null && row.server_rev>op.base_rev){
          if(await settleVerifiedAnnotationRemote(db,destination,row,op,row.server_rev,row.server_json,row.server_deleted,kindSupported)) visible++;
        } else await db.runAsync("UPDATE novel_annotations SET awaiting_pull=1 WHERE destination=? AND id=?",[destination,op.id]);
      } else {
        const conflict=result.conflicts.find(c=>c.op_id===op.op_id);
        if (conflict) {
          const remote=conflict.server_record;
          if (remote) {
            const f=parseAnnotation(remote.fields), local=parse(row.local_json);
            if (remote.entity!==ANNOTATION_ENTITY || remote.id!==row.id ||
                f.projectId!==local.projectId || f.chapterId!==local.chapterId ||
                !Number.isSafeInteger(remote.rev) || remote.rev<=0 ||
                (remote.rev===row.server_rev && (canonical(f)!==row.server_json || Number(remote.deleted)!==row.server_deleted)))
              throw new Error("Conflicting annotation source mismatch");
            if (remote.rev>=row.server_rev)
              await db.runAsync("UPDATE novel_annotations SET server_rev=?,server_json=?,server_deleted=? WHERE destination=? AND id=?",
                [remote.rev,canonical(f),Number(remote.deleted),destination,op.id]);
          }
          await db.runAsync("UPDATE novel_annotations SET conflict_json=? WHERE destination=? AND id=?",[JSON.stringify(conflict),destination,op.id]);
        }
      }
    }
    return visible;
  });
}

/** Legacy unscoped entries are retained locally, never inferred to belong to a paired source. */
export function annotationPermitBinding(permit: NovelProgressPermit | null): string | null {
  const destination=novelDraftDestination(permit?.connection);
  return permit && destination && !permit.signal.aborted ? JSON.stringify([destination,permit.connection.pairingId ?? "",permit.connection.pairedAt]) : null;
}
interface ReaderAnnotationRow extends AnnotationRow {project_id:string;chapter_id:string;paragraph_index:number}
function readerAnnotationFields(row:ReaderAnnotationRow):{fields:AnnotationFields;kindUnverified:boolean} {
  const local=parseReadable(row.local_json),fields=local.fields;
  let kindUnverified=local.kindUnverified;
  const sameIdentity=(value:AnnotationFields)=>value.projectId===row.project_id && value.chapterId===row.chapter_id;
  if(!UUID.test(row.id)||!sameIdentity(fields)||fields.paragraphIndex!==row.paragraph_index)
    throw new Error("Invalid stored annotation identity");
  // Relational identity is the authority for scope, not a project's id guessed
  // from a JSON payload. Inconsistent local/remote/frozen snapshots cannot be
  // passed off as a readable or resolved annotation.
  if(row.server_json!==null){
    const server=parseReadable(row.server_json);
    if(!sameIdentity(server.fields))throw new Error("Invalid stored annotation server identity");
    kindUnverified ||=server.kindUnverified;
  }
  if(row.pending_json!==null){
    const op=JSON.parse(row.pending_json) as Op|null;
    if(!op || op.entity!==ANNOTATION_ENTITY || op.id!==row.id)throw new Error("Invalid stored annotation delivery identity");
    const frozen=readableFields(op.patch);
    if(!sameIdentity(frozen.fields))throw new Error("Invalid stored annotation delivery identity");
    kindUnverified ||=frozen.kindUnverified;
  }
  if(row.conflict_json!==null){
    const conflict:unknown=JSON.parse(row.conflict_json);
    if(!conflict || typeof conflict!=="object" || Array.isArray(conflict)) throw new Error("Invalid stored annotation conflict");
  }
  return {fields,kindUnverified};
}
/** Optional explicit project for the production Reader: a damaged record in a
 * different book must not make the current book seem empty/unreadable. The
 * legacy all-source read remains available for old callers and fixtures. */
export async function readReaderAnnotations(legacy: NovelAnnotationMap, permit: NovelProgressPermit | null, projectId?:string): Promise<NovelAnnotationMap> {
  if(projectId!==undefined && (typeof projectId!=="string" || !projectId)) throw new Error("Invalid annotation project");
  // Copy only the requested original local book, retaining its unknown-local
  // provenance. Even opaque ids are own map keys, not inherited properties.
  const selected:NovelAnnotationMap=Object.create(null);
  for(const [id,chapters] of Object.entries(legacy)){
    if(projectId!==undefined && id!==projectId) continue;
    const book=selected[id]=Object.create(null);
    for(const [chapterId,records] of Object.entries(chapters)){
      book[chapterId]=Object.assign(Object.create(null),JSON.parse(JSON.stringify(records)));
    }
  }
  if (!permit) return projectId===undefined?legacy:selected;
  return withSyncConnection(permit.signal,permit.connection,async connection => {
    const destination=novelDraftDestination(connection);
    if (!destination) throw new Error("Invalid annotation source");
    return transaction(async db=>{
      if(!await currentMirror(db,destination)) throw new Error("Annotation source changed");
      if(projectId!==undefined && !await db.getFirstAsync<{id:string}>("SELECT id FROM novel_projects WHERE id=? AND status='active' AND deleted_at IS NULL",[projectId]))
        throw new Error("Annotation project unavailable");
      const rows=await db.getAllAsync<ReaderAnnotationRow>(`SELECT a.* FROM novel_annotations a WHERE a.destination=?${projectId===undefined?"":" AND a.project_id=?"} AND (a.local_deleted=0 OR a.conflict_json IS NOT NULL) AND ${activeChapterSql} ORDER BY a.id`,projectId===undefined?[destination]:[destination,projectId]);
      const binding=annotationPermitBinding(permit);
      if(!binding) throw new Error("Annotation source changed");
      const kindState=await kindStateAt(db,destination,connection.pairingId);
      for (const row of rows) {
        const {fields:f,kindUnverified}=readerAnnotationFields(row);
        const book=selected[row.project_id]??=(Object.create(null));
        const chapter=book[row.chapter_id]??=(Object.create(null));
        const syncState=annotationReadState(row);
        chapter[row.paragraph_index+"|"+row.id]={id:row.id,sourceBinding:binding,
          ...(syncState==="unverified"?{}:{scopedRecordVersion:annotationEditVersion(destination,row)}),
          excerpt:f.excerpt,note:f.note,savedAt:f.timestamp,syncState,
          ...(f.kind?{kind:f.kind}:{}),
          ...(kindUnverified?{kindUnverified:true as const}:{}),
          ...(syncState==="pending"&&kindState.capability==="unsupported"&&kindAffected(row)
            ?{kindDelivery:"waiting-capability" as const}:{}),
          ...(syncState==="conflict"?{conflict:annotationConflictView(row)}:{})};
      }
      return selected;
    },permit.signal);
  });
}
function conflictToken(row:AnnotationRow):string {
  return sha256Hex(decodeUTF8(JSON.stringify([row.id,row.local_json,row.local_deleted,row.server_rev,
    row.server_json,row.server_deleted,row.pending_json,row.awaiting_pull,row.conflict_json])));
}
function annotationConflictView(row:AnnotationRow):AnnotationConflictView {
  const pending=row.pending_json ? JSON.parse(row.pending_json) as Op : null;
  const verified=Boolean(row.server_json && row.server_rev>0 && (!pending || row.server_rev>pending.base_rev));
  const remote=verified ? parse(row.server_json!) : null;
  return {token:conflictToken(row),localDeleted:!!row.local_deleted,
    remote:remote ? {excerpt:remote.excerpt,note:remote.note,deleted:!!row.server_deleted,revision:row.server_rev,
      ...(remote.kind?{kind:remote.kind}:{})}:null};
}
export async function updateScopedAnnotationNote(permit:NovelProgressPermit, projectId:string, id:string, timestamp:number, noteInput:string, versionToken:string,kind?:NovelAnnotationKind):Promise<void> {
  if(kind!==undefined&&!isNovelAnnotationKind(kind))throw new Error("Invalid annotation kind");
  const note=normalizeAnnotationNote(noteInput);
  if(note.length>500) throw new Error("想法最多 500 字");
  await withSyncConnection(permit.signal,permit.connection,async connection=>{
    const destination=novelDraftDestination(connection);
    if(!destination) throw new Error("Missing annotation source");
    await transaction(async db=>{
      const row=await get(db,destination,id), fields=row && parse(row.local_json);
      if(!row || !fields || fields.projectId!==projectId || fields.timestamp!==timestamp || row.local_deleted || row.conflict_json || !matchesAnnotationVersion(destination,row,versionToken) ||
        !await getNovelProgressScopeChapter(db,destination,fields.projectId,fields.chapterId) || permit.signal.aborted) throw new Error("Annotation changed");
      if(fields.kind&&kind&&fields.kind!==kind)throw new Error("Annotation kind changed");
      if((fields.kind??kind)==="annotation"&&!note)throw new Error("批注内容不能为空");
      if(fields.note===note&&(!kind||fields.kind===kind))return;
      await db.runAsync("UPDATE novel_annotations SET local_json=?,dirty=1 WHERE destination=? AND id=?",
        [canonical({...fields,note,timestamp:Math.max(Date.now(),timestamp+1),...(kind?{kind}:{})}),destination,id]);
    },permit.signal);
  });
  if(currentAnnotationLease(permit.signal)) notifyLocalChange();
}
/** Explicit conflict choice only, guarded by exact frozen local+remote+receipt token. */
export async function resolveScopedAnnotation(permit:NovelProgressPermit,projectId:string,id:string,token:string,choice:"local"|"remote"):Promise<void>{
  await withSyncConnection(permit.signal,permit.connection,async connection=>{
    const destination=novelDraftDestination(connection);
    if(!destination) throw new Error("Missing annotation source");
    await transaction(async db=>{
      const row=await get(db,destination,id), local=row && parse(row.local_json);
      if(!row || !local || local.projectId!==projectId || annotationReadState(row)!=="conflict" || !row.conflict_json ||
        conflictToken(row)!==token || !annotationConflictView(row).remote || !row.server_json ||
        !await getNovelProgressScopeChapter(db,destination,local.projectId,local.chapterId) || permit.signal.aborted)
        throw new Error("冲突版本已经变化，请重新核对");
      const remote=parse(row.server_json);
      if(remote.projectId!==local.projectId || remote.chapterId!==local.chapterId) throw new Error("Invalid conflict source");
      await db.runAsync("INSERT INTO novel_annotation_resolutions(resolution_id,destination,annotation_id,local_json,local_deleted,server_rev,server_json,server_deleted,pending_json,conflict_json,choice,resolved_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        [Crypto.randomUUID(),destination,id,row.local_json,row.local_deleted,row.server_rev,row.server_json,row.server_deleted,row.pending_json,row.conflict_json,choice,Date.now()]);
      // A remote tombstone can never be revived at its original UUID.
      if(choice==="local" && row.server_deleted && !row.local_deleted) {
        await db.runAsync("INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json) VALUES(?,?,?,?,?,?)",
          [destination,Crypto.randomUUID(),local.projectId,local.chapterId,local.paragraphIndex,canonical({...local,timestamp:Math.max(Date.now(),local.timestamp+1)})]);
      }
      if(choice==="remote" || row.server_deleted) {
        // Adopting the remote content from an old peer that has no kind field
        // is not an instruction to erase the already confirmed marker kind.
        // A real tombstone stays retired; no automatic resurrection/delivery.
        const keepKind=!row.server_deleted&&local.kind&&!remote.kind?local.kind:undefined;
        const nextLocal=keepKind?canonical({...remote,kind:keepKind}):row.server_json;
        await db.runAsync("UPDATE novel_annotations SET local_json=?,local_deleted=server_deleted,paragraph_index=?,dirty=?,pending_json=NULL,awaiting_pull=0,conflict_json=NULL WHERE destination=? AND id=?",
          [nextLocal,remote.paragraphIndex,keepKind?1:0,destination,id]);
      } else {
        await db.runAsync("UPDATE novel_annotations SET dirty=?,pending_json=NULL,awaiting_pull=0,conflict_json=NULL WHERE destination=? AND id=?",
          [Number(row.local_json!==row.server_json || row.local_deleted!==row.server_deleted),destination,id]);
      }
      if(permit.signal.aborted) throw new Error("Annotation source changed");
    },permit.signal);
  });
  if(currentAnnotationLease(permit.signal)) notifyLocalChange();
}
export interface AnnotationRecoveryEntry {
  key:string; kind:"retired"|"resolution"; annotationId:string;
  local:AnnotationFields; localDeleted:boolean; server:AnnotationFields|null;
  serverDeleted:boolean; serverRev:number; pending:{opId:string;baseRev:number;fields:AnnotationFields;deleted:boolean}|null;
  resolution:"local"|"remote"|null; eventAt:number; state:"pending"|"conflict"|"synced";
}
export interface AnnotationRecoveryPage {
  sourceBinding:string; sourceName:string; projectId:string;
  entries:AnnotationRecoveryEntry[]; hasMore:boolean;
  /** Malformed entries in the loaded page with known project ownership. */
  unreadableCount:number;
  /** All history in this original source whose project cannot be identified.
   * This is NOT a count attributed to the currently selected project. */
  unknownProjectCount:number;
}
interface RecoveryRow {
  recovery_key:string; kind:"retired"|"resolution"; annotation_id:string;
  local_json:string; local_deleted:number; server_json:string|null; server_deleted:number; server_rev:number;
  pending_json:string|null; conflict_json:string|null; choice:"local"|"remote"|null;
  dirty:number; event_at:number;
}
/** Read-only, exact currently authorized mirror. No chapter reconstruction or reattachment. */
export async function readAnnotationRecovery(permit:NovelProgressPermit,projectId:string,limit=20):Promise<AnnotationRecoveryPage>{
  return withSyncConnection(permit.signal,permit.connection,async connection=>{
    const destination=novelDraftDestination(connection), sourceBinding=annotationPermitBinding(permit);
    if(!destination || !sourceBinding || !projectId || !Number.isSafeInteger(limit) || limit<1 || limit>500) throw new Error("Invalid recovery scope");
    return transaction(async db=>{
      if(!await currentMirror(db,destination) || permit.signal.aborted) throw new Error("Annotation source changed");
      // Reuse the same JSON-safe recovery query and strict snapshot validation
      // as the global local archive. Invalid preserved rows must not hide the
      // other readable entries; unknown project identity is never guessed.
      const scope={destination,projectId,sourceSignal:permit.signal};
      const rows=await db.getAllAsync<LocalArchiveRow>(localArchiveSql+`
        SELECT * FROM recovery WHERE destination=? AND project_id=?
        ORDER BY event_at DESC,recovery_key ASC LIMIT ?`,[destination,destination,destination,projectId,limit+1]);
      const unknown=await db.getFirstAsync<{count:number}>(localArchiveSql+`
        SELECT COUNT(*) count FROM recovery WHERE destination=? AND
          (project_id IS NULL OR typeof(project_id)<>'text' OR project_id='')`,[destination,destination,destination]);
      const entries:AnnotationRecoveryEntry[]=[];
      let unreadableCount=0;
      for(const row of rows.slice(0,limit)){
        try{entries.push(localArchiveEntry(row,scope));}
        catch{unreadableCount++;}
      }
      return {sourceBinding,sourceName:connection.serverName,projectId,entries,hasMore:rows.length>limit,
        unreadableCount,unknownProjectCount:unknown?.count??0};
    },permit.signal);
  });
}
/** Explicit copy/export only, exact historical identity and full snapshots. No write or sync side effect. */
export function formatAnnotationRecoveryText(entry:AnnotationRecoveryEntry,sourceName:string,origin:"current"|"historical"="current"):string{
  const snapshot=(label:string,f:AnnotationFields,deleted:boolean)=>[
    label+(deleted?"（删除状态）":""),"段落序号（从 1 开始）："+(f.paragraphIndex+1),
    "标记类型："+(f.kind==="excerpt"?"摘录（已确认）":f.kind==="annotation"?"批注（已确认）":"历史未标记类型"),
    "保存时间戳："+f.timestamp,"原文："+f.excerpt,"想法："+f.note,
    "摘录 SHA-256："+(f.anchorHash??"未核实"),"原稿 SHA-256："+(f.chapterHash??"未核实")
  ];
  return [
    "批注历史备份（只读，不会恢复到正文）",(origin==="current"?"当前配对来源：":"原始本机来源：")+sourceName,
    "作品 ID："+entry.local.projectId,"原章节 ID："+entry.local.chapterId,"批注 ID："+entry.annotationId,
    "记录类型："+(entry.kind==="retired"?(origin==="historical"?"原始来源历史记录，未重新关联当前目录":"原章节不在活动目录"):"冲突处理记录"),
    ...(entry.resolution ? ["处理选择："+(entry.resolution==="local"?"保留本机":"采用电脑")] : []),
    "记录时间戳："+entry.eventAt,
    ...snapshot("原本机版本",entry.local,entry.localDeleted),
    ...(entry.server?snapshot("最后已核实电脑版本（rev "+entry.serverRev+"）",entry.server,entry.serverDeleted):["电脑版本未核实"]),
    ...(entry.pending?snapshot("冻结操作 "+entry.pending.opId+"（base_rev "+entry.pending.baseRev+"）",entry.pending.fields,entry.pending.deleted):[]),
  ].join("\n");
}

/** The global local recovery surface is intentionally separate from the paired
 * Reader: it can enumerate retained history after a whole project or connection
 * disappears, without pretending the old source is today's active mirror. */
export interface LocalAnnotationArchiveSource {
  destination:string; projectId:string; sourceKind:"current-mirror"|"historical-source";
  count:number; latestAt:number|null;
}
export interface LocalAnnotationArchiveCatalog {
  groups:LocalAnnotationArchiveSource[]; sourceSignal:AbortSignal; hasMore:boolean; nextOffset:number|null; unreadableGroups:number;
}
export interface LocalAnnotationArchiveScope {
  destination:string; projectId:string; sourceSignal:AbortSignal;
}
export interface LocalAnnotationArchiveEntry {
  key:string; annotationId:string; chapterId:string; kind:AnnotationRecoveryEntry["kind"];
  eventAt:number; state:AnnotationRecoveryEntry["state"]; versionToken:string;
}
export interface LocalAnnotationArchivePage {
  source:LocalAnnotationArchiveSource; entries:LocalAnnotationArchiveEntry[];
  hasMore:boolean; nextOffset:number|null; unreadableCount:number;
}
export interface LocalAnnotationArchiveSelection extends LocalAnnotationArchiveScope {
  key:string; versionToken:string;
}
interface LocalArchiveRow extends RecoveryRow { destination:string;project_id:string;chapter_id:string; }
interface LocalArchiveGroup {destination:string;project_id:string|null;count:number;latest_at:number|null}

function assertLocalArchiveLease(signal:AbortSignal):void {
  if(signal.aborted || signal!==connectionSignal()) throw new Error("本机批注历史来源已变化，请重新选择");
}
function assertLocalArchiveLimit(limit:number,offset:number):void {
  if(!Number.isSafeInteger(limit) || limit<1 || limit>500 || !Number.isSafeInteger(offset) || offset<0 || offset>Number.MAX_SAFE_INTEGER-limit) throw new Error("Invalid annotation history page limit");
}
function assertLocalArchiveScope(scope:LocalAnnotationArchiveScope):void {
  assertLocalArchiveLease(scope.sourceSignal);
  if(!validNovelDraftDestination(scope.destination) || typeof scope.projectId!=="string" || !scope.projectId)
    throw new Error("Invalid annotation archive scope");
}
/** No network or current authorization is required to read private local recovery.
 * Use the existing connection FIFO to fence generation changes; do not reattach
 * records or infer identity from a replacement mirror. */
async function withLocalAnnotationArchive<T>(signal:AbortSignal,read:(db:SQLiteDatabase,mirror:string|null)=>Promise<T>):Promise<T>{
  assertLocalArchiveLease(signal);
  const result=await withLocalConnectionQueue(async()=>{
    assertLocalArchiveLease(signal);
    const currentDestination=novelDraftDestination(await loadConnection());
    return transaction(async db=>{
      const mirror=(await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[NOVEL_MIRROR_DESTINATION_KEY]))?.value;
      const verifiedMirror=currentDestination && currentDestination===mirror ? currentDestination : null;
      const value=await read(db,verifiedMirror);
      assertLocalArchiveLease(signal);
      return value;
    });
  });
  assertLocalArchiveLease(signal);
  return result;
}
/** Missing and malformed JSON stays explicit, never silently replaced by a guessed source. */
const localArchiveSql=`WITH recovery AS (
  SELECT a.destination,a.project_id,a.chapter_id,'retired:'||a.id recovery_key,'retired' kind,a.id annotation_id,
    a.local_json,a.local_deleted,a.server_json,a.server_deleted,a.server_rev,a.pending_json,a.conflict_json,NULL choice,a.dirty,
    CASE WHEN json_valid(a.local_json) THEN json_extract(a.local_json,'$.timestamp') END event_at
  FROM novel_annotations a WHERE (? IS NULL OR a.destination<>? OR NOT ${activeChapterSql})
  UNION ALL
  SELECT r.destination,
    CASE WHEN json_valid(r.local_json) THEN CASE WHEN json_type(r.local_json,'$.projectId')='text' THEN json_extract(r.local_json,'$.projectId') END END project_id,
    CASE WHEN json_valid(r.local_json) THEN CASE WHEN json_type(r.local_json,'$.chapterId')='text' THEN json_extract(r.local_json,'$.chapterId') END END chapter_id,
    'resolution:'||r.resolution_id recovery_key,'resolution' kind,r.annotation_id,
    r.local_json,r.local_deleted,r.server_json,r.server_deleted,r.server_rev,r.pending_json,r.conflict_json,r.choice,0 dirty,r.resolved_at event_at
  FROM novel_annotation_resolutions r
)`;
function archiveGroup(row:LocalArchiveGroup,mirror:string|null):LocalAnnotationArchiveSource|null {
  if(!validNovelDraftDestination(row.destination) || typeof row.project_id!=="string" || !row.project_id ||
    !Number.isSafeInteger(row.count) || row.count<1) return null;
  return {destination:row.destination,projectId:row.project_id,
    sourceKind:row.destination===mirror?"current-mirror":"historical-source",
    count:row.count,latestAt:typeof row.latest_at==="number" && Number.isSafeInteger(row.latest_at)?row.latest_at:null};
}
export async function listLocalAnnotationArchive(limit=20,offset=0):Promise<LocalAnnotationArchiveCatalog>{
  assertLocalArchiveLimit(limit,offset);
  const signal=connectionSignal();
  return withLocalAnnotationArchive(signal,async(db,mirror)=>{
    const rows=await db.getAllAsync<LocalArchiveGroup>(localArchiveSql+`
      SELECT destination,project_id,COUNT(*) count,MAX(event_at) latest_at FROM recovery
      GROUP BY destination,project_id ORDER BY latest_at DESC,destination,project_id LIMIT ? OFFSET ?`,[mirror,mirror,limit+1,offset]);
    const groups=rows.slice(0,limit).map(row=>archiveGroup(row,mirror));
    return {groups:groups.filter((group):group is LocalAnnotationArchiveSource=>group!==null),
      sourceSignal:signal,hasMore:rows.length>limit,nextOffset:rows.length>limit?offset+limit:null,unreadableGroups:groups.filter(group=>group===null).length};
  });
}
function localArchiveEntry(row:LocalArchiveRow,scope:LocalAnnotationArchiveScope):AnnotationRecoveryEntry{
  const local=parse(row.local_json),server=row.server_json===null?null:parse(row.server_json);
  const pending=row.pending_json===null?null:JSON.parse(row.pending_json) as Op;
  if(row.pending_json!==null && (!pending || typeof pending!=="object" || Array.isArray(pending))) throw new Error("Invalid annotation archive pending data");
  const pendingFields=pending?parseAnnotation(pending.patch):null;
  if(row.destination!==scope.destination || row.project_id!==scope.projectId ||
    local.projectId!==scope.projectId || local.chapterId!==row.chapter_id || !UUID.test(row.annotation_id) ||
    !Number.isSafeInteger(row.event_at) || row.event_at<=0 ||
    !Number.isSafeInteger(row.server_rev) || row.server_rev<0 ||
    (row.kind!=="retired" && row.kind!=="resolution") ||
    (row.kind==="retired" ? row.choice!==null || row.recovery_key!=="retired:"+row.annotation_id
      : (row.choice!=="local"&&row.choice!=="remote") || !row.recovery_key.startsWith("resolution:") || !UUID.test(row.recovery_key.slice(11))) ||
    (server && (server.projectId!==scope.projectId || server.chapterId!==local.chapterId)) ||
    (pending && (!pendingFields || pending.entity!==ANNOTATION_ENTITY || pending.id!==row.annotation_id ||
      !UUID.test(pending.op_id) || !Number.isSafeInteger(pending.base_rev) || pending.base_rev<0 ||
      pendingFields.projectId!==scope.projectId || pendingFields.chapterId!==local.chapterId))) throw new Error("Invalid annotation archive identity");
  return {key:row.recovery_key,kind:row.kind,annotationId:row.annotation_id,local,localDeleted:!!row.local_deleted,
    server,serverDeleted:!!row.server_deleted,serverRev:row.server_rev,pending:pending && pendingFields?{
      opId:pending.op_id,baseRev:pending.base_rev,fields:pendingFields,deleted:!!pending.deleted}:null,
    resolution:row.choice,eventAt:row.event_at,state:row.kind==="resolution"?"synced":row.conflict_json?"conflict":row.dirty?"pending":"synced"};
}
/** Hash the original stored snapshots, not a reconstructed preview or current source.
 * The token changes on any conflict, pending receipt, tombstone or version mutation. */
function archiveToken(row:LocalArchiveRow):string {
  return sha256Hex(decodeUTF8(JSON.stringify([row.destination,row.project_id,row.chapter_id,row.recovery_key,row.kind,row.annotation_id,
    row.local_json,row.local_deleted,row.server_json,row.server_deleted,row.server_rev,row.pending_json,row.conflict_json,row.choice,row.dirty,row.event_at])));
}
export async function readLocalAnnotationArchivePage(scope:LocalAnnotationArchiveScope,limit=20,offset=0):Promise<LocalAnnotationArchivePage>{
  assertLocalArchiveScope(scope);assertLocalArchiveLimit(limit,offset);
  return withLocalAnnotationArchive(scope.sourceSignal,async(db,mirror)=>{
    const group=await db.getFirstAsync<LocalArchiveGroup>(localArchiveSql+`
      SELECT destination,project_id,COUNT(*) count,MAX(event_at) latest_at FROM recovery
      WHERE destination=? AND project_id=? GROUP BY destination,project_id`,[mirror,mirror,scope.destination,scope.projectId]);
    const source=group && archiveGroup(group,mirror);
    if(!source) throw new Error("所选本机批注历史已不存在，请重新选择");
    const rows=await db.getAllAsync<LocalArchiveRow>(localArchiveSql+`
      SELECT * FROM recovery WHERE destination=? AND project_id=? ORDER BY event_at DESC,recovery_key ASC LIMIT ? OFFSET ?`,
      [mirror,mirror,scope.destination,scope.projectId,limit+1,offset]);
    const entries:LocalAnnotationArchiveEntry[]=[];
    let unreadableCount=0;
    for(const row of rows.slice(0,limit)){
      try{
        const entry=localArchiveEntry(row,scope);
        entries.push({key:entry.key,annotationId:entry.annotationId,chapterId:entry.local.chapterId,kind:entry.kind,
          eventAt:entry.eventAt,state:entry.state,versionToken:archiveToken(row)});
      }catch{unreadableCount++}
    }
    return {source,entries,hasMore:rows.length>limit,nextOffset:rows.length>limit?offset+limit:null,unreadableCount};
  });
}
export type LocalAnnotationArchiveDetail =
  | {status:"ready";source:LocalAnnotationArchiveScope;entry:AnnotationRecoveryEntry;versionToken:string;exportText:string}
  | {status:"missing"|"changed"|"unreadable"};
/** Explicit selection only. Re-read the exact original local row and version
 * inside the lease. Export does not send, rebind, mutate, copy or restore data. */
export async function readLocalAnnotationArchiveEntry(selection:LocalAnnotationArchiveSelection):Promise<LocalAnnotationArchiveDetail>{
  assertLocalArchiveScope(selection);
  if(typeof selection.key!=="string" || !/^(retired|resolution):[0-9a-f-]{36}$/.test(selection.key) ||
    typeof selection.versionToken!=="string" || !/^[0-9a-f]{64}$/.test(selection.versionToken)) throw new Error("Invalid annotation archive selection");
  return withLocalAnnotationArchive<LocalAnnotationArchiveDetail>(selection.sourceSignal,async(db,mirror)=>{
    const row=await db.getFirstAsync<LocalArchiveRow>(localArchiveSql+`
      SELECT * FROM recovery WHERE destination=? AND project_id=? AND recovery_key=?`,
      [mirror,mirror,selection.destination,selection.projectId,selection.key]);
    if(!row)return {status:"missing"};
    if(archiveToken(row)!==selection.versionToken)return {status:"changed"};
    try{
      const entry=localArchiveEntry(row,selection);
      const source={destination:selection.destination,projectId:selection.projectId,sourceSignal:selection.sourceSignal};
      const sourceName=selection.destination===mirror?"已核实本机镜像 "+selection.destination:"历史本机来源 "+selection.destination;
      return {status:"ready",source,entry,versionToken:selection.versionToken,
        exportText:formatAnnotationRecoveryText(entry,sourceName,"historical")};
    }catch{return {status:"unreadable"}}
  });
}
