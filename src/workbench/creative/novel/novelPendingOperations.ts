import { creativeInvoke } from "../ipc";

export type PendingAction = "chapter_research" | "object_research" | "annotation_handoff" | "annotation_apply";
export type PendingScope = { projectId: string; targetKind: "chapter" | "worldview" | "timeline_event" | "scene" | "annotation"; targetId: string; parentId: string };
export type PendingEntry = { action: PendingAction; requestId: string; input: unknown; digest: string; generation: string; currentGeneration: boolean; retained?:boolean };
export type PendingPage = { protocol: 1; scope: PendingScope; generation: string; items: PendingEntry[]; olderCount: number; supportsRetain?:boolean; previous?: {action:PendingAction;requestId:string;createdAt:string}[] };
export type PendingRetention = { status:"retained"; retainedAt:string };
export type PendingResolution = { status: "confirmed" | "not_observed" | "dismissed"; previouslyConfirmed?:boolean; confirmedAt?:string|null };
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const scopeMatches = (a: PendingScope | null | undefined,b: PendingScope) =>
  !!a && a.projectId === b.projectId && a.targetKind === b.targetKind && a.targetId === b.targetId && a.parentId === b.parentId;
function valid(e: PendingEntry, s: PendingScope, g: string) {
  return e?.currentGeneration === true && e.generation === g && sha(e.digest) && uuid(e.requestId) &&
    (e.retained===undefined || typeof e.retained==="boolean") &&
    !!e.input && typeof e.input === "object" && (s.targetKind === "annotation" ? ["annotation_apply","annotation_handoff"].includes(e.action)
    : e.action === (s.targetKind === "chapter" ? "chapter_research" : "object_research"));
}
export async function novelPendingList(scope: PendingScope): Promise<PendingPage> {
  const p = await creativeInvoke<PendingPage>("novel_pending_list", {scope});
  if (p?.protocol !== 1 || !scopeMatches(p.scope,scope) || !sha(p.generation) || !Array.isArray(p.items) || p.items.length > 16 ||
    !Number.isSafeInteger(p.olderCount) || p.olderCount < 0 || (p.supportsRetain!==undefined && typeof p.supportsRetain!=="boolean") ||
    !p.items.every(e => valid(e,scope,p.generation) && (p.supportsRetain!==true || typeof e.retained==="boolean"))) throw new Error("待核对列表未取得可信回执");
  return p;
}
export async function novelPendingPrepare(scope: PendingScope,generation: string,action: PendingAction,requestId: string,input: unknown): Promise<PendingEntry> {
  const e = await creativeInvoke<PendingEntry>("novel_pending_prepare",{scope,generation,action,requestId,input});
  if (!valid(e,scope,generation) || e.action !== action || e.requestId !== requestId) throw new Error("原请求尚未确认保留，请先核对；未发起业务写入");
  return e;
}
export async function novelPendingRetain(scope: PendingScope,generation:string,entry:PendingEntry):Promise<PendingRetention> {
  const {action,requestId,digest}=entry;
  if(scope.targetKind!=="annotation" || !valid(entry,scope,generation))throw new Error("不能保留不属于此批注或恢复代次的请求");
  const r=await creativeInvoke<PendingRetention & {action:string;requestId:string;digest:string;generation:string}>("novel_pending_retain",
    {scope,generation,action,requestId,digest});
  if(r?.status!=="retained" || typeof r.retainedAt!=="string" || !r.retainedAt.trim() || r.action!==action ||
    r.requestId!==requestId || r.digest!==digest || r.generation!==generation)throw new Error("未取得原请求的明确保留回执");
  return r;
}
export async function novelPendingResolve(scope: PendingScope,generation: string,entry: PendingEntry,intent: "verify"|"dismiss"): Promise<PendingResolution> {
  const {action,requestId,digest} = entry;
  if (!valid(entry,scope,generation)) throw new Error("不能使用不同作用域或恢复代次的原请求");
  const r=await creativeInvoke<PendingResolution & {action:string;requestId:string;digest:string;generation:string}>("novel_pending_resolve",
    {scope,generation,action,requestId,digest,intent});
  if ((r?.previouslyConfirmed===true && (r.status!=="confirmed" || typeof r.confirmedAt!=="string" || !r.confirmedAt.trim())) || r?.requestId!==requestId || r.action!==action || r.digest!==digest || r.generation!==generation ||
    (intent === "dismiss" ? r.status!=="dismissed" : !["confirmed","not_observed"].includes(r.status))) throw new Error("原请求核对回执不匹配");
  return r;
}
