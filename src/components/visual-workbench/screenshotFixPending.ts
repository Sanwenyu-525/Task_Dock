// Screenshot -> Bug -> frozen screenshot link -> repair task intent.
// Metadata only, no dispatch, no image or draft text. The backend remains the
// authority for operation replay; this local CAS does not claim cross-WebView atomicity.
export interface ScreenshotFixSource {
  workspaceProjectId:string; documentId:string; planningProjectId:string;
  documentRevision:number; version:number; assetId:string; assetSha256:string;
}
export interface ScreenshotBugIntent {clientRequestId:string;inputDigest:string}
export interface ScreenshotBugReceipt {issueId:string;revision:number}
export interface ScreenshotFixProof {
  kind:"screenshotFix"; documentId:string; linkId:string; documentRevision:number;
  versionId:string; version:number; snapshotSha256:string; assetId:string; assetSha256:string;
}
export interface ScreenshotFixRequest {
  planId:string; issueId:string; expectedRevision:number; operationId:string; operation:ScreenshotFixProof;
}
export interface ScreenshotFixDispatch {workspaceProjectId:string;request:ScreenshotFixRequest}
export interface ScreenshotFixResult {
  taskId:string; linkId:string; screenshotLinkId:string; taskReused:boolean; replayed:boolean; imageVerified:boolean;
}
type Base={source:ScreenshotFixSource;bug:ScreenshotBugIntent};
type IssueKnown=Base&{phase:"issue_known";issue:ScreenshotBugReceipt};
type LinkKnown=Base&{phase:"link_known";issue:ScreenshotBugReceipt;screenshotLinkId:string};
type FixPending=Base&{phase:"fix_pending";issue:ScreenshotBugReceipt;screenshotLinkId:string;dispatch:ScreenshotFixDispatch;localDigest:string};
type Completed=Base&{phase:"committed";issue:ScreenshotBugReceipt;screenshotLinkId:string;dispatch:ScreenshotFixDispatch;localDigest:string;receipt:ScreenshotFixResult};
export type ScreenshotFixRecord=(Base&{phase:"bug_pending"})|IssueKnown|LinkKnown|FixPending|Completed;
type Journal={schemaVersion:1;active:ScreenshotFixRecord;completed:Completed[]};
export type ScreenshotFixRead={status:"absent";raw:null}|{status:"unavailable"}|{status:"ready";raw:string;journal:Readonly<Journal>};
type Store=Pick<Storage,"getItem"|"setItem">;
const MAX_COMPLETED=100;

export const screenshotFixPendingKey=(workspaceProjectId:string,documentId:string)=>
  "visual.screenshotFix.pending.v1."+JSON.stringify([workspaceProjectId,documentId]);
const text=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=200&&v===v.trim();
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const sha=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v);
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)&&v!=="00000000-0000-0000-0000-000000000000";
const bool=(v:unknown):v is boolean=>typeof v==="boolean";
function record(v:unknown,keys:readonly string[]):v is Record<string,unknown>{
  return !!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
}
function validSource(value:unknown,root:string,doc:string):value is ScreenshotFixSource{
  return record(value,["workspaceProjectId","documentId","planningProjectId","documentRevision","version","assetId","assetSha256"])
    &&text(root)&&text(doc)&&value.workspaceProjectId===root&&value.documentId===doc&&text(value.planningProjectId)
    &&integer(value.documentRevision)&&integer(value.version)&&text(value.assetId)&&value.assetId.startsWith("va_")&&sha(value.assetSha256);
}
function validBug(value:unknown):value is ScreenshotBugIntent{
  return record(value,["clientRequestId","inputDigest"])&&text(value.clientRequestId)&&sha(value.inputDigest);
}
function validIssue(value:unknown):value is ScreenshotBugReceipt{
  return record(value,["issueId","revision"])&&text(value.issueId)&&integer(value.revision);
}
function validDispatch(value:unknown,source:ScreenshotFixSource,issue:ScreenshotBugReceipt,link:string):value is ScreenshotFixDispatch{
  if(!record(value,["workspaceProjectId","request"])||value.workspaceProjectId!==source.workspaceProjectId)return false;
  const q=value.request;
  if(!record(q,["planId","issueId","expectedRevision","operationId","operation"])||q.planId!==source.planningProjectId||
    q.issueId!==issue.issueId||q.expectedRevision!==issue.revision||!uuid(q.operationId))return false;
  const op=q.operation;
  return record(op,["kind","documentId","linkId","documentRevision","versionId","version","snapshotSha256","assetId","assetSha256"])
    &&op.kind==="screenshotFix"&&op.documentId===source.documentId&&op.linkId===link&&op.documentRevision===source.documentRevision
    &&text(op.versionId)&&op.version===source.version&&sha(op.snapshotSha256)&&op.assetId===source.assetId&&op.assetSha256===source.assetSha256;
}
function validResult(value:unknown,link:string):value is ScreenshotFixResult{
  return record(value,["taskId","linkId","screenshotLinkId","taskReused","replayed","imageVerified"])
    &&text(value.taskId)&&text(value.linkId)&&value.linkId!==link&&value.screenshotLinkId===link
    &&bool(value.taskReused)&&bool(value.replayed)&&bool(value.imageVerified)
    &&(value.replayed?!value.imageVerified:value.imageVerified);
}
function validRecord(value:unknown,root:string,doc:string):value is ScreenshotFixRecord{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const v=value as Record<string,unknown>;
  const common=["phase","source","bug"];
  if(!validSource(v.source,root,doc)||!validBug(v.bug))return false;
  if(v.phase==="bug_pending")return record(v,common);
  if(!validIssue(v.issue))return false;
  if(v.phase==="issue_known")return record(v,[...common,"issue"]);
  if(!text(v.screenshotLinkId))return false;
  if(v.phase==="link_known")return record(v,[...common,"issue","screenshotLinkId"]);
  if(!validDispatch(v.dispatch,v.source,v.issue,v.screenshotLinkId)||!sha(v.localDigest))return false;
  const frozen=[...common,"issue","screenshotLinkId","dispatch","localDigest"];
  if(v.phase==="fix_pending")return record(v,frozen);
  return v.phase==="committed"&&record(v,[...frozen,"receipt"])&&validResult(v.receipt,v.screenshotLinkId);
}
function validJournal(value:unknown,root:string,doc:string):value is Journal{
  if(!record(value,["schemaVersion","active","completed"])||value.schemaVersion!==1||!validRecord(value.active,root,doc)
    ||!Array.isArray(value.completed)||value.completed.length>MAX_COMPLETED)return false;
  const revisions=new Set([value.active.source.documentRevision]);
  const requests=new Set([value.active.bug.clientRequestId]);
  const operations=new Set("dispatch" in value.active?[value.active.dispatch.request.operationId]:[]);
  const issues=new Set("issue" in value.active?[value.active.issue.issueId]:[]);
  const links=new Set("screenshotLinkId" in value.active?[value.active.screenshotLinkId]:[]);
  for(const old of value.completed){
    if(!validRecord(old,root,doc)||old.phase!=="committed"||revisions.has(old.source.documentRevision)||
       old.source.documentRevision>=value.active.source.documentRevision||requests.has(old.bug.clientRequestId)||
       operations.has(old.dispatch.request.operationId)||issues.has(old.issue.issueId)||links.has(old.screenshotLinkId))return false;
    revisions.add(old.source.documentRevision);requests.add(old.bug.clientRequestId);operations.add(old.dispatch.request.operationId);
    issues.add(old.issue.issueId);links.add(old.screenshotLinkId);
  }
  return true;
}
function freeze<T>(v:T):T{
  if(v&&typeof v==="object"&&!Object.isFrozen(v)){Object.values(v).forEach(freeze);Object.freeze(v);}
  return v;
}
function getStore(storage?:Store):Store{return storage??globalThis.localStorage;}
export function readScreenshotFixPending(root:string,doc:string,storage?:Store):ScreenshotFixRead{
  try{
    if(!text(root)||!text(doc))return {status:"unavailable"};
    const raw=getStore(storage).getItem(screenshotFixPendingKey(root,doc));
    if(raw===null)return {status:"absent",raw:null};
    // Do not interpret malformed/unknown future records as no prior operation.
    const journal:unknown=JSON.parse(raw);
    if(!validJournal(journal,root,doc)||JSON.stringify(journal)!==raw)return {status:"unavailable"};
    return freeze({status:"ready",raw,journal});
  }catch{return {status:"unavailable"};}
}
type Basis=Exclude<ScreenshotFixRead,{status:"unavailable"}>;
function commit(root:string,doc:string,basis:Basis,journal:Journal,storage?:Store):ScreenshotFixRead{
  if(!validJournal(journal,root,doc))return {status:"unavailable"};
  try{
    const store=getStore(storage),key=screenshotFixPendingKey(root,doc);
    if(store.getItem(key)!==basis.raw)return {status:"unavailable"};
    const raw=JSON.stringify(journal);
    store.setItem(key,raw);
    // A failed/blocked store or competing value is never permission to dispatch.
    if(store.getItem(key)!==raw)return {status:"unavailable"};
    return freeze({status:"ready",raw,journal:JSON.parse(raw) as Journal});
  }catch{return {status:"unavailable"};}
}
function sameSource(a:ScreenshotFixSource,b:ScreenshotFixSource):boolean{
  return a.workspaceProjectId===b.workspaceProjectId&&a.documentId===b.documentId&&a.planningProjectId===b.planningProjectId
    &&a.documentRevision===b.documentRevision&&a.version===b.version&&a.assetId===b.assetId&&a.assetSha256===b.assetSha256;
}
export function isOriginalScreenshotFixScope(active:ScreenshotFixRecord,source:ScreenshotFixSource):boolean{
  return validSource(source,active.source.workspaceProjectId,active.source.documentId)&&sameSource(active.source,source);
}
function sameBug(a:ScreenshotBugIntent,b:ScreenshotBugIntent):boolean{
  return a.clientRequestId===b.clientRequestId&&a.inputDigest===b.inputDigest;
}
/** Called only by the user's explicit combined confirmation, after intake CAS
 * has saved the original draft and its request ID. Resume only exact intent. */
export function beginScreenshotFix(basis:ScreenshotFixRead,source:ScreenshotFixSource,bug:ScreenshotBugIntent,storage?:Store):ScreenshotFixRead{
  if(!source||!bug)return {status:"unavailable"};
  const {workspaceProjectId:root,documentId:doc}=source;
  if(basis.status==="unavailable"||!validSource(source,root,doc)||!validBug(bug))return {status:"unavailable"};
  let completed:Completed[]=[];
  if(basis.status==="ready"){
    const old=basis.journal.active;
    if(old.phase==="bug_pending"&&sameSource(old.source,source)&&sameBug(old.bug,bug)){
      // Reconfirm original unchanged intent, not any new create/write identity.
      return commit(root,doc,basis,{schemaVersion:1,active:old,completed:[...basis.journal.completed]},storage);
    }
    if(old.phase!=="committed"||source.documentRevision<=old.source.documentRevision||sameBug(old.bug,bug))return {status:"unavailable"};
    completed=[...basis.journal.completed,old];
    if(completed.length>MAX_COMPLETED)return {status:"unavailable"};
  }
  return commit(root,doc,basis,{schemaVersion:1,active:{phase:"bug_pending",source,bug},completed},storage);
}
function advance(basis:ScreenshotFixRead,next:ScreenshotFixRecord,storage?:Store):ScreenshotFixRead{
  if(basis.status!=="ready")return {status:"unavailable"};
  const old=basis.journal.active,{workspaceProjectId:root,documentId:doc}=old.source;
  if(!sameSource(old.source,next.source)||!sameBug(old.bug,next.bug))return {status:"unavailable"};
  return commit(root,doc,basis,{schemaVersion:1,active:next,completed:[...basis.journal.completed]},storage);
}
export function recordScreenshotFixIssue(basis:ScreenshotFixRead,issue:ScreenshotBugReceipt,storage?:Store):ScreenshotFixRead{
  if(basis.status!=="ready"||basis.journal.active.phase!=="bug_pending"||!validIssue(issue))return {status:"unavailable"};
  return advance(basis,{...basis.journal.active,phase:"issue_known",issue},storage);
}
export function recordScreenshotFixLink(basis:ScreenshotFixRead,screenshotLinkId:string,storage?:Store):ScreenshotFixRead{
  if(basis.status!=="ready"||basis.journal.active.phase!=="issue_known"||!text(screenshotLinkId))return {status:"unavailable"};
  return advance(basis,{...basis.journal.active,phase:"link_known",screenshotLinkId},storage);
}
/** Stable local checksum of the exact immutable request. This is not the
 * backend request digest and cannot authorize a write. */
export async function screenshotFixLocalDigest(dispatch:ScreenshotFixDispatch):Promise<string>{
  const q=dispatch.request,o=q.operation;
  const canonical=JSON.stringify(["screenshotFix-local-v1",dispatch.workspaceProjectId,q.planId,q.issueId,q.expectedRevision,q.operationId,
    o.kind,o.documentId,o.linkId,o.documentRevision,o.versionId,o.version,o.snapshotSha256,o.assetId,o.assetSha256]);
  if(!globalThis.crypto?.subtle)throw new Error("无法校验原修复操作");
  const bytes=await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}
export async function freezeScreenshotFixDispatch(basis:ScreenshotFixRead,dispatch:ScreenshotFixDispatch,storage?:Store):Promise<ScreenshotFixRead>{
  if(basis.status!=="ready"||basis.journal.active.phase!=="link_known")return {status:"unavailable"};
  const old=basis.journal.active;
  if(!validDispatch(dispatch,old.source,old.issue,old.screenshotLinkId))return {status:"unavailable"};
  // Capture validated primitive-only payload before asynchronous hashing.
  const captured=freeze(JSON.parse(JSON.stringify(dispatch)) as ScreenshotFixDispatch);
  try{
    const localDigest=await screenshotFixLocalDigest(captured);
    return advance(basis,{...old,phase:"fix_pending",dispatch:captured,localDigest},storage);
  }catch{return {status:"unavailable"};}
}
/** Explicit retry selection only. Scope must be positively reverified by the
 * caller (this module never does IO/dispatch). Return original frozen payload. */
export async function screenshotFixRetryDispatch(basis:ScreenshotFixRead,current:ScreenshotFixSource,storage?:Store):Promise<ScreenshotFixDispatch|null>{
  if(basis.status!=="ready"||basis.journal.active.phase!=="fix_pending"||!isOriginalScreenshotFixScope(basis.journal.active,current))return null;
  const old=basis.journal.active;
  try{
    if(await screenshotFixLocalDigest(old.dispatch)!==old.localDigest)return null;
    if(getStore(storage).getItem(screenshotFixPendingKey(current.workspaceProjectId,current.documentId))!==basis.raw)return null;
    return old.dispatch;
  }catch{return null;}
}
export async function recordScreenshotFixCompletion(basis:ScreenshotFixRead,result:ScreenshotFixResult,storage?:Store):Promise<ScreenshotFixRead>{
  if(basis.status!=="ready"||basis.journal.active.phase!=="fix_pending")return {status:"unavailable"};
  const old=basis.journal.active;
  if(!validResult(result,old.screenshotLinkId))return {status:"unavailable"};
  const receipt=freeze(JSON.parse(JSON.stringify(result)) as ScreenshotFixResult);
  try{
    if(await screenshotFixLocalDigest(old.dispatch)!==old.localDigest)return {status:"unavailable"};
    return advance(basis,{...old,phase:"committed",receipt},storage);
  }catch{return {status:"unavailable"};}
}
