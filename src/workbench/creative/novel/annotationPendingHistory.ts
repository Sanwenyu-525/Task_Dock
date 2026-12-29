import { novelAnnotationKindVersion } from "./annotationIpc";
import type { AnnotationApplyReceiptLookup } from "./annotationRevisionApplyIpc";
import { novelPendingList, novelPendingPrepare, novelPendingResolve, novelPendingRetain } from "./novelPendingOperations";

export type FrozenHandoff = {
  operationId:string; projectId:string; chapterId:string; annotationId:string;
  expectedAnnotationRevision:number; editorChapterSha256:string;
  expectedPackageId:string; expectedChapterRevision:number; expectedChapterSha256:string;
  targetAgentRowId:string; targetAgentId:string;
};
type Frozen = FrozenHandoff | AnnotationApplyReceiptLookup;
export type HistoryScope = Pick<Frozen,"projectId"|"chapterId"|"annotationId">;
export type HistoryEntry = Awaited<ReturnType<typeof novelPendingList>>["items"][number];
const scopeOf = (s:HistoryScope) => ({projectId:s.projectId,targetKind:"annotation" as const,targetId:s.annotationId,parentId:s.chapterId});
const actionOf = (input:Frozen) => "expectedPackageId" in input ? "annotation_handoff" as const : "annotation_apply" as const;
const packageOf = (input:Frozen) => "expectedPackageId" in input ? input.expectedPackageId : input.packageId;
const listeners = new Set<()=>void>();
export function subscribeAnnotationHistory(listener:()=>void){listeners.add(listener);return ()=>{listeners.delete(listener);};}
function changed(){for(const listener of listeners)listener();}
export function historyMetadata(entry:HistoryEntry,scope:HistoryScope) {
  if(entry.action!=="annotation_handoff" && entry.action!=="annotation_apply")return undefined;
  const input=entry.input as Partial<FrozenHandoff & AnnotationApplyReceiptLookup> | null;
  if(!input || input.operationId!==entry.requestId || input.projectId!==scope.projectId || input.chapterId!==scope.chapterId ||
    input.annotationId!==scope.annotationId)return undefined;
  const handoff=entry.action==="annotation_handoff";
  const revision=handoff?input.expectedAnnotationRevision:input.annotationRevision;
  const chapterRevision=handoff?input.expectedChapterRevision:input.chapterRevisionBefore;
  const packageId=handoff?input.expectedPackageId:input.packageId;
  if(!Number.isSafeInteger(revision) || !Number.isSafeInteger(chapterRevision) || typeof packageId!=="string" || !packageId)return undefined;
  const hash=handoff?input.expectedChapterSha256:input.chapterSha256Before;
  const evidence=handoff?input.editorChapterSha256:input.previewDigest;
  const source=handoff?input.targetAgentId:input.source==="manual_import"?"手动导入":input.source==="agent_response"?"Agent 返回":undefined;
  if(typeof hash!=="string" || typeof evidence!=="string" || typeof source!=="string" || !source)return undefined;
  return {revision:revision!,chapterRevision:chapterRevision!,packageId,hash,evidence,source,
    responseId:!handoff && input.source==="agent_response"?input.responseId:null,kind:handoff?"Agent 交接":"建议采纳"};
}
export async function listAnnotationHistory(scope:HistoryScope) {
  const result=await novelPendingList(scopeOf(scope));
  if(result.protocol!==1 || typeof result.generation!=="string" || !result.generation || !Array.isArray(result.items))throw new Error("无法核对本机待处理记录。");
  const items=result.items.filter(entry=>entry.action==="annotation_handoff" || entry.action==="annotation_apply");
  if(items.some(entry=>!historyMetadata(entry,scope)))throw new Error("待核对记录与当前批注不匹配。");
  const supportsRetain=result.supportsRetain===true && items.every(entry=>typeof entry.retained==="boolean");
  return {generation:result.generation,items,olderCount:result.olderCount,supportsRetain};
}
/** Fresh evidence may be inspected only after every older handoff in this
 * exact scope/action was either confirmed or explicitly retained. No body is sent. */
export async function requireNewAnnotationHandoff(scope:HistoryScope) {
  const history=await listAnnotationHistory(scope);
  if(!history.supportsRetain)throw new Error("运行版本未核实待核对保留能力，暂不能新建交接。");
  if(history.items.some(e=>e.action==="annotation_handoff" && !e.retained))
    throw new Error("仍有原交接待核对，请先核对回执或明确保留旧请求。");
  return history;
}
/** Journal before dispatch. Never persist draft, selected text, proposal JSON, or mutable agent output. */
export async function prepareAnnotationHistory(input:Frozen,prior?:{generation:string;digest:string}) {
  const scope=scopeOf(input),action=actionOf(input);
  const {generation,items,supportsRetain}=await listAnnotationHistory(input);
  if(!supportsRetain)throw new Error("运行版本未核实待核对保留能力，未提交新操作。");
  const pkg=packageOf(input);
  if(items.some(entry=>entry.currentGeneration && entry.action===action && entry.requestId!==input.operationId &&
    historyMetadata(entry,input)?.packageId===pkg))throw new Error("同一证据已有待核对请求，请先查看历史回执。");
  // Only primitive receipt lookup fields can cross the durable boundary. Never
  // spread an intent that also contains manuscript text or a pasted proposal.
  const frozen = "expectedPackageId" in input ? {
    operationId:input.operationId,projectId:input.projectId,chapterId:input.chapterId,annotationId:input.annotationId,
    expectedAnnotationRevision:input.expectedAnnotationRevision,editorChapterSha256:input.editorChapterSha256,
    expectedPackageId:input.expectedPackageId,expectedChapterRevision:input.expectedChapterRevision,
    expectedChapterSha256:input.expectedChapterSha256,targetAgentRowId:input.targetAgentRowId,targetAgentId:input.targetAgentId,
  } : {
    operationId:input.operationId,projectId:input.projectId,chapterId:input.chapterId,annotationId:input.annotationId,
    annotationRevision:input.annotationRevision,chapterRevisionBefore:input.chapterRevisionBefore,
    chapterSha256Before:input.chapterSha256Before,packageId:input.packageId,previewDigest:input.previewDigest,
    source:input.source,responseId:input.responseId,
  };
  const previous=items.find(e=>e.requestId===input.operationId && e.action===action);
  if(previous?.retained)throw new Error("原请求已明确保留，只能核对原回执，不能再次发送。");
  if(!previous && items.some(e=>e.action===action && !e.retained))
    throw new Error("仍有同类待核对原请求，请先核对回执或明确保留旧请求。");
  if(prior && (prior.generation!==generation || !previous || previous.digest!==prior.digest))
    throw new Error("原请求已结束或来自其他恢复版本，不能重新提交。");
  const entry=previous ?? await novelPendingPrepare(scope,generation,action,input.operationId,frozen);
  const echoed=entry.input as Record<string,unknown> | null;
  if(!echoed || Object.keys(echoed).length!==Object.keys(frozen).length ||
    !Object.entries(frozen).every(([k,v])=>Object.prototype.hasOwnProperty.call(echoed,k) && echoed[k]===v) ||
    entry.requestId!==input.operationId || entry.generation!==generation || !entry.currentGeneration ||
    entry.action!==action || entry.retained!==false || !historyMetadata(entry,input))throw new Error("原操作未能安全记录，未提交。");
  if(!previous)changed();
  return {scope,generation,entry};
}
/**
 * Retain is not dismiss or confirmation: it leaves the immutable pending row
 * intact. Only a genuinely observed v187 decision can unlock another package.
 */
export async function retainHistoricalAnnotation(scope:HistoryScope,generation:string,entry:HistoryEntry) {
  if(!historyMetadata(entry,scope) || !entry.currentGeneration || entry.generation!==generation)
    throw new Error("该记录来自其他恢复版本，仅供查看。");
  const latest=await listAnnotationHistory(scope);
  const original=latest.items.find(e=>e.action===entry.action && e.requestId===entry.requestId &&
    e.digest===entry.digest && e.generation===entry.generation);
  if(!latest.supportsRetain || latest.generation!==generation || !original)
    throw new Error("未能核实原待核对请求，未解除阻塞。");
  if(!original.retained)await novelPendingRetain(scopeOf(scope),generation,original);
  changed();
}
export async function retainOriginalApply(lookup:AnnotationApplyReceiptLookup) {
  const guard=originalApplyGuard(lookup)!;
  const latest=await listAnnotationHistory(lookup);
  const original=latest.items.find(e=>e.action==="annotation_apply" && e.requestId===lookup.operationId &&
    e.digest===guard.digest && e.generation===guard.generation);
  if(!latest.supportsRetain || latest.generation!==guard.generation || !original)
    throw new Error("原采纳记录不能安全保留；未解除阻塞。");
  await retainHistoricalAnnotation(lookup,guard.generation,original);
}
export async function originalApplyWasRetained(lookup:AnnotationApplyReceiptLookup) {
  const guard=originalApplyGuard(lookup)!;
  const latest=await listAnnotationHistory(lookup);
  return latest.supportsRetain && latest.generation===guard.generation && latest.items.some(e=>
    e.action==="annotation_apply" && e.requestId===lookup.operationId && e.digest===guard.digest &&
    e.generation===guard.generation && e.retained===true);
}
type Prepared=Awaited<ReturnType<typeof prepareAnnotationHistory>>;
const applyGuards=new WeakMap<AnnotationApplyReceiptLookup,{generation:string;digest:string}>();
export function rememberApplyJournal(lookup:AnnotationApplyReceiptLookup,journal:Prepared){
  applyGuards.set(lookup,{generation:journal.generation,digest:journal.entry.digest});
}
export function originalApplyGuard(original?:AnnotationApplyReceiptLookup) {
  if(!original)return undefined;
  const guard=applyGuards.get(original);
  if(!guard)throw new Error("缺少原采纳记录，不能重新提交。");
  return guard;
}
/** Cleanup only when the server observed the immutable original receipt, never by trusting the UI response. */
export async function reconcileDispatched(prepared:Prepared) {
  try { const result=await novelPendingResolve(prepared.scope,prepared.generation,prepared.entry,"verify");
    if(result.status==="confirmed")changed();
  }catch { /* No false failure for a completed business write; durable record remains discoverable. */ }
}
export async function checkHistoricalAnnotation(scope:HistoryScope,generation:string,entry:HistoryEntry) {
  if(!historyMetadata(entry,scope) || !entry.currentGeneration || entry.generation!==generation)
    throw new Error("该记录来自其他恢复版本，仅供查看。");
  if(await novelAnnotationKindVersion()!==2)throw new Error("运行版本未核实批注能力，已保留原记录。");
  const result=await novelPendingResolve(scopeOf(scope),generation,entry,"verify");
  if(result.status==="confirmed")changed();
  return result.status;
}
export async function dismissHistoricalAnnotation(scope:HistoryScope,generation:string,entry:HistoryEntry) {
  if(!historyMetadata(entry,scope) || !entry.currentGeneration || entry.generation!==generation)throw new Error("该记录仅供查看。");
  const result=await novelPendingResolve(scopeOf(scope),generation,entry,"dismiss");
  if(result.status!=="dismissed")throw new Error("未能解除提醒，已保留原记录。");
  changed();
}
