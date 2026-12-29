// Source-local evidence for new production v1 draft submissions. This is
// neither a remote receipt nor permission to send an existing draft again.
// Original op ids are recorded only by the actual queue transaction, before
// the ordinary ACK settlement can remove the physical outbox row.
import type { SQLiteDatabase } from "expo-sqlite";
import { decodeUTF8 } from "tweetnacl-util";
import { AppError } from "../lib/errors";
import { novelDraftDestination, validNovelDraftDestination } from "../lib/sync/novelDraftDestination";
import type { Op, SyncPatch } from "../lib/sync/protocol";
import { sha256Hex } from "../lib/sync/sha256";
import { connectionSignal,withLocalConnectionQueue,loadConnection,type PairedConnection } from "./syncConnection";
import { getDatabase } from "./database";
import { withLocalNovelConnection } from "./novelLocalStore";
import { NOVEL_DRAFT_OUTBOX_KEY } from "./novels";
import { readLegacyDraftOutboxSlot,sameLegacyDraftOutboxRecord } from "../lib/legacyNovelDraftOutboxRaw";
import type { NovelDraftOutboxRecord } from "../lib/novelDraftOutbox";
import { NOVEL_MIRROR_DESTINATION_KEY } from "../lib/sync/novelDraftDestination";

const PREFIX = "novel.draftReceipt.v1:";
const POINTER = "novel.draftReceiptCurrent.v1:";
const sha = (value: readonly unknown[]) => sha256Hex(decodeUTF8(JSON.stringify(value)));
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
// Exact Unicode White_Space used by Rust str::split_whitespace; JS trim()
// additionally strips BOM and misses NEL, so cannot serve as this contract.
const whiteSpace = /[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;
const trimmed = (value: unknown): value is string => text(value) &&
  !whiteSpace.test(value[0])&&!whiteSpace.test(value[value.length-1]);
const epoch = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

interface ReceiptScope {
  destination: string;
  pairingId: string;
  projectId: string;
  chapterId: string;
}

export type LegacyDraftRemoteStatus="pending"|"applied"|"rejected"|"superseded";
export interface LegacyDraftRemoteReceipt{
  status:LegacyDraftRemoteStatus;
  resolvedAt:number|null;
  merged:boolean;
  verifiedAt:number;
}
export interface LegacyDraftReceiptEvidence extends ReceiptScope {
  v: 1;
  opId: string;
  payloadHash: string;
  draftSavedAt: number;
  sentAt: number;
  /** An exact push ACK, not delivery/processing evidence from the inbox. */
  acknowledged: boolean;
  remote?:LegacyDraftRemoteReceipt;
  remoteAvailability?:"verified"|"unavailable";
  checkedAt?:number;
}

function currentPair(connection: PairedConnection | null | undefined) {
  const destination = novelDraftDestination(connection), pairingId=connection?.pairingId;
  return destination&&text(pairingId)?{destination,pairingId}:null;
}

function pairPrefix(scope:Pick<ReceiptScope,"destination"|"pairingId">):string{
  return PREFIX+sha([scope.destination,scope.pairingId])+":";
}
function scopePrefix(scope:ReceiptScope):string{
  return pairPrefix(scope)+sha([scope.projectId,scope.chapterId])+":";
}
function receiptKey(scope:ReceiptScope,opId:string):string{return scopePrefix(scope)+opId;}
function currentKey(scope: ReceiptScope): string {
  return POINTER+sha([scope.destination,scope.pairingId,scope.projectId,scope.chapterId]);
}

/** Shared receipt identity: canonical wire fields, not normalized raw KV
 * reads, a title match, or observed server正文. No additional content copy. */
export function legacyDraftPayloadHash(opId:string, patch:SyncPatch): string | null {
  const {projectId,chapterId,title,content,draftSavedAt,baseUpdatedAt,sentAt,baseContent,reviewIssueIds}=patch;
  if (!trimmed(opId) || !trimmed(projectId) || !trimmed(chapterId) || !text(title) ||
      typeof content!=="string" || !epoch(draftSavedAt) || !epoch(sentAt) ||
      (baseUpdatedAt!=null&&!epoch(baseUpdatedAt)) ||
      (baseContent!=null&&typeof baseContent!=="string") ||
      (reviewIssueIds!=null&&(!Array.isArray(reviewIssueIds)||!reviewIssueIds.every(id=>typeof id==="string")))) return null;
  const normalizedTitle=title.split(whiteSpace).filter(Boolean).join(" ");
  if(!normalizedTitle)return null;
  return sha(["draft",opId,projectId,chapterId,normalizedTitle,content,draftSavedAt,
    baseUpdatedAt??null,sentAt,baseContent??"",reviewIssueIds??[]]);
}

function freeze(op:Op,connection:PairedConnection):LegacyDraftReceiptEvidence|null {
  const pair=currentPair(connection),patch=op.patch;
  const payloadHash=legacyDraftPayloadHash(op.op_id,patch);
  if(!pair||!payloadHash||op.entity!=="novel_draft"||op.deleted||op.base_rev!==0||
    !text(patch.projectId)||!text(patch.chapterId)||!epoch(patch.draftSavedAt)||!epoch(patch.sentAt)||
    op.id!==patch.projectId+":"+patch.chapterId)return null;
  return {v:1,...pair,projectId:patch.projectId,chapterId:patch.chapterId,opId:op.op_id,
    payloadHash,draftSavedAt:patch.draftSavedAt,sentAt:patch.sentAt,acknowledged:false};
}

function parse(raw:string):LegacyDraftReceiptEvidence|null {
  try{
    const v:unknown=JSON.parse(raw);
    if(!v||typeof v!=="object"||Array.isArray(v))return null;
    const r=v as Record<string,unknown>;
    if(r.v!==1||!validNovelDraftDestination(r.destination)||!text(r.pairingId)||
      !trimmed(r.projectId)||!trimmed(r.chapterId)||!trimmed(r.opId)||
      typeof r.payloadHash!=="string"||!(/^[a-f0-9]{64}$/).test(r.payloadHash)||
      !epoch(r.draftSavedAt)||!epoch(r.sentAt)||typeof r.acknowledged!=="boolean")return null;
    const known=["v","destination","pairingId","projectId","chapterId","opId","payloadHash","draftSavedAt","sentAt","acknowledged","remote","remoteAvailability","checkedAt"];
    if(Object.keys(r).some(k=>!known.includes(k))||JSON.stringify(r)!==raw||
      ("checkedAt" in r&&!epoch(r.checkedAt))||
      ("remoteAvailability" in r&&r.remoteAvailability!=="verified"&&r.remoteAvailability!=="unavailable")||
      ("remote" in r&&!validRemote(r.remote))||
      (r.remoteAvailability==="verified"&&!r.remote))return null;
    return r as unknown as LegacyDraftReceiptEvidence;
  }catch{return null;}
}
async function rawValue(db: SQLiteDatabase,key:string):Promise<string|null> {
  return (await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[key]))?.value??null;
}

/** Must run in the same authorized transaction as this exact new operation.
 * Existing legacy records and missing-generation snapshots are never backfilled. */
export async function bindLegacyDraftReceiptInTx(db:SQLiteDatabase,op:Op,connection:PairedConnection):Promise<void>{
  if(!currentPair(connection))return; // older installation lacks proof; keep old send path and unknown receipt.
  const record=freeze(op,connection);
  if(!record)throw new AppError("storage","新草稿传输快照无法核对");
  const key=receiptKey(record,record.opId),raw=JSON.stringify(record);
  if((await db.runAsync("INSERT INTO kv(key,value) VALUES (?,?)",[key,raw])).changes!==1 ||
    await rawValue(db,key)!==raw)throw new AppError("storage","新草稿回执身份未能保存");
  const pointer=currentKey(record);
  if((await db.runAsync("INSERT INTO kv(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [pointer,record.opId])).changes!==1 || await rawValue(db,pointer)!==record.opId)
    throw new AppError("storage","新草稿当前回执指针未能保存");
}

/** Returns true only for a newly committed ACK of the exact originally bound
 * op, scope and payload. Old ACK paths have no binding and are not upgraded. */
export async function acknowledgeLegacyDraftReceiptInTx(db:SQLiteDatabase,op:Op,connection:PairedConnection):Promise<boolean>{
  const frozen=freeze(op,connection);
  if(!frozen)return false;
  const key=receiptKey(frozen,frozen.opId),raw=await rawValue(db,key),existing=raw===null?null:parse(raw);
  if(!existing||existing.acknowledged||
      Object.entries(frozen).some(([k,v])=>existing[k as keyof LegacyDraftReceiptEvidence]!==v))return false;
  const next=JSON.stringify({...existing,acknowledged:true});
  if((await db.runAsync("UPDATE kv SET value=? WHERE key=? AND value=?",[next,key,raw])).changes!==1 ||
    await rawValue(db,key)!==next)throw new AppError("storage","草稿原始提交回执未能结算");
  return true;
}

/** Internal readback of the explicit current pointer under an already
 * verified source lease. Never search old records by content or timestamps. */
export async function readCurrentLegacyDraftReceiptInTx(db:SQLiteDatabase,connection:PairedConnection,
  projectId:string,chapterId:string):Promise<LegacyDraftReceiptEvidence|null>{
  const pair=currentPair(connection);
  if(!pair||!trimmed(projectId)||!trimmed(chapterId))return null;
  const scope={...pair,projectId,chapterId};
  const opId=await rawValue(db,currentKey(scope));
  if(!trimmed(opId))return null;
  const raw=await rawValue(db,receiptKey(scope,opId)),record=raw===null?null:parse(raw);
  return record && record.opId===opId && Object.entries(scope).every(([k,v])=>record[k as keyof ReceiptScope]===v)
    ?record:null;
}

/** UI supplies the exact saved outbox snapshot it already displays. Re-read
 * actual raw slot and mirror under the source FIFO; do not attach a newer
 * submission's receipt to stale Editor input. */
export async function readCurrentLegacyDraftReceipt(projectId:string,chapterId:string,
  signal:AbortSignal,expected:Readonly<NovelDraftOutboxRecord>):Promise<LegacyDraftReceiptEvidence|null>{
  const observed={...expected,reviewIssueIds:[...expected.reviewIssueIds]};
  if(signal.aborted||signal!==connectionSignal())return null;
  return withLocalConnectionQueue(async()=>{
    if(signal.aborted||signal!==connectionSignal())return null;
    const connection=await loadConnection(),pair=currentPair(connection),db=getDatabase();
    if(!connection||!pair||await rawValue(db,NOVEL_MIRROR_DESTINATION_KEY)!==pair.destination)return null;
    const slot=readLegacyDraftOutboxSlot(await rawValue(db,NOVEL_DRAFT_OUTBOX_KEY),projectId,chapterId);
    const actual=slot.record;
    if(!actual||slot.hasUnknownFields||actual.held||actual.destination!==pair.destination||
      !sameLegacyDraftOutboxRecord(actual,observed))return null;
    const proof=await readCurrentLegacyDraftReceiptInTx(db,connection,projectId,chapterId);
    if(!proof||legacyDraftPayloadHash(proof.opId,actual as unknown as SyncPatch)!==proof.payloadHash||
      signal.aborted||signal!==connectionSignal())return null;
    return proof;
  });
}

export interface LegacyDraftReceiptHistoryPage{
  status:"available"|"unavailable";
  entries:LegacyDraftReceiptEvidence[];
  nextOffset:number|null;
  unreadableCount:number;
}
export async function listLegacyDraftReceiptHistory(projectId:string,chapterId:string,
  signal:AbortSignal,limit=30,offset=0):Promise<LegacyDraftReceiptHistoryPage>{
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0)
    throw new AppError("validation","Invalid receipt history page");
  const unavailable:LegacyDraftReceiptHistoryPage={status:"unavailable",entries:[],nextOffset:null,unreadableCount:0};
  if(signal.aborted||signal!==connectionSignal())return unavailable;
  return withLocalConnectionQueue(async()=>{
    if(signal.aborted||signal!==connectionSignal())return unavailable;
    const connection=await loadConnection(),pair=currentPair(connection),db=getDatabase();
    if(!pair||await rawValue(db,NOVEL_MIRROR_DESTINATION_KEY)!==pair.destination)return unavailable;
    const scope={...pair,projectId,chapterId},prefix=scopePrefix(scope);
    const rows=await db.getAllAsync<{key:string;value:string}>(
      "SELECT key,value FROM kv WHERE key>=? AND key<? ORDER BY key DESC LIMIT ? OFFSET ?",
      [prefix,prefix+"\uffff",limit+1,offset]);
    if(signal.aborted||signal!==connectionSignal())return unavailable;
    const page=rows.slice(0,limit),entries=page.flatMap(row=>{
      const record=parse(row.value);
      return record&&row.key===receiptKey(scope,record.opId)&&
        Object.entries(scope).every(([k,v])=>record[k as keyof ReceiptScope]===v)?[record]:[];
    });
    return {status:"available",entries,nextOffset:rows.length>limit?offset+limit:null,unreadableCount:page.length-entries.length};
  });
}
function object(value:unknown):value is Record<string,unknown>{return Boolean(value)&&typeof value==="object"&&!Array.isArray(value);}
function validRemote(value:unknown):value is LegacyDraftRemoteReceipt{
  if(!object(value)||Object.keys(value).length!==4||!epoch(value.verifiedAt)||typeof value.merged!=="boolean")return false;
  if(value.status==="pending")return value.resolvedAt===null&&!value.merged;
  return (value.status==="applied"||value.status==="rejected"||value.status==="superseded")&&epoch(value.resolvedAt)&&
    (value.status==="applied"||!value.merged);
}
export interface LegacyDraftReceiptQueryItem{
  kind:"draft";id:string;projectId:string;chapterId:string;payloadHash:string;
}
export interface LegacyDraftReceiptLookup{
  key:string;raw:string;evidence:LegacyDraftReceiptEvidence;item:LegacyDraftReceiptQueryItem;
}
const MAX_ROUND_RECEIPTS=100;
const MAX_BATCH_ITEMS=25;
const MAX_CLEAR_BYTES=22*1024;
const versionToken=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const eligibleId=(value:string,max:number)=>[...value].length<=max&&!/[\u0000-\u001f\u007f-\u009f]/u.test(value);
const pendingSql="key>=? AND key<? AND CASE WHEN json_valid(value) THEN "+
  "(json_extract(value,'$.remote.status') IS NULL OR json_extract(value,'$.remote.status')='pending') ELSE 0 END";
function pairBounds(pair:Pick<ReceiptScope,"destination"|"pairingId">):[string,string]{
  const prefix=pairPrefix(pair);return [prefix,prefix+"\uffff"];
}
function watchKey(pair:Pick<ReceiptScope,"destination"|"pairingId">):string{
  return "novel.draftReceiptWatch.v1:"+sha([pair.destination,pair.pairingId]);
}
function lookup(row:{key:string;value:string},pair:Pick<ReceiptScope,"destination"|"pairingId">):LegacyDraftReceiptLookup|null{
  const evidence=parse(row.value);
  if(!evidence||evidence.destination!==pair.destination||evidence.pairingId!==pair.pairingId||
    row.key!==receiptKey(evidence,evidence.opId)||evidence.remote&&evidence.remote.status!=="pending"||
    !eligibleId(evidence.opId,120)||!eligibleId(evidence.projectId,200)||!eligibleId(evidence.chapterId,200))return null;
  return {key:row.key,raw:row.value,evidence,item:{kind:"draft",id:evidence.opId,projectId:evidence.projectId,
    chapterId:evidence.chapterId,payloadHash:evidence.payloadHash}};
}

/** Bounded plan across original submissions; the encrypted 32KiB body
 * includes secretbox/base64 overhead. No old slots can create query IDs. */
export async function buildLegacyDraftReceiptQueries(connection:PairedConnection):Promise<{
  batches:LegacyDraftReceiptLookup[][];complete:boolean;
}>{
  const pair=currentPair(connection),db=getDatabase();
  if(!pair||await rawValue(db,NOVEL_MIRROR_DESTINATION_KEY)!==pair.destination)return {batches:[],complete:false};
  const rows=await db.getAllAsync<{key:string;value:string}>(
    "SELECT key,value FROM kv WHERE "+pendingSql+
    " ORDER BY CASE WHEN json_valid(value) THEN COALESCE(json_extract(value,'$.checkedAt'),0) ELSE 0 END,key LIMIT ?",
    [...pairBounds(pair),MAX_ROUND_RECEIPTS+1]);
  const selected=rows.slice(0,MAX_ROUND_RECEIPTS),queries=selected.flatMap(row=>{const q=lookup(row,pair);return q?[q]:[];});
  const batches:LegacyDraftReceiptLookup[][]=[];
  let complete=rows.length===queries.length,current:LegacyDraftReceiptLookup[]=[];
  for(const q of queries){
    if(decodeUTF8(JSON.stringify({version:1,items:[q.item]})).length>MAX_CLEAR_BYTES){complete=false;continue;}
    if(current.length>=MAX_BATCH_ITEMS||decodeUTF8(JSON.stringify({version:1,items:[...current.map(r=>r.item),q.item]})).length>MAX_CLEAR_BYTES){
      batches.push(current);current=[];
    }
    current.push(q);
  }
  if(current.length)batches.push(current);
  return {batches,complete};
}

/** Exact one-for-one authenticated response. A missing version is a genuine
 * older host response, not a privately verified change token. */
function parseResponse(body:unknown,queries:readonly LegacyDraftReceiptLookup[],at:number):
  {items:ReadonlyMap<string,LegacyDraftRemoteReceipt|null>;version:string|null}|null{
  if(!epoch(at))return null;
  if(body===null)return {items:new Map(queries.map(q=>[q.item.id,null])),version:null};
  if(!object(body)||body.version!==1||!Array.isArray(body.receipts)||body.receipts.length!==queries.length||
    ("draftReceiptVersion" in body&&body.draftReceiptVersion!==null&&!versionToken(body.draftReceiptVersion)))return null;
  const requested=new Map(queries.map(q=>[q.item.id,q.item])),out=new Map<string,LegacyDraftRemoteReceipt|null>();
  for(const value of body.receipts){
    if(!object(value)||value.kind!=="draft"||typeof value.id!=="string"||out.has(value.id))return null;
    const request=requested.get(value.id);
    if(!request)return null;
    if(value.status==="unavailable"){
      if(Object.keys(value).length!==3)return null;
      out.set(value.id,null);continue;
    }
    if(value.projectId!==request.projectId||value.chapterId!==request.chapterId||value.payloadHash!==request.payloadHash)return null;
    const remote={status:value.status,resolvedAt:value.resolvedAt,merged:value.merged,verifiedAt:at};
    if(!validRemote(remote))return null;
    out.set(value.id,remote);
  }
  return requested.size===out.size?{items:out,version:versionToken(body.draftReceiptVersion)?body.draftReceiptVersion:null}:null;
}
function assertCurrent(signal:AbortSignal):void{
  if(signal.aborted||signal!==connectionSignal())throw new AppError("validation","Draft receipt source changed",undefined,"cancelled");
}
async function writeReceiptTransaction<T>(signal:AbortSignal,write:(db:SQLiteDatabase)=>Promise<T>,active:()=>boolean=()=>true):Promise<T>{
  return withLocalNovelConnection(async db=>{
    assertCurrent(signal);if(!active())throw new AppError("validation","Receipt lease ended",undefined,"cancelled");
    await db.execAsync("BEGIN IMMEDIATE");
    try{const result=await write(db);assertCurrent(signal);if(!active())throw new AppError("validation","Receipt lease ended",undefined,"cancelled");await db.execAsync("COMMIT");return result;}
    catch(error){try{await db.execAsync("ROLLBACK");}catch{/* original failure */}throw error;}
  },"草稿发送记录");
}

/** Only real committed receipt effects enter the UI invalidation channel;
 * raw CAS conflicts and malformed/partial responses never advance the watch. */
export async function applyLegacyDraftReceiptResults(connection:PairedConnection,signal:AbortSignal,
  queries:readonly LegacyDraftReceiptLookup[],response:unknown,at=Date.now(),active?:()=>boolean):Promise<{changed:number;complete:boolean;version:string|null}>{
  const pair=currentPair(connection),parsed=parseResponse(response,queries,at);
  if(!pair||!parsed)return {changed:0,complete:false,version:null};
  return writeReceiptTransaction(signal,async db=>{
    let changed=0,complete=true;
    if(await rawValue(db,NOVEL_MIRROR_DESTINATION_KEY)!==pair.destination)return {changed:0,complete:false,version:null};
    for(const query of queries){
      const {evidence}=query,incoming=parsed.items.get(query.item.id);
      if(evidence.destination!==pair.destination||evidence.pairingId!==pair.pairingId||
         query.key!==receiptKey(evidence,evidence.opId)||await rawValue(db,query.key)!==query.raw||
         incoming===undefined||evidence.remote&&evidence.remote.status!=="pending"){complete=false;continue;}
      const same=!!incoming&&!!evidence.remote&&incoming.status===evidence.remote.status&&
        incoming.resolvedAt===evidence.remote.resolvedAt&&incoming.merged===evidence.remote.merged;
      const availability=incoming?"verified":"unavailable";
      const next={...evidence,checkedAt:at,remoteAvailability:availability,
        ...(incoming?{remote:same?evidence.remote:incoming}:{})};
      const nextRaw=JSON.stringify(next);
      if((await db.runAsync("UPDATE kv SET value=? WHERE key=? AND value=?",
        [nextRaw,query.key,query.raw])).changes!==1||await rawValue(db,query.key)!==nextRaw)
        throw new AppError("storage","Draft receipt compare-and-set failed");
      if(evidence.remoteAvailability!==availability||Boolean(incoming&&!same))changed++;
    }
    return {changed,complete,version:parsed.version};
  },active);
}

export interface DraftReceiptWatchSnapshot{hasPending:boolean;version:string|null}
interface WatchState{version:string|null;enabled:boolean}
function parseWatch(raw:string|null):WatchState|null{
  try{
    const v:unknown=raw===null?null:JSON.parse(raw);
    return object(v)&&Object.keys(v).length===2&&(v.version===null||versionToken(v.version))&&
      typeof v.enabled==="boolean"?{version:v.version,enabled:v.enabled}:null;
  }catch{return null;}
}
/** Called only under the current pairing FIFO. Version is private opaque
 * server data from actual receipt responses, never a replacement sync cursor. */
export async function readLegacyDraftReceiptWatch(connection:PairedConnection):Promise<DraftReceiptWatchSnapshot>{
  const pair=currentPair(connection),db=getDatabase();
  if(!pair||await rawValue(db,NOVEL_MIRROR_DESTINATION_KEY)!==pair.destination)return {hasPending:false,version:null};
  const pending=await db.getFirstAsync<{n:number}>("SELECT EXISTS(SELECT 1 FROM kv WHERE "+pendingSql+") AS n",pairBounds(pair));
  const hasPending=pending?.n===1,state=parseWatch(await rawValue(db,watchKey(pair)));
  return {hasPending,version:hasPending&&state?.enabled?state.version:null};
}

/** Caller must have received a complete plan, all exact batches and one
 * identical version (or unanimous older-host/null proof). Recheck every
 * surviving nonterminal binding before advancing: a new queue midway cannot
 * be hidden behind the newer opaque baseline. */
export async function advanceLegacyDraftReceiptWatch(connection:PairedConnection,signal:AbortSignal,
  confirmed:readonly LegacyDraftReceiptLookup[],version:string|null,active?:()=>boolean):Promise<void>{
  const pair=currentPair(connection);if(!pair)return;
  await writeReceiptTransaction(signal,async db=>{
    if(await rawValue(db,NOVEL_MIRROR_DESTINATION_KEY)!==pair.destination)return;
    const queried=new Map(confirmed.map(q=>[q.key,q.evidence.payloadHash]));
    if(queried.size!==confirmed.length)return;
    const rows=await db.getAllAsync<{key:string;value:string}>("SELECT key,value FROM kv WHERE "+pendingSql+" LIMIT ?",
      [...pairBounds(pair),MAX_ROUND_RECEIPTS+1]);
    if(rows.some(row=>{const q=lookup(row,pair);return !q||queried.get(q.key)!==q.evidence.payloadHash;}))return;
    const key=watchKey(pair),previous=parseWatch(await rawValue(db,key));
    const next=JSON.stringify({version:version??previous?.version??null,enabled:version!==null});
    if((await db.runAsync("INSERT INTO kv(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [key,next])).changes!==1||await rawValue(db,key)!==next)throw new AppError("storage","Draft receipt watch checkpoint not saved");
  },active);
}
/** Editor focus is eligible only while this exact chapter has a known
 * nonterminal original submission in the currently verified source. */
export async function hasPendingLegacyDraftReceiptForChapter(connection:PairedConnection,projectId:string,chapterId:string):Promise<boolean>{
  const pair=currentPair(connection),db=getDatabase();
  if(!pair||await rawValue(db,NOVEL_MIRROR_DESTINATION_KEY)!==pair.destination)return false;
  const scope={...pair,projectId,chapterId},prefix=scopePrefix(scope);
  const rows=await db.getAllAsync<{key:string;value:string}>("SELECT key,value FROM kv WHERE "+pendingSql+" LIMIT ?",
    [prefix,prefix+"\uffff",MAX_ROUND_RECEIPTS]);
  return rows.some(row=>{const q=lookup(row,pair);return q?.evidence.projectId===projectId&&q.evidence.chapterId===chapterId;});
}