import { useRef, useState } from "react";
import { Dialog } from "../../../../components/ui";
import { checkRequirementClose, queryLifecycleObject, writeLifecycleIssue, type WorkItem } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleResource } from "./useLifecycleResource";
import { DraftNotice, isRecord, issueDraftKey, useAutosave, useDraftSlot } from "./issueDraftStorage";

export function RequirementCloseDialog({item,onClose,onChanged}: {
  item: WorkItem; onClose:()=>void; onChanged:()=>void;
}) {
  const [refresh,setRefresh] = useState(0);
  const slot = useDraftSlot(issueDraftKey(item.ref,"requirementClose"),
    (v): v is {reason:string;exceptionReason:string} => isRecord(v) && typeof v.reason==="string" && typeof v.exceptionReason==="string");
  const [reason,setReason] = useState(slot.initial?.reason ?? "");
  const [exceptionReason,setExceptionReason] = useState(slot.initial?.exceptionReason ?? "");
  const recovery = reason || exceptionReason ? {reason,exceptionReason} : null;
  useAutosave(slot,recovery);
  // A recovery only restores the two separate explanations. Approval is always a new decision.
  const [confirmed,setConfirmed] = useState("");
  const [saving,setSaving] = useState(false);
  const [failure,setFailure] = useState("");
  const writing = useRef(false);
  const result = useLifecycleResource(JSON.stringify([item.ref,item.nativeRevision,refresh]),async ()=>{
    const current = refresh ? (await queryLifecycleObject(item.ref)).item : item;
    if (current.ref.workspaceProjectId !== item.ref.workspaceProjectId || current.ref.id !== item.ref.id
      || current.ref.planningProjectId !== item.ref.planningProjectId || current.ref.kind !== "issue"
      || current.archived || typeof current.nativeRevision !== "number"
      || !current.actions.some(a=>a.id==="close" && a.enabled)) throw new Error("当前需求已不可关闭，请返回详情核对。");
    const report = await checkRequirementClose(item.ref,current.nativeRevision);
    if (report.issueId!==item.ref.id || report.revision!==current.nativeRevision || !report.version
      || report.blocked!==report.features.some(f=>!f.completed || f.pendingBugs>0 || f.problems.length>0 || !f.reviewId))
      throw new Error("关闭检查结果不完整，请重新核对。");
    return {report,title:current.title};
  });
  const report = result.busy || result.error ? null : result.data?.report;
  const exception = report?.blocked;
  const locked = saving || !!failure;
  const enabled = !locked && report && (exception ? confirmed===report.version && exceptionReason.trim() : reason.trim());
  function retry() {
    setConfirmed("");
    setFailure("");
    setRefresh(n=>n+1);
  }
  async function submit() {
    if (!enabled || !report || writing.current) return;
    writing.current=true;
    setSaving(true);
    const clear = slot.receipt();
    try {
      await writeLifecycleIssue(item.ref,report.revision,report.blocked
        ? {kind:"closeException",gateVersion:report.version,confirmed:true,reason:exceptionReason.trim()}
        : {kind:"close",reason:reason.trim()});
      clear();
      if (slot.active()) onChanged();
    } catch (cause) {
      setFailure(errorMessage(cause));
      setConfirmed("");
    } finally {
      writing.current=false;
      setSaving(false);
    }
  }
  return <Dialog open title="关闭工作项" dismissOnScrim={false} onClose={()=>{if(!writing.current)onClose();}}
    footer={<button type="button" className="btn primary" disabled={!enabled} onClick={()=>void submit()}>
      {saving?"正在核对并保存…":exception?"确认例外关闭":"确认"}
    </button>}>
    <div className="collab-create-form">
      <strong>{result.data?.title ?? item.title}</strong>
      <DraftNotice slot={slot} value={recovery} busy={saving} />
      {slot.restored && report && (exception ? reason : exceptionReason) && <details>
        <summary>查看草稿中未用于本次关闭的{exception ? "处置理由" : "例外理由"}</summary>
        <p className="lifecycle-prose">{exception ? reason : exceptionReason}</p>
      </details>}
      {result.busy && <p role="status">正在核对关联功能、Bug 与验收证据…</p>}
      {result.error && <p role="alert">{errorMessage(result.error)}</p>}
      {report && <section className="lifecycle-detail-body" aria-label="需求关闭检查">
        <strong>{report.features.length ? "关联功能完成 "+report.features.filter(f=>f.completed).length+"/"+report.features.length
          : "未关联实现功能，请核对需求处理结果。"}</strong>
        {!!report.features.length && <ul className="lifecycle-records">{report.features.map(f=><li key={f.id}>
            <strong>{f.title}</strong> · {f.completed?"已完成":"未完成"}
            {f.problems.length ? f.problems.filter(problem=>problem!=="功能未完成").map((problem,index)=>
              <p key={index}>{problem.replace(/^(操作冲突|输入校验失败)[:：]\s*/,"")}</p>) : <p>当前验收有效，暂无待验证 Bug</p>}
        </li>)}</ul>}
        {exception ? <>
          <p role="alert">暂不能正常关闭。请先处理以上问题，或记录人工例外。例外只关闭需求，功能、Bug 和验收状态保持不变。</p>
            <label className="dwl-close-risk"><input type="checkbox" disabled={locked} checked={confirmed===report.version}
            onChange={e=>setConfirmed(e.target.checked?report.version:"")}/>我已核对风险，确认按人工例外关闭</label>
          <label>例外理由<textarea className="input" rows={3} required disabled={saving} value={exceptionReason}
            placeholder="说明为何仍需关闭，以及遗留问题如何处理" onChange={e=>setExceptionReason(e.target.value)}/></label>
        </> : <>
          {!!report.features.length && <p role="status">关闭检查已通过</p>}
          <label>处置理由<textarea className="input" rows={3} required disabled={saving} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        </>}
      </section>}
      {failure && <p role="alert">{failure}</p>}
      <button type="button" className="btn small" disabled={saving||result.busy} onClick={retry}>重新核对关闭条件</button>
    </div>
  </Dialog>;
}
