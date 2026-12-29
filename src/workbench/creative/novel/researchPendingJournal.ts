import { novelPendingList,novelPendingPrepare,novelPendingResolve,type PendingAction,type PendingEntry,type PendingScope } from "./novelPendingOperations";
import { novelChapterResearchList, novelChapterResearchSave,type ChapterResearchSource,type ChapterResearchAnchor } from "./chapterResearchIpc";
import { novelObjectResearchList,novelObjectResearchSave,type ObjectResearchKind } from "./objectResearchIpc";
import { matchesResearchSourceReceipt,ResearchSaveUnconfirmedError } from "./researchSaveReceipt";

export type ResearchInput = {projectId:string;chapterId:string;expectedContentSha256:string;source:ChapterResearchSource;anchor:ChapterResearchAnchor|null} |
  {projectId:string;targetKind:ObjectResearchKind;targetId:string;source:ChapterResearchSource};
export const RESEARCH_PENDING_CHANGED="taskdock:novel-research-pending";
export function notifyResearchPending(){if(typeof window!=="undefined")window.dispatchEvent(new Event(RESEARCH_PENDING_CHANGED));}
export function scopeFor(i:ResearchInput):PendingScope{return "chapterId" in i ? {projectId:i.projectId,targetKind:"chapter",targetId:i.chapterId,parentId:""} :
  {projectId:i.projectId,targetKind:i.targetKind,targetId:i.targetId,parentId:""};}
export function actionFor(s:PendingScope):PendingAction{return s.targetKind==="chapter"?"chapter_research":"object_research";}
export async function researchCapabilities(s:PendingScope){
  if(s.targetKind==="annotation")throw new Error("调研目标类型不符");
  const p=s.targetKind==="chapter"?await novelChapterResearchList(s.projectId,s.targetId,1,0):await novelObjectResearchList(s.projectId,s.targetKind,s.targetId,1,0);
  const exact=Array.isArray(p?.items)&&p.items.every(row=>row && ("chapterId" in row ? s.targetKind==="chapter" && row.chapterId===s.targetId :
    row.targetKind===s.targetKind && row.targetId===s.targetId));
  if(!exact || typeof p.hasMore!=="boolean")throw new Error("当前调研列表的作用域未核实，未发起写入");
  return {requestId:exact && p?.supportsRequestId===true, durable:exact && p?.supportsRequestId===true && p?.supportsPendingOperations===true};
}
const stable=(v:unknown):unknown=>Array.isArray(v)?v.map(stable):v!==null && typeof v==="object"?
  Object.fromEntries(Object.entries(v).sort(([a],[b])=> a<b?-1:a>b?1:0).map(([k,x])=>[k,stable(x)])):v;
const exact=(a:unknown,b:unknown)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
function assertScope(i:ResearchInput,s:PendingScope){
  if(!i || typeof i!=="object" || !i.source || !Array.isArray(i.source.sourceExcerpts) || typeof i.source.appliedText!=="string" ||
    !exact(scopeFor(i),s))throw new Error("无法核对原调研目标或来源");
}
const sameAnchor=(a:ChapterResearchAnchor|null,b:ChapterResearchAnchor|null)=>a===null?b===null:!!b && a.start===b.start && a.end===b.end && a.text.replace(/\r\n?/g,"\n")===b.text;
async function dispatch(s:PendingScope,e:PendingEntry){
  const i=e.input as ResearchInput; assertScope(i,s); const guard={generation:e.generation,digest:e.digest};
  if("chapterId" in i){
    const r=await novelChapterResearchSave(i.projectId,i.chapterId,i.expectedContentSha256,i.source,i.anchor,e.requestId,guard);
    if(!matchesResearchSourceReceipt(r,i.source)||r.chapterId!==i.chapterId||r.contentSha256!==i.expectedContentSha256||
      typeof r.chapterAvailable!=="boolean"||typeof r.locationCurrent!=="boolean"||!sameAnchor(i.anchor,r.anchor))throw new Error("正文调研回执不匹配");
  }else{
    const r=await novelObjectResearchSave(i.projectId,i.targetKind,i.targetId,i.source,e.requestId,guard);
    if(!matchesResearchSourceReceipt(r,i.source)||r.targetKind!==i.targetKind||r.targetId!==i.targetId||typeof r.targetAvailable!=="boolean")throw new Error("对象调研回执不匹配");
  }
  if((await novelPendingResolve(s,e.generation,e,"verify")).status!=="confirmed")throw new Error("尚未取得原请求的精确回执");
}
export async function retryResearchPending(s:PendingScope,e:PendingEntry,allowed:()=>boolean){
  if(!allowed()||!(await researchCapabilities(s)).durable)throw new Error("当前对象或后端不支持安全重试原请求");
  const page=await novelPendingList(s);
  const orig=page.items.find(x=>x.requestId===e.requestId && x.digest===e.digest && x.action===actionFor(s) && exact(x.input,e.input));
  if(!allowed()||page.generation!==e.generation)throw new Error("原请求或数据来源已变化，请重新核对");
  if(!orig){
    if(page.items.some(x=>x.requestId===e.requestId))throw new Error("原请求载荷已变化，请重新核对");
    // Never dispatch after removal. Only recover a lost verification reply if this exact server-side confirmation survived.
    assertScope(e.input as ResearchInput,s);
    const prior=await novelPendingResolve(s,page.generation,e,"verify");
    if(prior.status==="confirmed" && prior.previouslyConfirmed===true)return;
    throw new Error("原请求已变化，请重新核对");
  }
  try{
    if((await novelPendingResolve(s,page.generation,orig,"verify")).status==="confirmed")return;
    if(!allowed())throw new Error("当前对象已切换，未重试");
    await dispatch(s,orig);
  }finally{notifyResearchPending();}
}
export async function saveDurableResearch(input:ResearchInput,allowed:()=>boolean,canRetry:()=>boolean=allowed){
  const s=scopeFor(input), page=await novelPendingList(s), action=actionFor(s);
  if(!allowed())throw new Error("当前对象已变化，未保存");
  if(page.items.some(e=>e.action===action))throw new Error("此处已有待核对的调研原请求，请先核对");
  const e=await novelPendingPrepare(s,page.generation,action,crypto.randomUUID(),input).catch(error=>{notifyResearchPending();throw error;});
  if(!exact(e.input,input))throw new Error("保存的原请求不匹配，未发起调研写入");
  try{
    if(!allowed())throw new Error("目标已变化，尚未发起业务写入");
    await dispatch(s,e);
  }catch(err){
    throw new ResearchSaveUnconfirmedError(err instanceof Error?err.message:"调研保存尚未确认",()=>retryResearchPending(s,e,canRetry),true);
  }finally{notifyResearchPending();}
}
