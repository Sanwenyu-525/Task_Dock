import { useEffect, useRef, useState } from "react";
import { InlineDisclosure } from "../../../components/ui/InlineDisclosure";
import { checkHistoricalAnnotation, dismissHistoricalAnnotation, retainHistoricalAnnotation, historyMetadata, listAnnotationHistory,
  subscribeAnnotationHistory, type HistoryEntry, type HistoryScope } from "./annotationPendingHistory";
import { errorText } from "./shared";

export function AnnotationPendingHistory(props:HistoryScope & { visible:boolean; retentionEnabled?:boolean }) {
  const key=JSON.stringify([props.projectId,props.chapterId,props.annotationId]);
  return props.visible?<ScopedHistory key={key} {...props}/>:null;
}
function ScopedHistory({projectId,chapterId,annotationId,retentionEnabled=true}:HistoryScope & {retentionEnabled?:boolean}) {
  const scope={projectId,chapterId,annotationId};
  const [history,setHistory]=useState<Awaited<ReturnType<typeof listAnnotationHistory>>>();
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [dismiss,setDismiss]=useState("");
  const [busy,setBusy]=useState(false);
  const alive=useRef(false),running=useRef(false);
  useEffect(()=>{
    let version=0;
    alive.current=true;
    function reload(){
      const mine=++version;
      void listAnnotationHistory({projectId,chapterId,annotationId}).then(value=>{
        if(alive.current && mine===version){setHistory(value);setError("");}
      },err=>{if(alive.current && mine===version){setHistory(undefined);setError(errorText(err));}});
    }
    const unsubscribe=subscribeAnnotationHistory(reload);
    reload();
    return ()=>{alive.current=false;++version;unsubscribe();};
  },[projectId,chapterId,annotationId]);
  async function act(entry:HistoryEntry,intent:"verify"|"dismiss"|"retain"="verify") {
    if(running.current || !history || !entry.currentGeneration)return;
    running.current=true;setBusy(true);setMessage("");
    try {
      if(intent==="dismiss"){await dismissHistoricalAnnotation(scope,history.generation,entry); if(alive.current)setMessage("已停止提醒，未撤销任何业务操作。");}
      else if(intent==="retain"){
        if(!retentionEnabled || !history.supportsRetain)return;
        await retainHistoricalAnnotation(scope,history.generation,entry);
        if(alive.current)setMessage("原请求仍待核对，已保留；可另行处理不同证据包。");
      }
      else {
        const state=await checkHistoricalAnnotation(scope,history.generation,entry);
        if(alive.current)setMessage(state==="confirmed"?"已核对原操作回执，未重新发送。":"暂未查到匹配回执，不能认定未提交。");
      }
    }catch(err){if(alive.current)setMessage(errorText(err));}
    finally{running.current=false;if(alive.current){setBusy(false);setDismiss("");}}
  }
  if(error)return <p className="novel-meta" role="status" title={error}>待核对历史暂不可用；新交接或采纳需先记录原操作。</p>;
  if(!history?.items.length && !history?.olderCount && !message)return null;
  return <section className="novel-annotation-revision-inline" aria-label="历史待核对操作">
    {Boolean(history?.olderCount) && <p className="novel-meta">有 {history?.olderCount} 条恢复前的记录，仅保留历史，不用于当前正文。</p>}
    {history?.items.length && !history.supportsRetain ? <p className="novel-meta">当前运行版本只能查看和核对原记录，暂不能保留后开启新操作。</p> : null}
    {history?.items.map(entry=>{
      const meta=historyMetadata(entry,scope)!;
      return <InlineDisclosure key={JSON.stringify([entry.action,entry.requestId])} title={meta.kind+"待核对 · 批注 v"+meta.revision+(entry.retained?" · 已保留":"")}>
        <p className="novel-meta">操作 ID：<code>{entry.requestId}</code> · 正文 v{meta.chapterRevision}</p>
        <p className="novel-meta">{entry.action==="annotation_handoff"?"接收方":"建议来源"}：{meta.source}
          {meta.responseId && <> · <code>{meta.responseId}</code></>}</p>
        <p className="novel-meta">证据包：<code>{meta.packageId}</code></p>
        <p className="novel-meta">原文指纹：<code>{meta.hash}</code></p>
        {!entry.currentGeneration?<p className="novel-meta">恢复前记录，仅供查看。</p>:
          <div className="novel-form-actions">
            <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>void act(entry)}>只读核对原回执</button>
            {retentionEnabled && history?.supportsRetain && !entry.retained &&
              <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>void act(entry,"retain")}>保留旧请求，允许其他证据包</button>}
            {dismiss===entry.requestId?<><span className="novel-meta">只停止提醒，不撤销操作。</span>
              <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>void act(entry,"dismiss")}>确认不再提醒</button>
              <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>setDismiss("")}>取消</button></>:
              <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>setDismiss(entry.requestId)}>不再提醒</button>}
          </div>}
      </InlineDisclosure>;
    })}
    {message && <p role="status" className="novel-meta">{message}</p>}
  </section>;
}
