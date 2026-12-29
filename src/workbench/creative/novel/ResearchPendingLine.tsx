import { useEffect,useRef,useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { novelPendingList,novelPendingResolve,type PendingEntry,type PendingScope,type PendingPage } from "./novelPendingOperations";
import { actionFor,researchCapabilities,RESEARCH_PENDING_CHANGED,retryResearchPending } from "./researchPendingJournal";
import { errorText } from "./shared";

/** Scope keyed by the owner. Discovery never resubmits an old write. */
export function ResearchPendingLine(props:{scope:PendingScope;disabled:boolean}){
  const s=props.scope;return <ScopedLine key={JSON.stringify([s.projectId,s.targetKind,s.targetId,s.parentId])} {...props}/>;
}
function ScopedLine({scope,disabled}:{scope:PendingScope;disabled:boolean}){
  const [entry,setEntry]=useState<PendingEntry|null>(null),[older,setOlder]=useState(0),[status,setStatus]=useState(""),[busy,setBusy]=useState(false);
  const [previous,setPrevious]=useState<NonNullable<PendingPage["previous"]>>([]);
  const alive=useRef(false),lock=useRef(false),canWrite=useRef(!disabled);canWrite.current=!disabled;
  const {projectId,targetKind,targetId,parentId}=scope;
  useEffect(()=>{
    alive.current=true;let sequence=0;
    const read=async()=>{const turn=++sequence;
      try{
        const here={projectId,targetKind,targetId,parentId};
        if(!(await researchCapabilities(here)).durable)return;
        const p=await novelPendingList(here);
        if(alive.current&&turn===sequence){setEntry(p.items.find(v=>v.action===actionFor({projectId,targetKind,targetId,parentId}))??null);setOlder(p.olderCount);setPrevious(p.previous??[]);}
      }catch(error){if(alive.current&&turn===sequence)setStatus("待核对记录暂不可读："+errorText(error));}};
    if(isTauri()){void read();window.addEventListener(RESEARCH_PENDING_CHANGED,read);window.addEventListener("focus",read);}
    return()=>{alive.current=false;++sequence;window.removeEventListener(RESEARCH_PENDING_CHANGED,read);window.removeEventListener("focus",read);};
  },[projectId,targetKind,targetId,parentId]);
  async function act(which:"verify"|"retry"|"dismiss"){
    if(!entry||lock.current || (which!=="verify"&&!canWrite.current))return;
    lock.current=true;setBusy(true);
    try{
      if(which==="retry")await retryResearchPending(scope,entry,()=>alive.current&&canWrite.current);
      else{
        const {status:result,previouslyConfirmed,confirmedAt}=await novelPendingResolve(scope,entry.generation,entry,which);
        if(previouslyConfirmed===true && result==="confirmed"){if(alive.current){setEntry(null);setStatus("此前已核对原请求"+(confirmedAt?"："+confirmedAt:"")+"，没有再次提交。");}return;}
        if(result==="not_observed"){if(alive.current)setStatus("暂未查到原请求回执，未重新提交。");return;}
      }
      if(alive.current){setEntry(null);setStatus(which==="dismiss"?"已结束本机核对，不会撤回可能已保存的记录。":"原请求已核对，调研记录已保存。");}
    }catch(error){if(alive.current)setStatus(errorText(error));}finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  if(!entry&&!older&&!status)return null;
  const i=entry?.input as {source?:{appliedText:string;noteRevision:number;sourceExcerpts:string[];noteId:string};anchor?:{text:string}|null}|undefined;
  return <section className="novel-meta" aria-label="调研保存核对">
    {entry&&<><strong>调研保存待确认</strong><p>原请求已保留，尚不能确定是否已保存。</p>{i?.source&&<p>{i.source.appliedText} · 笔记 v{i.source.noteRevision}</p>}
      {i?.source && <details><summary>查看原请求</summary><p>来源笔记：{i.source.noteId} · v{i.source.noteRevision}</p>
        {i.source.sourceExcerpts?.map((text,index)=><blockquote key={index}>{text}</blockquote>)}
        {i.anchor&&<p>正文选段：{i.anchor.text}</p>}</details>}
      <div className="novel-form-actions">
        <button type="button" className="novel-btn-ghost" disabled={busy} onClick={()=>void act("verify")}>只核对结果</button>
        <button type="button" className="novel-btn-ghost" disabled={busy||disabled} onClick={()=>void act("retry")}>原样重试</button>
        <button type="button" className="novel-btn-ghost" disabled={busy||disabled} onClick={()=>void act("dismiss")}>结束本机核对</button>
      </div></>}
    {older>0&&<details><summary>恢复前的待核对记录（{older}）</summary><p>不能在当前库版本重试，仅列最近 16 条请求标识。</p>
        <ul>{previous.map(p=><li key={p.requestId}>{p.createdAt} · {p.requestId}</li>)}</ul></details>}
    {status&&<p role="status">{status}</p>}
  </section>;
}
