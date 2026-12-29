import { useState } from "react";
import { Dialog } from "../../../../components/ui";
import type { WorkItem, EntityRef } from "../../../../lib/developmentLifecycle";
import { invokeCommand, errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import { isRecord, isRevision, issueDraftKey, useDraftSlot } from "./issueDraftStorage";

interface Overview {
  progress: { features:number; completedFeatures:number; tasks:number; completedTasks:number; bugs:number };
  versions:number[];
}
type Content = Record<string, string | string[] | null>;
interface Comparison {
  version:{before:Content; after:Content; revision:number};
  current:Content;
  revision:number;
}
type Operation = {kind:"fix"} | {kind:"attach";path:string} | {kind:"restore";revision:number};
const names:Record<string,string> = {title:"标题",description:"描述",impact:"影响范围",acceptance:"验收要求",
  reproSteps:"复现步骤",expectedResult:"预期结果",actualResult:"实际结果",environment:"环境",relatedFiles:"关联文件"};
const text = (v:Content[string]) => (Array.isArray(v) ? v.join("\n") : v) || "（空）";
const different = (a:Content,b:Content,key:string) => JSON.stringify(a[key])!==JSON.stringify(b[key]);

export function IssueWork({item,readOnly,onChanged,onSelect}:{
  item:WorkItem;readOnly:boolean;onChanged:()=>void;onSelect:(ref:EntityRef,trigger?:HTMLElement)=>void;
}) {
  const [refresh,setRefresh]=useState(0);
  const [version,setVersion]=useState<number|null>(null);
  const [notice,setNotice]=useState("");
  const [task,setTask]=useState("");
  const [picking,setPicking]=useState(false);
  const [pickError,setPickError]=useState("");
  const mutation=useLifecycleMutation();
  const fix = useDraftSlot(issueDraftKey(item.ref,"fixRequest"), (value): value is {revision:number;operationId:string} =>
    isRecord(value) && isRevision(value.revision) && typeof value.operationId === "string" &&
    !!value.operationId.trim() && value.operationId.length <= 128);
  const { workspaceProjectId, planningProjectId:planId,id:issueId }=item.ref;
  const args={workspaceProjectId,planId,issueId};
  const key=JSON.stringify([args,item.nativeRevision,refresh]);
  const overview=useLifecycleResource(key,async()=>invokeCommand<Overview>("development_issue_work",{...args,revision:null}));
  const comparison=useLifecycleResource(JSON.stringify([key,version]),async()=>invokeCommand<Comparison>("development_issue_work",{...args,revision:version}),version!==null);
  const p=overview.data?.progress;
  const bug=item.displayKind==="bug";
  const writable=!readOnly && !item.archived && typeof item.nativeRevision==="number";
  const canFix=bug && ["open","triaged","in_progress"].includes(item.nativeStatus.value)
    && !item.actions.some(a=>a.reasonCode==="DUPLICATE");
  const busy=mutation.busy || picking;
  function submit(operation:Operation) {
    if (!fix.active() || !writable || mutation.busy || typeof item.nativeRevision !== "number") return;
    setNotice("");setPickError("");
    const previous = operation.kind==="fix" ? fix.saved : null;
    const request={planId,issueId,expectedRevision:previous?.revision ?? item.nativeRevision,operation};
    void mutation.run(request, async generated=>{
      const operationId = previous?.operationId ?? generated;
      if (operation.kind==="fix" && !fix.write({operationId,revision:request.expectedRevision})) {
        throw new Error("原请求未能保存，未发送创建操作。");
      }
      const clear = fix.receipt();
      const result=await invokeCommand<{revision?:number;taskId?:string;linkId?:string;evidenceId?:string}>(
        "development_issue_execute",{workspaceProjectId,request:{...request,operationId}});
      if (operation.kind==="fix" ? !result.taskId || !result.linkId :
        operation.kind==="attach" ? !result.evidenceId : result.revision!==Number(item.nativeRevision)+1)
        throw new Error("操作回执不完整，请刷新后核对。");
      if (operation.kind==="fix") clear();
      return result;
    },result=>{
      if (result.taskId) setTask(result.taskId);
      setNotice(operation.kind==="restore"?"正文已恢复，已保留原有处理状态和关联。":
        operation.kind==="attach"?"文件已核对，可在证据列表中查看。":"修复任务已创建并关联。");
      setVersion(null);setRefresh(v=>v+1);onChanged();
    });
  }
  async function attach() {
    if (busy) return;
    setPicking(true);setPickError("");
    try {
      const {open}=await import("@tauri-apps/plugin-dialog");
      const path=await open({title:"选择截图、日志或附件（不超过 32 MiB）",multiple:false,directory:false,
        filters:[{name:"Bug 证据",extensions:["png","jpg","jpeg","webp","gif","txt","log","json","md","mp4","webm","zip"]}]});
      if (typeof path==="string") submit({kind:"attach",path});
    } catch(e) { setPickError(errorMessage(e)); }
    finally { setPicking(false); }
  }
  const diff=comparison.data;
  const error=mutation.error && <p role="alert">{errorMessage(mutation.error)}</p>;
  return <section className="lifecycle-detail-body" aria-label="关联进度与历史正文">
    {overview.error && <p role="alert">关联进度读取失败 <button type="button" className="btn small" onClick={()=>setRefresh(v=>v+1)}>重读进度</button></p>}
    {p && <div className="lifecycle-actions">
      {!bug && <strong>{p.features ? "关联功能完成 " + p.completedFeatures + "/" + p.features + "（" + Math.round(100*p.completedFeatures/p.features) + "%）" : "暂无关联功能"}</strong>}
      <span>{p.tasks ? (bug?"修复任务":"关联任务")+"完成 "+p.completedTasks+"/"+p.tasks : bug?"尚未关联修复任务":"尚未关联任务"}</span>
      {!bug && <span>待处理或验证 Bug {p.bugs}</span>}
    </div>}
    <div className="lifecycle-actions">
      {writable && canFix && !task && !fix.saved && <button type="button" className="btn small" disabled={busy} onClick={()=>submit({kind:"fix"})}>创建修复任务</button>}
      {fix.saved && <span>上次创建修复任务的结果待核对，请先查看关联任务。</span>}
      {writable && fix.saved && (canFix || fix.saved.revision !== item.nativeRevision) &&
        <button type="button" className="btn small" disabled={busy} onClick={()=>submit({kind:"fix"})}>
          {fix.saved.revision === item.nativeRevision ? "核对并重试原修复任务" : "核对原修复任务"}
        </button>}
      {fix.error && <span role="alert">{fix.error}</span>}
      {(fix.saved || fix.error) && <button type="button" className="btn small" disabled={busy}
        onClick={()=>fix.write(null)}>已核对，移除本机请求记录</button>}
      {task && <button type="button" className="btn small" onClick={e=>onSelect({workspaceProjectId,kind:"task",id:task,planningProjectId:null},e.currentTarget)}>打开修复任务</button>}
      {writable && bug && <button type="button" className="btn small" disabled={busy} onClick={()=>void attach()}>添加截图、日志或附件</button>}
      {!!overview.data?.versions?.length && <button type="button" className="btn small" disabled={busy} onClick={()=>setVersion(overview.data!.versions[0])}>对比历史正文</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {pickError && <p role="alert">{pickError}</p>}
    {version===null && error}
    {version!==null && <Dialog open title="对比历史正文" size="lg" onClose={()=>{if(!busy)setVersion(null);}}>
      <div className="lifecycle-form">
        <label>修订记录<select value={version} disabled={busy} onChange={e=>setVersion(Number(e.target.value))}>
          {overview.data?.versions.map(v=><option key={v} value={v}>修订 {v}</option>)}
        </select></label>
        {comparison.busy && <p role="status">正在读取正文…</p>}
        {comparison.error && <p role="alert">{errorMessage(comparison.error)}</p>}
        {diff && <>
          {Object.entries(names).map(([k,label])=>{
            const {before,after}=diff.version;
            if (!different(before,after,k) && !different(before,diff.current,k)) return null;
            return <section key={k}><h4>{label}</h4>
              <p className="lifecycle-prose">修改前 · {text(before[k])}</p>
              <p className="lifecycle-prose">修改后 · {text(after[k])}</p>
              <p className="lifecycle-prose">当前 · {text(diff.current[k])}</p></section>;
          })}
          <p>恢复会将全部正文和标题还原到所选修订前，并生成新修订。负责人、优先级、状态、附件及关联不变。</p>
          {diff.revision!==item.nativeRevision && <p role="alert">工作项已更新，请重新打开详情核对。</p>}
          {writable && <button type="button" className="btn primary" disabled={busy || diff.revision!==item.nativeRevision
            || !Object.keys(names).some(k=>different(diff.version.before,diff.current,k))}
            onClick={()=>submit({kind:"restore",revision:version})}>确认恢复到修订 {version} 前</button>}
        </>}
        {error}
      </div>
    </Dialog>}
  </section>;
}
