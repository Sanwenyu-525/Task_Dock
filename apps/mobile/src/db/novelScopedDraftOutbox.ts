// Non-wired explicit consent and isolated transactional v2 delivery service.
// Do not call from the v1 builder/settler. No scheduling, sending, or v1 adoption.
import type { SQLiteDatabase } from "expo-sqlite";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { AppError } from "../lib/errors";
import { buildPatchPayload, parsePushResult, type Conflict, type Op, type SyncPatch } from "../lib/sync/protocol";
import { validNovelDraftDestination } from "../lib/sync/novelDraftDestination";
import { compareAndSwapNovelLocalRaw, isNovelLocalObject, withLocalNovelConnection } from "./novelLocalStore";
import { resolveNovelMirrorSourceContextInTransaction, withCurrentNovelMirrorSourceReadSnapshot, type NovelMirrorReadContext } from "./novelProgress";
import { assertScopedNovelChapterVisible, captureScopedDraftExpectation, verifyScopedDraftInTransaction, withScopedDraft,
  type ScopedNovelDraftIdentity, type ScopedNovelDraftSnapshot } from "./novelScopedDrafts";
import { connectionSignal, loadConnection, readToken, withLocalConnectionQueue } from "./syncConnection";
import { readDraftRecoverySnapshot } from "./novelScopedDraftRecovery";
import type { NovelCompanionScope } from "./novels";

export const SCOPED_DRAFT_RECEIPT_PREFIX="novel.draftReceipt.v2:";
export const SCOPED_DRAFT_CONSENT_PREFIX="novel.draftConsent.v2:";
export const SCOPED_DRAFT_OUTCOME_PREFIX="novel.draftOutcome.v2:";
export const SCOPED_DRAFT_STOP_PREFIX="novel.draftStop.v2:";
export const SCOPED_DRAFT_DISPATCH_PREFIX="novel.draftDispatch.v2:";
export const SCOPED_DRAFT_INVOKED_PREFIX="novel.draftInvoked.v2:";
export type ScopedDeliveryStatus="queued"|"delivered"|"conflict";
interface DeliveryScope {readonly destination:string;readonly pairingId:string;readonly projectId:string;readonly chapterId:string}
export interface ScopedDraftReceipt extends DeliveryScope {
  readonly opId:string;readonly draftVersionToken:string;readonly consentToken:string;readonly sentAt:number;readonly status:ScopedDeliveryStatus;
}
export interface ScopedDraftReceiptSnapshot extends DeliveryScope {
  readonly sourceSignal:AbortSignal;readonly versionToken:string|null;readonly receipt:Readonly<ScopedDraftReceipt>|null;
  /** Remote outcome is independent of local permission to retry. A stopped
   * request with no authenticated outcome remains queued/unknown. */
  readonly retryState:"none"|"sendable"|"awaiting-confirmation"|"stopped"|"settled";
  readonly stoppedAt?:number;
  /** Claimed-unobserved includes a crash between invoking the client and
   * recording that observation. Neither state proves remote delivery. */
  readonly dispatchState:ScopedDraftDispatchState;
  readonly claimedAt?:number;readonly invokeObservedAt?:number;
}
export interface ScopedDraftTransportRow {
  readonly opId:string;readonly entity:"novel_draft";readonly targetId:string;readonly baseRev:0;
  readonly payload:string;readonly createdAt:number;
}
/** Explicit review selection from the existing verified companion view, not
 * an issue id guessed from a title or carried over from another pairing. */
export interface ScopedDraftReviewSelection {
  readonly scope:Pick<NovelCompanionScope,"projectId"|"destination"|"signal"|"snapshot">;
  readonly issueIds:readonly string[];
}
interface FrozenReviewProof {
  readonly generatedAt:number;readonly snapshotToken:string;
  readonly issues:readonly Readonly<{id:string;versionToken:string}>[];
}
interface FrozenConsent extends DeliveryScope {readonly opId:string;readonly draftVersionToken:string;readonly sentAt:number;readonly payload:string;readonly reviewProof?:FrozenReviewProof}
interface Slot {raw:string|null;receipt:ScopedDraftReceipt|null;token:string|null}
interface RetryStopEvidence extends DeliveryScope {
  readonly version:2;readonly opId:string;readonly draftVersionToken:string;readonly consentToken:string;
  readonly receiptVersionToken:string;readonly stoppedAt:number;
}
export type ScopedDraftDispatchState="unclaimed"|"claimed-unobserved"|"invoke-observed";
interface DispatchClaimEvidence extends DeliveryScope {
  readonly version:2;readonly opId:string;readonly draftVersionToken:string;readonly consentToken:string;
  readonly receiptVersionToken:string;readonly claimId:string;readonly claimedAt:number;
}
interface DispatchRead {
  readonly claim:Readonly<DispatchClaimEvidence>;readonly versionToken:string;
  readonly state:Exclude<ScopedDraftDispatchState,"unclaimed">;readonly invokeObservedAt?:number;
}
const hash=(key:string,raw:string)=>digestStringAsync(CryptoDigestAlgorithm.SHA256,JSON.stringify([key,raw]));
const token=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v);
const id=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=512&&v===v.trim()&&!/[\x00-\x1f]/.test(v);
function unicodeScalarText(value:string):boolean {
  for(let i=0;i<value.length;i++){
    const code=value.charCodeAt(i);
    if(code>=0xd800&&code<=0xdbff){const next=value.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))return false;}
    else if(code>=0xdc00&&code<=0xdfff)return false;
  }
  return true;
}
function reviewIds(value:unknown):value is string[]{
  return Array.isArray(value)&&value.length>0&&value.length<=20&&new Set(value).size===value.length&&
    value.every(item=>id(item)&&item.length<=120&&unicodeScalarText(item));
}
const time=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
function conflict():never{throw new AppError("conflict","发送记录或草稿已变化，请重新核对；原始记录已保留");}
function invalid():never{throw new AppError("storage","发送记录无法精确核对，原始记录已保留");}
function lease(signal:AbortSignal){if(!signal||signal.aborted||signal!==connectionSignal())throw new AppError("validation","配对已变化，本机草稿及发送记录已保留",undefined,"cancelled");}
function same(a:DeliveryScope,b:DeliveryScope){return a.destination===b.destination&&a.pairingId===b.pairingId&&a.projectId===b.projectId&&a.chapterId===b.chapterId;}
function checked(scope:DeliveryScope){if(!validNovelDraftDestination(scope.destination)||!id(scope.pairingId)||!id(scope.projectId)||!id(scope.chapterId))conflict();return scope;}
function scopeFor(identity:ScopedNovelDraftIdentity,context:NovelMirrorReadContext):DeliveryScope{
  if(identity.source.kind!=="mirror"||context.source!=="mirror"||identity.source.destination!==context.destination||!context.pairingId)conflict();
  return Object.freeze(checked({destination:identity.source.destination,pairingId:context.pairingId,projectId:identity.projectId,chapterId:identity.chapterId}));
}
export function scopedDraftReceiptKey(scope:DeliveryScope):string{
  checked(scope);return SCOPED_DRAFT_RECEIPT_PREFIX+JSON.stringify([scope.destination,scope.pairingId,scope.projectId,scope.chapterId]);
}
export function scopedDraftConsentKey(opId:string):string{if(!id(opId))conflict();return SCOPED_DRAFT_CONSENT_PREFIX+JSON.stringify(opId);}
export function scopedDraftStopKey(opId:string):string{if(!id(opId))conflict();return SCOPED_DRAFT_STOP_PREFIX+JSON.stringify(opId);}
export function scopedDraftDispatchKey(opId:string):string{if(!id(opId))conflict();return SCOPED_DRAFT_DISPATCH_PREFIX+JSON.stringify(opId);}
export function scopedDraftInvokedKey(opId:string):string{if(!id(opId))conflict();return SCOPED_DRAFT_INVOKED_PREFIX+JSON.stringify(opId);}
const scopeFields=["destination","pairingId","projectId","chapterId"];
function exact(v:Record<string,unknown>,fields:string[]){return Object.keys(v).length===fields.length&&fields.every(k=>Object.prototype.hasOwnProperty.call(v,k));}
function parseScope(v:Record<string,unknown>):DeliveryScope{return {destination:v.destination as string,pairingId:v.pairingId as string,projectId:v.projectId as string,chapterId:v.chapterId as string};}
async function object(db:SQLiteDatabase,raw:string):Promise<Record<string,unknown>>{
  let v:unknown;try{v=JSON.parse(raw);}catch{return invalid();}
  if(!isNovelLocalObject(v))invalid();
  const dup=await db.getFirstAsync<{n:number}>("SELECT COUNT(*) AS n FROM (SELECT parent,key FROM json_tree(?) WHERE typeof(key)='text' GROUP BY parent,key HAVING COUNT(*)>1)",[raw]);
  if(dup?.n!==0)invalid();return v;
}
async function raw(db:SQLiteDatabase,key:string):Promise<string|null>{
  const row=await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key=?",[key]);
  if(!row)return null;if(typeof row.value!=="string")invalid();return row.value;
}
async function receiptSlot(db:SQLiteDatabase,scope:DeliveryScope):Promise<Slot>{
  const key=scopedDraftReceiptKey(scope),prior=await raw(db,key);
  if(prior===null)return {raw:null,receipt:null,token:null};
  const v=await object(db,prior);
  if(!exact(v,[...scopeFields,"opId","draftVersionToken","consentToken","sentAt","status"])||!same(parseScope(v),scope)||
    !id(v.opId)||!token(v.draftVersionToken)||!token(v.consentToken)||!time(v.sentAt)||(v.status!=="queued"&&v.status!=="delivered"&&v.status!=="conflict"))invalid();
  return {raw:prior,receipt:{...scope,opId:v.opId,draftVersionToken:v.draftVersionToken,consentToken:v.consentToken,sentAt:v.sentAt,status:v.status},token:await hash(key,prior)};
}
async function consentFor(db:SQLiteDatabase,r:ScopedDraftReceipt):Promise<FrozenConsent>{
  const key=scopedDraftConsentKey(r.opId),prior=await raw(db,key);if(prior===null||await hash(key,prior)!==r.consentToken)invalid();
  const v=await object(db,prior);
  const keys=[...scopeFields,"opId","draftVersionToken","sentAt","payload"];
  if((!exact(v,keys)&&!exact(v,[...keys,"reviewProof"]))||!same(parseScope(v),r)||
    v.opId!==r.opId||v.draftVersionToken!==r.draftVersionToken||v.sentAt!==r.sentAt||typeof v.payload!=="string")invalid();
  const e=await object(db,v.payload);
  if(!exact(e,["type","patch","destination","scopedDraftVersion","pairingId","opId","draftVersionToken"])||
    e.type!=="create"||e.scopedDraftVersion!==2||e.destination!==r.destination||e.pairingId!==r.pairingId||
    e.opId!==r.opId||e.draftVersionToken!==r.draftVersionToken||!isNovelLocalObject(e.patch))invalid();
  const p=e.patch,fields=["projectId","chapterId","title","content","draftSavedAt","sentAt","baseUpdatedAt",
    ...("baseContent" in p?["baseContent"]:[]),...("reviewIssueIds" in p?["reviewIssueIds"]:[])];
  if(!exact(p,fields)||p.projectId!==r.projectId||p.chapterId!==r.chapterId||p.sentAt!==r.sentAt||
    typeof p.title!=="string"||!p.title||!unicodeScalarText(p.title)||typeof p.content!=="string"||p.content.includes("\0")||!unicodeScalarText(p.content)||
    !time(p.draftSavedAt)||(p.baseUpdatedAt!==null&&!time(p.baseUpdatedAt))||
    ("baseContent" in p&&(typeof p.baseContent!=="string"||!unicodeScalarText(p.baseContent))))invalid();
  let reviewProof:FrozenReviewProof|undefined;
  if("reviewIssueIds" in p){
    const proof=v.reviewProof;
    if(!reviewIds(p.reviewIssueIds)||!isNovelLocalObject(proof)||!exact(proof,["generatedAt","snapshotToken","issues"])||
       !time(proof.generatedAt)||!token(proof.snapshotToken)||!Array.isArray(proof.issues)||proof.issues.length!==p.reviewIssueIds.length)invalid();
    const ids=p.reviewIssueIds;
    const issues=proof.issues.map((issue,index)=>{
      if(!isNovelLocalObject(issue)||!exact(issue,["id","versionToken"])||issue.id!==ids[index]||!token(issue.versionToken))invalid();
      return {id:ids[index],versionToken:issue.versionToken};
    });
    reviewProof={generatedAt:proof.generatedAt,snapshotToken:proof.snapshotToken,issues};
  }else if("reviewProof" in v)invalid();
  return {...parseScope(v),opId:r.opId,draftVersionToken:r.draftVersionToken,sentAt:r.sentAt,payload:v.payload,...(reviewProof?{reviewProof}:{})};
}
function snapshot(scope:DeliveryScope,signal:AbortSignal,slot:Slot,stop:RetryStopEvidence|null=null,dispatch:DispatchRead|null=null):ScopedDraftReceiptSnapshot{
  const retryState=!slot.receipt?"none":slot.receipt.status!=="queued"?"settled":stop?"stopped":dispatch?"awaiting-confirmation":"sendable";
  return Object.freeze({...scope,sourceSignal:signal,versionToken:slot.token,receipt:slot.receipt?Object.freeze({...slot.receipt}):null,
    retryState,...(stop?{stoppedAt:stop.stoppedAt}:{}),dispatchState:dispatch?.state??"unclaimed",
    ...(dispatch?{claimedAt:dispatch.claim.claimedAt,...(dispatch.invokeObservedAt!==undefined?{invokeObservedAt:dispatch.invokeObservedAt}:{})}:{})});
}
function capture(expected:ScopedDraftReceiptSnapshot){
  if(!expected||!expected.sourceSignal||(expected.versionToken!==null&&!token(expected.versionToken)))conflict();
  const {destination,pairingId,projectId,chapterId}=expected;
  return Object.freeze({...checked({destination,pairingId,projectId,chapterId}),signal:expected.sourceSignal,token:expected.versionToken});
}
async function verify(db:SQLiteDatabase,scope:DeliveryScope,basis:ReturnType<typeof capture>):Promise<Slot>{
  lease(basis.signal);if(!same(scope,basis))conflict();
  const slot=await receiptSlot(db,scope);if(slot.token!==basis.token)conflict();
  if(slot.receipt)await consentFor(db,slot.receipt);return slot;
}
function rowFor(c:FrozenConsent):ScopedDraftTransportRow{
  return Object.freeze({opId:c.opId,entity:"novel_draft",targetId:c.projectId+":"+c.chapterId,baseRev:0,payload:c.payload,createdAt:c.sentAt});
}
async function exactRow(db:SQLiteDatabase,row:ScopedDraftTransportRow,states:readonly string[]){
  const v=await db.getFirstAsync<{entity:string;target_id:string;base_rev:number;payload:string;created_at:number;state:string}>(
    "SELECT entity,target_id,base_rev,payload,created_at,state FROM outbox WHERE op_id=?",[row.opId]);
  if(!v||v.entity!==row.entity||v.target_id!==row.targetId||v.base_rev!==row.baseRev||v.payload!==row.payload||v.created_at!==row.createdAt||!states.includes(v.state))conflict();
  return v.state;
}
/** The only operation-specific local stop proof. A physically held row by
 * itself (old pairing or unknown reason) never authorizes an ACK transition. */
async function retryStop(db:SQLiteDatabase,r:ScopedDraftReceipt):Promise<RetryStopEvidence|null>{
  const saved=await raw(db,scopedDraftStopKey(r.opId));if(saved===null)return null;
  const v=await object(db,saved);
  const queuedToken=await hash(scopedDraftReceiptKey(r),JSON.stringify({...r,status:"queued"}));
  if(!exact(v,[...scopeFields,"version","opId","draftVersionToken","consentToken","receiptVersionToken","stoppedAt"])||
    !same(parseScope(v),r)||v.version!==2||v.opId!==r.opId||v.draftVersionToken!==r.draftVersionToken||
    v.consentToken!==r.consentToken||v.receiptVersionToken!==queuedToken||!time(v.stoppedAt))invalid();
  return Object.freeze(v as unknown as RetryStopEvidence);
}
/** Durable one-dispatch claim and optional separate client invocation
 * observation. The absence of the latter never proves no packet was sent. */
async function dispatchRead(db:SQLiteDatabase,r:ScopedDraftReceipt):Promise<DispatchRead|null>{
  const key=scopedDraftDispatchKey(r.opId),saved=await raw(db,key),invoked=await raw(db,scopedDraftInvokedKey(r.opId));
  if(saved===null){if(invoked!==null)invalid();return null;}
  const v=await object(db,saved),queuedToken=await hash(scopedDraftReceiptKey(r),JSON.stringify({...r,status:"queued"}));
  if(!exact(v,[...scopeFields,"version","opId","draftVersionToken","consentToken","receiptVersionToken","claimId","claimedAt"])||
    !same(parseScope(v),r)||v.version!==2||v.opId!==r.opId||v.draftVersionToken!==r.draftVersionToken||
    v.consentToken!==r.consentToken||v.receiptVersionToken!==queuedToken||!id(v.claimId)||!time(v.claimedAt))invalid();
  const claim=Object.freeze(v as unknown as DispatchClaimEvidence),versionToken=await hash(key,saved);
  if(invoked===null)return Object.freeze({claim,versionToken,state:"claimed-unobserved"});
  const observed=await object(db,invoked);
  if(!exact(observed,["version","opId","claimId","claimVersionToken","observedAt"])||observed.version!==2||
    observed.opId!==r.opId||observed.claimId!==claim.claimId||observed.claimVersionToken!==versionToken||!time(observed.observedAt))invalid();
  return Object.freeze({claim,versionToken,state:"invoke-observed",invokeObservedAt:observed.observedAt});
}
async function queuedRetryState(db:SQLiteDatabase,slot:Slot,consent:FrozenConsent):Promise<RetryStopEvidence|null>{
  const r=slot.receipt;if(!r||r.status!=="queued")conflict();
  const stop=await retryStop(db,r),row=rowFor(consent);
  if(stop&&stop.receiptVersionToken!==slot.token)invalid();
  await exactRow(db,row,stop?["held"]:["pending","failed"]);
  await assertNoLegacyConflict(db,r.opId);
  if(await raw(db,scopedDraftOutcomeKey(r.opId))!==null)invalid();
  return stop;
}
/** Transaction-only composition for an already verified read context. It does
 * not independently acquire a gate or turn an unverified queue into absence. */
export async function readScopedDraftReceiptAtSnapshot(context:NovelMirrorReadContext,projectId:string,chapterId:string,signal:AbortSignal):Promise<ScopedDraftReceiptSnapshot>{
  lease(signal);
  const {db}=context;
  if(context.source!=="mirror"||!context.destination)conflict();
  const identity:ScopedNovelDraftIdentity={source:{kind:"mirror",destination:context.destination},projectId,chapterId};
  const scope=scopeFor(identity,context),slot=await receiptSlot(db,scope);
  let stop:RetryStopEvidence|null=null,dispatch:DispatchRead|null=null;
  if(slot.receipt){const consent=await consentFor(db,slot.receipt);
    if(slot.receipt.status==="queued")stop=await queuedRetryState(db,slot,consent);
    else{await confirmedOutcome(db,slot.receipt);stop=await retryStop(db,slot.receipt);}
    dispatch=await dispatchRead(db,slot.receipt);
  }
  lease(signal);return snapshot(scope,signal,slot,stop,dispatch);
}
/** Read-only current pairing receipt, even if its chapter later retires.
 * Self-acquires the source queue. No visibility bypass authorizes new send. */
export async function readScopedDraftReceipt(projectId:string,chapterId:string,signal=connectionSignal()):Promise<ScopedDraftReceiptSnapshot>{
  lease(signal);
  const result=await withCurrentNovelMirrorSourceReadSnapshot(context=>readScopedDraftReceiptAtSnapshot(context,projectId,chapterId,signal),signal);
  lease(signal);
  if(result.status!=="ready")invalid();
  return result.value;
}
/** Existing companion mirror is the authority. The frozen proof contains only
 * hashes of the observed snapshot and selected issue versions, never the full
 * companion payload nor any unrelated issue data on the wire. */
async function freezeReviewSelection(db:SQLiteDatabase,scope:DeliveryScope,signal:AbortSignal,selection:ScopedDraftReviewSelection|undefined,
  requireCurrent:boolean):Promise<FrozenReviewProof|undefined>{
  if(!selection)return undefined;
  const selected=selection.scope,ids=selection.issueIds,snapshot=selected?.snapshot;
  if(!reviewIds(ids)||!selected||selected.signal!==signal||selected.destination!==scope.destination||selected.projectId!==scope.projectId||
    snapshot?.projectId!==scope.projectId||!time(snapshot.generatedAt)||typeof snapshot.payload!=="string")conflict();
  lease(signal);
  if(requireCurrent){
    const actual=await db.getFirstAsync<{payload:string;generated_at:number}>(
      "SELECT payload,generated_at FROM novel_companion_snapshots WHERE project_id=? AND deleted_at IS NULL",[scope.projectId]);
    if(!actual||actual.payload!==snapshot.payload||actual.generated_at!==snapshot.generatedAt)conflict();
  }
  const data=await object(db,snapshot.payload);
  if(data.projectId!==scope.projectId||!Array.isArray(data.reviewIssues))conflict();
  const snapshotToken=await hash("novel.reviewSnapshot.v2:"+JSON.stringify([scope.destination,scope.pairingId,scope.projectId]),
    JSON.stringify([snapshot.generatedAt,snapshot.payload]));
  const issues=[];
  for(const issueId of ids){
    const matched=data.reviewIssues.filter(issue=>isNovelLocalObject(issue)&&issue.id===issueId);
    if(matched.length!==1||!isNovelLocalObject(matched[0])||matched[0].projectId!==scope.projectId||matched[0].chapterId!==scope.chapterId)conflict();
    issues.push({id:issueId,versionToken:await hash(snapshotToken,JSON.stringify(matched[0]))});
  }
  return {generatedAt:snapshot.generatedAt,snapshotToken,issues};
}

/** Requires the same actual withScopedDraft write transaction. Only freezes
 * consent and returns a candidate row. Future integration owns the row insert;
 * recordQueued proves that row exists and commits consent + receipt via CAS. */
export async function prepareScopedDraftDeliveryInTransaction(
  db:SQLiteDatabase,identity:ScopedNovelDraftIdentity,context:NovelMirrorReadContext,key:string,
  expectedDraft:ScopedNovelDraftSnapshot,expectedReceipt:ScopedDraftReceiptSnapshot,explicit:{opId:string;sentAt:number;review?:ScopedDraftReviewSelection},
){
  const basis=captureScopedDraftExpectation(expectedDraft),current=capture(expectedReceipt),{opId,sentAt}=explicit;
  lease(basis.signal);
  if(context.db!==db||basis.signal!==current.signal||!id(opId)||!time(sentAt))conflict();
  const scope=scopeFor(identity,context);if(!await readToken())conflict();
  if(!await db.getFirstAsync("SELECT id FROM novel_projects WHERE id=? AND status='active' AND deleted_at IS NULL",[scope.projectId]))conflict();
  const verified=await verifyScopedDraftInTransaction(db,identity,context,key,basis),draft=verified.draft;
  if(!draft||!basis.versionToken||!time(draft.savedAt))conflict();
  if(!unicodeScalarText(draft.title)||!unicodeScalarText(draft.content)||draft.content.includes("\0")||
    (draft.baseContent!==undefined&&!unicodeScalarText(draft.baseContent)))throw new AppError("validation","草稿包含无法发送的字符，原稿仍保存在本机");
  const reviewProof=await freezeReviewSelection(db,scope,basis.signal,explicit.review,true);
  const prior=await verify(db,scope,current);
  // A subsequent explicit version must not silently lose an already frozen
  // review association. The caller can reselect the actual current issue(s),
  // but an omitted selection is not authority to drop that business context.
  if(prior.receipt&&!reviewProof&&(await consentFor(db,prior.receipt)).reviewProof)conflict();
  // No duplicate/retry while an exact earlier consent is still unresolved.
  if(prior.receipt&&(prior.receipt.status==="queued"||sentAt<=prior.receipt.sentAt))conflict();
  if(await raw(db,scopedDraftConsentKey(opId))!==null||await raw(db,scopedDraftStopKey(opId))!==null||
    await raw(db,scopedDraftDispatchKey(opId))!==null||await raw(db,scopedDraftInvokedKey(opId))!==null||
    await db.getFirstAsync("SELECT op_id FROM outbox WHERE op_id=?",[opId]))conflict();
  const consent:FrozenConsent=Object.freeze({...scope,opId:opId,draftVersionToken:basis.versionToken,sentAt:sentAt,
    payload:JSON.stringify({type:"create",patch:buildPatchPayload({projectId:scope.projectId,chapterId:scope.chapterId,title:draft.title,
      content:draft.content,draftSavedAt:draft.savedAt,sentAt:sentAt,baseUpdatedAt:draft.baseUpdatedAt||null,
      ...(draft.baseContent!==undefined?{baseContent:draft.baseContent}:{}),
      ...(reviewProof?{reviewIssueIds:reviewProof.issues.map(issue=>issue.id)}:{})}),destination:scope.destination,
      scopedDraftVersion:2,pairingId:scope.pairingId,opId:opId,draftVersionToken:basis.versionToken}),...(reviewProof?{reviewProof}:{})});
  const row=rowFor(consent),consentRaw=JSON.stringify(consent),consentKey=scopedDraftConsentKey(row.opId),consentToken=await hash(consentKey,consentRaw);
  return Object.freeze({row,async recordQueued():Promise<ScopedDraftReceiptSnapshot>{
    lease(basis.signal);await verifyScopedDraftInTransaction(db,identity,context,key,basis);
    await exactRow(db,row,["pending"]);
    const receipt:ScopedDraftReceipt={...scope,opId:consent.opId,draftVersionToken:consent.draftVersionToken,consentToken,sentAt:consent.sentAt,status:"queued"};
    const value=JSON.stringify(receipt),receiptKey=scopedDraftReceiptKey(scope);
    if(!await compareAndSwapNovelLocalRaw(db,consentKey,null,consentRaw)||
      !await compareAndSwapNovelLocalRaw(db,receiptKey,prior.raw,value))conflict();
    return snapshot(scope,basis.signal,{raw:value,receipt,token:await hash(receiptKey,value)});
  }});
}
/** Future caller verifies remote outcome, supplies exact op and same live
 * transaction BEFORE settling its outbox row. No transport mutation here. */
export async function settleScopedDraftReceiptInTransaction(db:SQLiteDatabase,identity:ScopedNovelDraftIdentity,
  context:NovelMirrorReadContext,expected:ScopedDraftReceiptSnapshot,outcome:{opId:string;status:"delivered"|"conflict"}):Promise<ScopedDraftReceiptSnapshot>{
  const basis=capture(expected);lease(basis.signal);
  if(context.db!==db||(outcome.status!=="delivered"&&outcome.status!=="conflict"))conflict();
  const scope=scopeFor(identity,context),slot=await verify(db,scope,basis);
  if(!slot.receipt||slot.receipt.status!=="queued"||slot.receipt.opId!==outcome.opId)conflict();
  const consent=await consentFor(db,slot.receipt),stop=await queuedRetryState(db,slot,consent);
  const receipt:ScopedDraftReceipt={...slot.receipt,status:outcome.status},value=JSON.stringify(receipt),key=scopedDraftReceiptKey(scope);
  if(!await compareAndSwapNovelLocalRaw(db,key,slot.raw,value))conflict();
  return snapshot(scope,basis.signal,{raw:value,receipt,token:await hash(key,value)},stop,await dispatchRead(db,receipt));
}


/** Frozen wire operation + exact private row/receipt. Only op may cross the
 * future authenticated transport boundary; the wrapper stays on the phone.
 * The old target-ID grouping path must never consume these envelopes. */
export interface ScopedDraftTransportCandidate {
  readonly row:ScopedDraftTransportRow;
  readonly op:Readonly<Op>;
  readonly receipt:ScopedDraftReceiptSnapshot;
}
export interface ScopedDraftOutcomeEvidence extends DeliveryScope {
  readonly version:2; readonly opId:string; readonly draftVersionToken:string; readonly consentToken:string;
  readonly status:"delivered"|"conflict";
  readonly conflict:Conflict|null;
}
export interface ScopedDraftOutcomeRead {
  readonly evidence:Readonly<ScopedDraftOutcomeEvidence>;
  readonly versionToken:string;
}
export function scopedDraftOutcomeKey(opId:string):string {
  if(!id(opId)) conflict();
  return SCOPED_DRAFT_OUTCOME_PREFIX+JSON.stringify(opId);
}

function opFor(row:ScopedDraftTransportRow):Readonly<Op> {
  const envelope=JSON.parse(row.payload) as {patch:SyncPatch}; // already checked by consentFor
  const patch={...envelope.patch};
  for(const value of Object.values(patch))if(Array.isArray(value))Object.freeze(value);
  return Object.freeze({op_id:row.opId,entity:row.entity,id:row.targetId,base_rev:row.baseRev,patch:Object.freeze(patch)});
}
function sameRow(a:ScopedDraftTransportRow,b:ScopedDraftTransportRow):boolean {
  return a.opId===b.opId&&a.entity===b.entity&&a.targetId===b.targetId&&a.baseRev===b.baseRev&&a.payload===b.payload&&a.createdAt===b.createdAt;
}
async function assertNoLegacyConflict(db:SQLiteDatabase,opId:string):Promise<void> {
  // A v2 conflict is retained in its own immutable evidence slot. Never let
  // the old conflict UI assume it can resolve or drop this transport record.
  if(await db.getFirstAsync("SELECT op_id FROM sync_conflicts WHERE op_id=?",[opId])) conflict();
}

/** Existing terminal result may be read or replayed; an absent/malformed
 * evidence key is not authority to reinterpret a conflict or mark a send. */
async function confirmedOutcome(db:SQLiteDatabase,r:ScopedDraftReceipt):Promise<ScopedDraftOutcomeRead> {
  if(r.status==="queued") conflict();
  const consent=await consentFor(db,r),row=rowFor(consent),key=scopedDraftOutcomeKey(r.opId),saved=await raw(db,key);
  if(saved===null) invalid();
  const v=await object(db,saved);
  if(!exact(v,[...scopeFields,"version","opId","draftVersionToken","consentToken","status","conflict"])||
    !same(parseScope(v),r)||v.version!==2||v.opId!==r.opId||v.draftVersionToken!==r.draftVersionToken||
    v.consentToken!==r.consentToken||v.status!==r.status) invalid();
  if(v.status==="delivered"){
    if(v.conflict!==null||await db.getFirstAsync("SELECT op_id FROM outbox WHERE op_id=?",[row.opId])) invalid();
  }else{
    await exactRow(db,row,["conflict"]);
    if(!isNovelLocalObject(v.conflict)||!exact(v.conflict,["op_id","reason","server_record"])||
       v.conflict.op_id!==row.opId||v.conflict.server_record!==null) invalid();
    try{
      const parsed=parsePushResult({ack:[],conflicts:[v.conflict]},[opFor(row)]).conflicts[0];
      if(parsed.reason!==v.conflict.reason)invalid();
    }catch(error){if(error instanceof AppError&&error.kind==="validation")invalid();throw error;}
  }
  await assertNoLegacyConflict(db,row.opId);
  await retryStop(db,r); // a recorded local stop remains valid historical evidence after ACK
  await dispatchRead(db,r);
  return Object.freeze({evidence:Object.freeze(v as unknown as ScopedDraftOutcomeEvidence),versionToken:await hash(key,saved)});
}

/** A receipt may arrive after the chapter retired while its operation was
 * in-flight. Verify the actual committed source and pairing, not current
 * chapter visibility, to record that exact receipt without creating a draft.
 * This does not authorize starting a new send to a retired chapter. */
type DeliveryUse<T>=(db:SQLiteDatabase,scope:DeliveryScope,identity:ScopedNovelDraftIdentity,context:NovelMirrorReadContext)=>Promise<T>;
// Requires the caller's existing local connection FIFO; never calls network.
async function deliveryTransaction<T>(basis:ReturnType<typeof capture>,write:boolean,use:DeliveryUse<T>):Promise<T>{
  lease(basis.signal);const connection=await loadConnection();lease(basis.signal);
  return withLocalNovelConnection(async db=>{
    await db.execAsync(write?"BEGIN IMMEDIATE":"BEGIN");
    try{
      const context=await resolveNovelMirrorSourceContextInTransaction(db,basis.signal,connection);
      lease(basis.signal);
      if(!context || context.source!=="mirror"||context.destination!==basis.destination||context.pairingId!==basis.pairingId)conflict();
      const identity:ScopedNovelDraftIdentity=Object.freeze({source:Object.freeze({kind:"mirror",destination:basis.destination}),projectId:basis.projectId,chapterId:basis.chapterId});
      const scope=scopeFor(identity,context);
      const result=await use(db,scope,identity,context);
      lease(basis.signal);await db.execAsync("COMMIT");return result;
    }catch(error){try{await db.execAsync("ROLLBACK");}catch{/* preserve original error */}throw error;}
  },"草稿");
}
async function withDeliveryLease<T>(basis:ReturnType<typeof capture>,write:boolean,use:DeliveryUse<T>):Promise<T>{
  lease(basis.signal);
  return withLocalConnectionQueue(()=>deliveryTransaction(basis,write,use));
}

interface ExplicitScopedDraftConsent {
  readonly opId:string; readonly sentAt:number;
  /** An already recorded conflict is only superseded by an explicit new
   * submit after the user saw its exact evidence; the old conflict survives. */
  readonly retryConflict?:Readonly<{opId:string; outcomeVersionToken:string}>;
  readonly review?:ScopedDraftReviewSelection;
}

/** Only an explicit source-specific saved draft and receipt may authorize a
 * frozen queue insertion. No legacy rows are merged, deleted or reassigned.
 * Not connected to production scheduling; future builder must partition v2. */
export async function enqueueScopedDraftDelivery(expectedDraft:ScopedNovelDraftSnapshot,
  expectedReceipt:ScopedDraftReceiptSnapshot,explicit:ExplicitScopedDraftConsent):Promise<ScopedDraftReceiptSnapshot> {
  const frozenDraft=Object.freeze({...expectedDraft,source:Object.freeze({...expectedDraft.source})});
  const frozenReceipt=Object.freeze({...expectedReceipt,receipt:expectedReceipt.receipt?Object.freeze({...expectedReceipt.receipt}):null});
  const draftBasis=captureScopedDraftExpectation(frozenDraft),basis=capture(frozenReceipt);
  const selected=explicit.review;
  const intent=Object.freeze({...explicit,retryConflict:explicit.retryConflict?Object.freeze({...explicit.retryConflict}):undefined,
    review:selected?Object.freeze({scope:Object.freeze({...selected.scope,snapshot:Object.freeze({...selected.scope.snapshot})}),issueIds:Object.freeze([...selected.issueIds])}):undefined});
  if(!id(intent.opId)||!time(intent.sentAt)||draftBasis.signal!==basis.signal)conflict();
  return withScopedDraft(draftBasis.projectId,draftBasis.chapterId,basis.signal,true,async(db,identity,context,key)=>{
    const scope=scopeFor(identity,context);
    if(!same(scope,basis)||!await readToken())conflict();
    const current=await receiptSlot(db,scope);
    // A lost local commit response may be retried with the same operation ID
    // and exact previously confirmed revision, never create a second row.
    if(current.receipt?.opId===intent.opId){
      const r=current.receipt;
      if(r.draftVersionToken!==draftBasis.versionToken||r.sentAt!==intent.sentAt ||
         key!==draftBasis.key || context.pairingId!==draftBasis.pairingId) conflict();
      const consent=await consentFor(db,r);
      const requested=await freezeReviewSelection(db,scope,basis.signal,intent.review,false);
      if(JSON.stringify(requested??null)!==JSON.stringify(consent.reviewProof??null))conflict();
      let stop:RetryStopEvidence|null=null;
      if(r.status==="queued")stop=await queuedRetryState(db,current,consent);
      else{await confirmedOutcome(db,r);stop=await retryStop(db,r);}
      // An exact local lost-commit retry may read back a held consent, never
      // change it into a newly sendable operation.
      return snapshot(scope,basis.signal,current,stop,await dispatchRead(db,r));
    }
    const prior=await verify(db,scope,basis);
    if(prior.receipt?.status==="conflict"){
      const evidence=await confirmedOutcome(db,prior.receipt);
      if(intent.retryConflict?.opId!==prior.receipt.opId||intent.retryConflict.outcomeVersionToken!==evidence.versionToken) conflict();
    }else{
      if(intent.retryConflict)conflict();
      if(prior.receipt?.status==="delivered")await confirmedOutcome(db,prior.receipt);
    }
    if(await raw(db,scopedDraftOutcomeKey(intent.opId))!==null)conflict();
    await assertNoLegacyConflict(db,intent.opId);
    const prepared=await prepareScopedDraftDeliveryInTransaction(db,identity,context,key,frozenDraft,frozenReceipt,intent);
    const row=prepared.row;
    const created=await db.runAsync("INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at) VALUES(?,?,?,?,?,?)",
      [row.opId,row.entity,row.targetId,row.baseRev,row.payload,row.createdAt]);
    if(created.changes!==1)conflict();
    return prepared.recordQueued();
  });
}

/** Candidate construction re-verifies explicit consent and exact pending row.
 * The wire op is the frozen saved revision, not the currently edited draft. */
export async function readScopedDraftTransport(expected:ScopedDraftReceiptSnapshot):Promise<ScopedDraftTransportCandidate> {
  const basis=capture(expected);
  const result=await withScopedDraft(basis.projectId,basis.chapterId,basis.signal,false,async(db,identity,context)=>{
    const scope=scopeFor(identity,context),slot=await verify(db,scope,basis);
    if(!slot.receipt||slot.receipt.status!=="queued"||!await readToken())conflict();
    if(!await db.getFirstAsync("SELECT id FROM novel_projects WHERE id=? AND status='active' AND deleted_at IS NULL",[scope.projectId]))conflict();
    const consent=await consentFor(db,slot.receipt),stop=await queuedRetryState(db,slot,consent);
    if(stop)throw new AppError("validation","已停止本机重试；在途结果仍可能到达，原稿已保留");
    if(await dispatchRead(db,slot.receipt))throw new AppError("validation","已有本机派送记录，发送结果未确认，不自动重新提交");
    const row=rowFor(consent);
    return Object.freeze({row,op:opFor(row),receipt:snapshot(scope,basis.signal,slot)});
  });
  lease(basis.signal);return result;
}

/** Stop only future retries of the exact already frozen local operation.
 * This cannot cancel packets already in flight or undo a desktop inbox entry.
 * The original consent, receipt, draft, and all historical evidence remain. */
// An exact stop request queued while a claim is committing can still prevent
// local invocation if it arrives before the synchronous first fetch call.
const pendingStops=new Map<string,number>();
function stopIntentKey(basis:ReturnType<typeof capture>):string{
  return JSON.stringify([basis.destination,basis.pairingId,basis.projectId,basis.chapterId,basis.token]);
}
export async function stopScopedDraftRetry(expected:ScopedDraftReceiptSnapshot,stoppedAt=Date.now()):Promise<ScopedDraftReceiptSnapshot>{
  const basis=capture(expected);lease(basis.signal);if(!time(stoppedAt)||!basis.token)conflict();
  const intentKey=stopIntentKey(basis);pendingStops.set(intentKey,(pendingStops.get(intentKey)??0)+1);
  try{return await withDeliveryLease(basis,true,async(db,scope)=>{
    const slot=await verify(db,scope,basis),r=slot.receipt;
    if(!r||r.status!=="queued"||!slot.token)conflict();
    const consent=await consentFor(db,r),priorStop=await queuedRetryState(db,slot,consent);
    const dispatch=await dispatchRead(db,r);
    if(priorStop)return snapshot(scope,basis.signal,slot,priorStop,dispatch);
    // Our own generated receipt uses canonical order and exact bytes; keep
    // that version proof verifiable even after a later terminal transition.
    if(slot.token!==await hash(scopedDraftReceiptKey(r),JSON.stringify(r)))invalid();
    const row=rowFor(consent),stop:RetryStopEvidence={...scope,version:2,opId:r.opId,draftVersionToken:r.draftVersionToken,
      consentToken:r.consentToken,receiptVersionToken:slot.token,stoppedAt};
    const changed=await db.runAsync(
      "UPDATE outbox SET state='held' WHERE op_id=? AND entity=? AND target_id=? AND base_rev=? AND payload=? AND created_at=? AND state IN ('pending','failed')",
      [row.opId,row.entity,row.targetId,row.baseRev,row.payload,row.createdAt]);
    if(changed.changes!==1||!await compareAndSwapNovelLocalRaw(db,scopedDraftStopKey(row.opId),null,JSON.stringify(stop)))conflict();
    return snapshot(scope,basis.signal,slot,stop,dispatch);
  });}finally{
    const count=(pendingStops.get(intentKey)??1)-1;if(count)pendingStops.set(intentKey,count);else pendingStops.delete(intentKey);
  }
}
export interface ScopedDraftDispatchIntent {readonly claimId:string;readonly claimedAt:number}
export interface ScopedDraftStartedDispatch {
  readonly candidate:ScopedDraftTransportCandidate;readonly claimId:string;readonly claimVersionToken:string;
  /** Current-process observation ONLY. A client call is not a remote receipt. */
  readonly invoked:boolean;readonly invocationRecorded:boolean;readonly response:Promise<unknown>;
}
type DispatchIdentity=Pick<ScopedDraftStartedDispatch,"claimId"|"claimVersionToken">;
function assertDispatchIdentity(actual:DispatchRead|null,expected?:DispatchIdentity){
  if(actual?(!expected||actual.claim.claimId!==expected.claimId||actual.versionToken!==expected.claimVersionToken):!!expected)conflict();
}
function noDispatch():never{throw new AppError("validation","已有派送或停止记录，未知结果保留，不重新发送");}
/** Final isolated one-shot handoff. invokeOnce MUST be an immediate
 * synchronous call into the authenticated single-attempt client; it may not
 * defer the actual first fetch or internally retry. The DB transaction is
 * already committed when it runs. The local FIFO never awaits its response.
 * A crash after claiming but before observing invocation remains unknown. */
export async function claimAndStartScopedDraftDispatch(candidate:ScopedDraftTransportCandidate,intent:ScopedDraftDispatchIntent,
  invokeOnce:(op:Readonly<Op>)=>Promise<unknown>):Promise<ScopedDraftStartedDispatch>{
  const basis=capture(candidate.receipt),claimId=intent.claimId,claimedAt=intent.claimedAt;
  const selectedRow=Object.freeze({...candidate.row}),selectedOp=JSON.stringify(candidate.op);
  if(!id(claimId)||!time(claimedAt)||!basis.token||candidate.receipt.retryState!=="sendable"||typeof invokeOnce!=="function")conflict();
  lease(basis.signal);
  const intentKey=stopIntentKey(basis);
  return withLocalConnectionQueue(async()=>{
    const frozen=await deliveryTransaction(basis,true,async(db,scope)=>{
      await assertScopedNovelChapterVisible(db,scope.projectId,scope.chapterId);
      if(!await readToken()||!await db.getFirstAsync("SELECT id FROM novel_projects WHERE id=? AND status='active' AND deleted_at IS NULL",[scope.projectId]))conflict();
      const slot=await verify(db,scope,basis),r=slot.receipt;
      if(!r||r.status!=="queued"||!slot.token)conflict();
      const consent=await consentFor(db,r),row=rowFor(consent);
      if(!sameRow(row,selectedRow)||JSON.stringify(opFor(row))!==selectedOp)conflict();
      if(await queuedRetryState(db,slot,consent)||await dispatchRead(db,r)||pendingStops.has(intentKey))noDispatch();
      if(slot.token!==await hash(scopedDraftReceiptKey(r),JSON.stringify(r)))invalid();
      const claim:DispatchClaimEvidence={...scope,version:2,opId:r.opId,draftVersionToken:r.draftVersionToken,consentToken:r.consentToken,
        receiptVersionToken:slot.token,claimId,claimedAt};
      const key=scopedDraftDispatchKey(r.opId),value=JSON.stringify(claim),claimVersionToken=await hash(key,value);
      if(!await compareAndSwapNovelLocalRaw(db,key,null,value))conflict();
      return Object.freeze({candidate:Object.freeze({row,op:opFor(row),receipt:snapshot(scope,basis.signal,slot)}),claimVersionToken});
    });
    // Same FIFO, after durable local claim and closed transaction: no
    // intervening committed stop/connection write can slip in. A queued stop
    // or synchronously invalidated lease is checked immediately before call.
    let response:Promise<unknown>,invoked=false,invocationRecorded=false;
    try{
      lease(basis.signal);if(pendingStops.has(intentKey))noDispatch();
      const request=invokeOnce(frozen.candidate.op);
      if(!request||typeof request.then!=="function")invalid();
      response=request;invoked=true;
    }catch(error){response=Promise.reject(error);}
    // A very fast response rejection must not become unhandled while the
    // independent invocation observation is committed. The caller still
    // receives precisely the original fulfilled/rejected Promise.
    void response.catch(()=>undefined);
    if(invoked){
      try{
        await deliveryTransaction(basis,true,async(db,scope)=>{
          const slot=await verify(db,scope,basis),r=slot.receipt;if(!r)conflict();
          const claim=await dispatchRead(db,r);
          assertDispatchIdentity(claim,{claimId,claimVersionToken:frozen.claimVersionToken});
          const observedAt=Date.now();if(!time(observedAt))invalid();
          const value=JSON.stringify({version:2,opId:r.opId,claimId,claimVersionToken:frozen.claimVersionToken,observedAt});
          if(!await compareAndSwapNovelLocalRaw(db,scopedDraftInvokedKey(r.opId),null,value))conflict();
        });
        invocationRecorded=true;
      }catch{/* Claim remains durable/unknown; a real same-source ACK may still settle it. */}
    }
    return Object.freeze({...frozen,claimId,invoked,invocationRecorded,response});
  });
}

type ScopedDraftSettlement =
  | Readonly<{status:"unconfirmed"}>
  | Readonly<{status:"settled"; receipt:ScopedDraftReceiptSnapshot; outcome:ScopedDraftOutcomeRead}>;
/** Consume only the authoritative authenticated response for this specific
 * frozen operation. No response/ambiguous response can mutate receipt state.
 * Future engine must supply the result of sending candidate.op, never raw
 * user input or a different op's ACK/response. */
export async function settleScopedDraftDelivery(candidate:ScopedDraftTransportCandidate,response:unknown,dispatchIdentity?:DispatchIdentity):Promise<ScopedDraftSettlement> {
  if(!candidate?.receipt?.receipt) conflict();
  const basis=capture(candidate.receipt),sentRow=Object.freeze({...candidate.row}),
    claimed=dispatchIdentity?Object.freeze({...dispatchIdentity}):undefined;
  lease(basis.signal);
  const frozenOp=JSON.stringify(candidate.op),sentReceipt=Object.freeze({...candidate.receipt.receipt});
  if(sentReceipt.status!=="queued"||candidate.receipt.retryState!=="sendable"||candidate.op.op_id!==sentRow.opId||sentReceipt.opId!==sentRow.opId)conflict();
  // Capture the parsed response before waiting on any database queue.
  const parsed=parsePushResult(response,[candidate.op]);
  if(!parsed.ack.length&&!parsed.conflicts.length)return Object.freeze({status:"unconfirmed"});
  if(parsed.ack.length+parsed.conflicts.length!==1)conflict();
  const remote=parsed.conflicts[0]??null;
  if(remote ? remote.op_id!==sentRow.opId||remote.server_record!==null : parsed.ack[0]!==sentRow.opId)conflict();
  return withDeliveryLease(basis,true,async(db,scope,identity,context)=>{
    if(!await readToken())conflict();
    const slot=await receiptSlot(db,scope),r=slot.receipt;
    if(!r||r.opId!==sentRow.opId||r.draftVersionToken!==sentReceipt.draftVersionToken||r.consentToken!==sentReceipt.consentToken)conflict();
    const row=rowFor(await consentFor(db,r));
    if(!sameRow(row,sentRow)||JSON.stringify(opFor(row))!==frozenOp)conflict();
    const dispatch=await dispatchRead(db,r);
    // Once a real handoff has claimed the op, a plain cached plan is no
    // longer a valid settlement identity.
    assertDispatchIdentity(dispatch,claimed);
    const status=remote?"conflict" as const:"delivered" as const;
    const terminal:ScopedDraftOutcomeEvidence={...scope,version:2,opId:r.opId,draftVersionToken:r.draftVersionToken,consentToken:r.consentToken,status,conflict:remote};
    if(r.status!=="queued"){
      const outcome=await confirmedOutcome(db,r);
      if(r.status!==status||JSON.stringify(outcome.evidence)!==JSON.stringify(terminal))conflict();
      // Lost commit response: exact terminal replay is read-back, not a
      // second queue mutation. Opposite outcome remains a conflict.
      return Object.freeze({status:"settled" as const,receipt:snapshot(scope,basis.signal,slot,await retryStop(db,r),dispatch),outcome});
    }
    if(slot.token!==basis.token)conflict();
    const stop=await queuedRetryState(db,slot,await consentFor(db,r));
    // A valid response for the EXACT already-sent candidate still establishes
    // its outcome after local stop, never authorizes scheduling another send.
    if(stop&&stop.receiptVersionToken!==basis.token)conflict();
    const updated=await settleScopedDraftReceiptInTransaction(db,identity,context,snapshot(scope,basis.signal,slot),{opId:row.opId,status});
    const key=scopedDraftOutcomeKey(row.opId),value=JSON.stringify(terminal);
    if(!await compareAndSwapNovelLocalRaw(db,key,null,value))conflict();
    const condition="op_id=? AND entity=? AND target_id=? AND base_rev=? AND payload=? AND created_at=? AND "+
      (stop?"state='held'":"state IN ('pending','failed')");
    const args=[row.opId,row.entity,row.targetId,row.baseRev,row.payload,row.createdAt];
    const affected=await db.runAsync(status==="delivered"?"DELETE FROM outbox WHERE "+condition:"UPDATE outbox SET state='conflict' WHERE "+condition,args);
    if(affected.changes!==1)conflict();
    const outcome=await confirmedOutcome(db,updated.receipt!);
    return Object.freeze({status:"settled" as const,receipt:updated,outcome});
  });
}

/** Independent real-client result path: the caller may not substitute a
 * response from a different operation or cache plan. The underlying fixture
 * settler still supports unclaimed synthetic contract tests only. */
export async function settleScopedDraftDispatch(started:ScopedDraftStartedDispatch):Promise<ScopedDraftSettlement>{
  if(!started?.invoked)throw new AppError("validation","未确认调用客户端，派送结果保留未知，不自动重发");
  const response=await started.response;
  return settleScopedDraftDelivery(started.candidate,response,{claimId:started.claimId,claimVersionToken:started.claimVersionToken});
}

/** Explicit same-source result read-back, including retired current-mirror
 * chapters. Missing evidence in a trial/legacy record is never a result. */
export async function readScopedDraftDeliveryOutcome(expected:ScopedDraftReceiptSnapshot):Promise<ScopedDraftOutcomeRead | null> {
  const basis=capture(expected);
  const outcome=await withDeliveryLease(basis,false,async(db,scope)=>{
    const slot=await verify(db,scope,basis);
    if(!slot.receipt)return null;
    if(slot.receipt.status==="queued"){
      await queuedRetryState(db,slot,await consentFor(db,slot.receipt));await dispatchRead(db,slot.receipt);return null;
    }
    return confirmedOutcome(db,slot.receipt);
  });
  lease(basis.signal);return outcome;
}

/** Private operation archive. Unlike the current-chapter receipt, each immutable
 * consent is a separate historical record even after the latest receipt slot
 * is replaced. Selection authority here is read/export only and is never a
 * ScopedDraftReceiptSnapshot or a transport candidate. */
export type ScopedDraftArchiveStatus="confirmed-delivered"|"confirmed-conflict"|"awaiting-confirmation"|"held-awaiting-confirmation"|"unverified";
export interface ScopedDraftDeliveryArchiveEntry extends DeliveryScope {
  readonly opId:string;readonly draftVersionToken:string;readonly sentAt:number;readonly title:string;
  readonly status:ScopedDraftArchiveStatus;readonly stoppedAt?:number;
  /** Unreadable proof is not the same as no proof. These describe local
   * evidence, never assert that no packet was sent or no stop was requested. */
  readonly stopEvidenceState:"not-recorded"|"verified"|"unverified";
  readonly outcomeEvidenceState:"not-recorded"|"verified"|"unverified";
  readonly dispatchState:ScopedDraftDispatchState|"unverified";readonly claimedAt?:number;readonly invokeObservedAt?:number;
  /** Latest pointer of this ORIGINAL pairing scope, never current authorization. */
  readonly latestReceipt:boolean;readonly versionToken:string;
}
export interface ScopedDraftDeliveryArchiveCatalog {
  readonly entries:readonly ScopedDraftDeliveryArchiveEntry[];readonly unreadableCount:number;
  /** Receipt/outcome rows with no exact canonical consent, or unreadable
   * pointers or stop proofs. These are retained, not assigned to any operation or project. */
  readonly orphanEvidenceCount:number;
  readonly sourceSignal:AbortSignal;readonly hasMore:boolean;readonly nextOffset:number|null;
}
export interface ScopedDraftDeliveryArchiveSelection extends DeliveryScope {
  readonly opId:string;readonly draftVersionToken:string;readonly versionToken:string;readonly sourceSignal:AbortSignal;
}
type ArchiveUnavailable=Readonly<{status:"missing"|"changed"|"unreadable"}>;
export type ScopedDraftDeliveryArchiveDetail=Readonly<{
  status:"ready";entry:ScopedDraftDeliveryArchiveEntry;
  /** Exact original immutable consent and related proof, with no editable or
   * sendable authority. An unverified state is not a confirmed outcome. */
  consentRaw:string;receiptRaw:string|null;outcomeRaw:string|null;stopRaw:string|null;dispatchRaw:string|null;invokedRaw:string|null;
  queueState:string|null;frozenContent:string;
}>|ArchiveUnavailable;
export type ScopedDraftDeliveryArchiveExport=Readonly<{
  status:"ready";entry:ScopedDraftDeliveryArchiveEntry;format:"text"|"json";text:string
}>|ArchiveUnavailable;

function operationKeyId(prefix:string,key:string):string|null {
  if(typeof key!=="string"||!key.startsWith(prefix))return null;
  try{const parsed:unknown=JSON.parse(key.slice(prefix.length));
    return id(parsed)&&prefix+JSON.stringify(parsed)===key?parsed:null;
  }catch{return null;}
}
async function archiveConsent(db:SQLiteDatabase,key:string,saved:string):Promise<{receipt:ScopedDraftReceipt;consent:FrozenConsent}> {
  const opId=operationKeyId(SCOPED_DRAFT_CONSENT_PREFIX,key);if(!opId)invalid();
  const v=await object(db,saved);
  const keys=[...scopeFields,"opId","draftVersionToken","sentAt","payload"];
  if((!exact(v,keys)&&!exact(v,[...keys,"reviewProof"]))||v.opId!==opId||!token(v.draftVersionToken)||!time(v.sentAt))invalid();
  const scope=checked(parseScope(v));
  const receipt:ScopedDraftReceipt={...scope,opId,draftVersionToken:v.draftVersionToken,consentToken:await hash(key,saved),sentAt:v.sentAt,status:"queued"};
  // Reuse the strict actual frozen protocol and source proof, not title/content
  // parsed from an arbitrary queue envelope.
  return {receipt,consent:await consentFor(db,receipt)};
}
function sameReceiptConsent(a:ScopedDraftReceipt,b:ScopedDraftReceipt):boolean {
  return same(a,b)&&a.opId===b.opId&&a.draftVersionToken===b.draftVersionToken&&a.consentToken===b.consentToken&&a.sentAt===b.sentAt;
}
async function archiveOperation(db:SQLiteDatabase,key:string,saved:string):Promise<Extract<ScopedDraftDeliveryArchiveDetail,{status:"ready"}>> {
  const {receipt,consent}=await archiveConsent(db,key,saved),row=rowFor(consent);
  const receiptKey=scopedDraftReceiptKey(receipt),receiptRaw=await raw(db,receiptKey),outcomeRaw=await raw(db,scopedDraftOutcomeKey(row.opId)),
    stopRaw=await raw(db,scopedDraftStopKey(row.opId)),dispatchRaw=await raw(db,scopedDraftDispatchKey(row.opId)),
    invokedRaw=await raw(db,scopedDraftInvokedKey(row.opId));
  const queued=await db.getFirstAsync<{entity:string;target_id:string;base_rev:number;payload:string;created_at:number;state:string}>(
    "SELECT entity,target_id,base_rev,payload,created_at,state FROM outbox WHERE op_id=?",[row.opId]);
  const legacyConflict=!!await db.getFirstAsync("SELECT op_id FROM sync_conflicts WHERE op_id=?",[row.opId]);
  const exactQueue=!!(queued&&queued.entity===row.entity&&queued.target_id===row.targetId&&queued.base_rev===row.baseRev&&
    queued.payload===row.payload&&queued.created_at===row.createdAt);
  // A bare consent claims a source in its JSON. Require another exact
  // persisted record (receipt, outcome, or physically bound queue row) before
  // attributing it to any historical project. Unknown bytes remain on disk.
  let identityVerified=exactQueue,latestReceipt=false,pointerProof:string|null=receiptRaw,
    ownReceiptRaw:string|null=null,ownOutcomeRaw:string|null=null,ownStopRaw:string|null=null,
    ownDispatchRaw:string|null=null,ownInvokedRaw:string|null=null,dispatch:DispatchRead|null=null,
    stop:RetryStopEvidence|null=null,status:ScopedDraftArchiveStatus="unverified",latestStatus:ScopedDeliveryStatus|null=null;
  try{
    const pointer=(await receiptSlot(db,receipt)).receipt;
    if(pointer?.opId===row.opId){
      if(!sameReceiptConsent(pointer,receipt))invalid();
      identityVerified=true;latestReceipt=true;ownReceiptRaw=receiptRaw;latestStatus=pointer.status;
    }else if(pointer){ // the exact operation was superseded; never expose the new pointer
      if(pointer.sentAt<=receipt.sentAt)invalid();
      pointerProof="superseded";
    }
    stop=await retryStop(db,receipt);
    if(stop)ownStopRaw=stopRaw;
    dispatch=await dispatchRead(db,receipt);
    if(dispatch){ownDispatchRaw=dispatchRaw;ownInvokedRaw=invokedRaw;}
    if(outcomeRaw!==null){
      const outcome=await object(db,outcomeRaw);
      if(outcome.status!=="delivered"&&outcome.status!=="conflict")invalid();
      if(latestReceipt&&pointer?.status!==outcome.status)invalid();
      await confirmedOutcome(db,{...receipt,status:outcome.status});
      identityVerified=true;ownOutcomeRaw=outcomeRaw;
      status=outcome.status==="delivered"?"confirmed-delivered":"confirmed-conflict";
    }else if(latestReceipt&&pointer?.status==="queued"&&!legacyConflict){
      await exactRow(db,row,stop?["held"]:["pending","failed","held"]);
      status=queued?.state==="held"?"held-awaiting-confirmation":"awaiting-confirmation";
    }
  }catch(error){
    // SQLite/driver/lease errors are not corrupt evidence. Preserve the
    // distinction rather than reporting an apparently successful archive read.
    if(!(error instanceof AppError)||!(error.kind==="storage"||error.kind==="conflict"))throw error;
  }
  if(!identityVerified)invalid();
  const patch=opFor(row).patch; // exact validated frozen payload
  const stopEvidenceState=stop?"verified":stopRaw!==null?"unverified":"not-recorded";
  const outcomeEvidenceState=ownOutcomeRaw!==null?"verified":
    outcomeRaw!==null||latestStatus==="delivered"||latestStatus==="conflict"||queued?.state==="conflict"?"unverified":"not-recorded";
  const dispatchState=dispatch?.state??(dispatchRaw!==null||invokedRaw!==null?"unverified":"unclaimed");
  const entry=Object.freeze({destination:receipt.destination,pairingId:receipt.pairingId,projectId:receipt.projectId,chapterId:receipt.chapterId,opId:receipt.opId,
    draftVersionToken:receipt.draftVersionToken,sentAt:receipt.sentAt,title:patch.title as string,status,latestReceipt,
    ...(stop?{stoppedAt:stop.stoppedAt}:{}),stopEvidenceState,outcomeEvidenceState,dispatchState,
    ...(dispatch?{claimedAt:dispatch.claim.claimedAt,...(dispatch.invokeObservedAt!==undefined?{invokeObservedAt:dispatch.invokeObservedAt}:{})}:{}),
    versionToken:await hash(key,JSON.stringify([saved,pointerProof,outcomeRaw,stopRaw,dispatchRaw,invokedRaw,queued,legacyConflict]))});
  const queueState=exactQueue?queued!.state:null;
  return Object.freeze({status:"ready",entry,consentRaw:saved,receiptRaw:ownReceiptRaw,outcomeRaw:ownOutcomeRaw,stopRaw:ownStopRaw,
    dispatchRaw:ownDispatchRaw,invokedRaw:ownInvokedRaw,queueState,frozenContent:patch.content as string});
}

/** Count orphaned evidence separately from validated ledger records. Never
 * infer ownership by a title or the replacement mirror. Metadata only. */
async function countOrphanArchiveEvidence(db:SQLiteDatabase):Promise<number> {
  const rows=await db.getAllAsync<{key:string;value:string}>(
    "SELECT key,value FROM kv WHERE substr(key,1,?)=? OR substr(key,1,?)=? OR substr(key,1,?)=? OR substr(key,1,?)=? OR substr(key,1,?)=?",
    [SCOPED_DRAFT_RECEIPT_PREFIX.length,SCOPED_DRAFT_RECEIPT_PREFIX,SCOPED_DRAFT_OUTCOME_PREFIX.length,SCOPED_DRAFT_OUTCOME_PREFIX,
      SCOPED_DRAFT_STOP_PREFIX.length,SCOPED_DRAFT_STOP_PREFIX,SCOPED_DRAFT_DISPATCH_PREFIX.length,SCOPED_DRAFT_DISPATCH_PREFIX,
      SCOPED_DRAFT_INVOKED_PREFIX.length,SCOPED_DRAFT_INVOKED_PREFIX]);
  let missing=0;
  for(const row of rows){
    try{
      const record=await object(db,row.value),opId=record.opId;
      if(!id(opId))invalid();
      const key=row.key.startsWith(SCOPED_DRAFT_RECEIPT_PREFIX)?scopedDraftReceiptKey(checked(parseScope(record))):
        row.key.startsWith(SCOPED_DRAFT_STOP_PREFIX)?scopedDraftStopKey(opId):
        row.key.startsWith(SCOPED_DRAFT_DISPATCH_PREFIX)?scopedDraftDispatchKey(opId):
        row.key.startsWith(SCOPED_DRAFT_INVOKED_PREFIX)?scopedDraftInvokedKey(opId):scopedDraftOutcomeKey(opId);
      if(key!==row.key||!await db.getFirstAsync("SELECT 1 FROM kv WHERE key=?",[scopedDraftConsentKey(opId)]))invalid();
    }catch(error){if(error instanceof AppError&&(error.kind==="storage"||error.kind==="conflict"))missing++;else throw error;}
  }
  return missing;
}
export async function listScopedDraftDeliveryArchive(limit=20,offset=0,signal=connectionSignal()):Promise<ScopedDraftDeliveryArchiveCatalog> {
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||offset>Number.MAX_SAFE_INTEGER-limit)
    throw new AppError("validation","草稿发送历史分页无效");
  return readDraftRecoverySnapshot(signal,async db=>{
    const rows=await db.getAllAsync<{key:string;value:string}>(`SELECT key,value FROM kv WHERE substr(key,1,?)=?
      ORDER BY CASE WHEN json_valid(value) THEN CASE WHEN json_type(value,'$.sentAt')='integer' THEN json_extract(value,'$.sentAt') END END DESC,key ASC LIMIT ? OFFSET ?`,
      [SCOPED_DRAFT_CONSENT_PREFIX.length,SCOPED_DRAFT_CONSENT_PREFIX,limit+1,offset]);
    const entries:ScopedDraftDeliveryArchiveEntry[]=[];
    let unreadableCount=0;
    for(const row of rows.slice(0,limit)){
      lease(signal);
      try{entries.push((await archiveOperation(db,row.key,row.value)).entry);}
      catch(error){if(error instanceof AppError&&(error.kind==="storage"||error.kind==="conflict"))unreadableCount++;else throw error;}
    }
    return Object.freeze({entries:Object.freeze(entries),unreadableCount,orphanEvidenceCount:await countOrphanArchiveEvidence(db),sourceSignal:signal,
      hasMore:rows.length>limit,nextOffset:rows.length>limit?offset+limit:null});
  });
}
export async function readScopedDraftDeliveryArchive(selection:ScopedDraftDeliveryArchiveSelection):Promise<ScopedDraftDeliveryArchiveDetail> {
  const signal=selection.sourceSignal;lease(signal);checked(selection);
  if(!id(selection.opId)||!token(selection.draftVersionToken)||!token(selection.versionToken))conflict();
  // Capture the explicit immutable selection before yielding; the caller cannot
  // replace scope/id/token during the async read.
  const chosen=Object.freeze({...selection});
  const read=async(db:SQLiteDatabase):Promise<ScopedDraftDeliveryArchiveDetail>=>{
    const key=scopedDraftConsentKey(chosen.opId),saved=await raw(db,key);
    if(saved===null)return {status:"missing"};
    try{
      const detail=await archiveOperation(db,key,saved);
      if(!same(chosen,detail.entry)||detail.entry.draftVersionToken!==chosen.draftVersionToken||detail.entry.versionToken!==chosen.versionToken)
        return {status:"changed"};
      return detail;
    }catch(error){if(error instanceof AppError&&(error.kind==="storage"||error.kind==="conflict"))return {status:"unreadable"};throw error;}
  };
  const first=await readDraftRecoverySnapshot(signal,read);
  if(first.status!=="ready")return first;
  // Independent second read detects a committed history/queue change while
  // the first connection finishes, just as the other local recovery domains.
  return readDraftRecoverySnapshot(signal,read);
}
/** Read-only exact export prepared from the selected original consent, never
 * from the currently editable manuscript or currently paired desktop. */
export async function prepareScopedDraftDeliveryArchiveExport(selection:ScopedDraftDeliveryArchiveSelection,format:"text"|"json"):Promise<ScopedDraftDeliveryArchiveExport> {
  if(format!=="text"&&format!=="json")throw new AppError("validation","草稿发送历史导出格式无效");
  const selected=await readScopedDraftDeliveryArchive(selection);lease(selection.sourceSignal);
  if(selected.status!=="ready")return selected;
  const {entry,consentRaw,receiptRaw,outcomeRaw,stopRaw,dispatchRaw,invokedRaw,queueState,frozenContent}=selected;
  const text=format==="text"?frozenContent:JSON.stringify({format:"taskdock.local-novel-draft-delivery.v2",entry,
    consentRaw,receiptRaw,outcomeRaw,stopRaw,dispatchRaw,invokedRaw,queueState,readOnly:true});
  return Object.freeze({status:"ready",entry,format,text});
}
