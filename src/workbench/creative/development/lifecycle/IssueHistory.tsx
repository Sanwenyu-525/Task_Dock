import { useState } from "react";
import { invokeCommand, errorMessage } from "../../../../lib/errors";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { useLifecycleResource } from "./useLifecycleResource";
import { LIFECYCLE_NATIVE_STATUS_LABELS as status } from "./lifecycleStatus";
import { formatLocalizedDateTime } from "../../../../i18n/format";

interface History {
  events: {action:string;actor:string;at:string;revision:number|null;fields:string[];reason:string|null;from:string|null;to:string|null}[];
  similar: {id:string;title:string;status:string;reason:string}[];
  more:boolean;
  truncated:boolean;
}
const labels: Record<string,string> = {
  create:"创建", update:"修改", triage:"采纳分诊", reject:"拒绝", duplicate:"标记重复", reopen:"重新打开",
  close:"关闭", close_exception:"人工例外核准", resolve:"记录修复", resolve_requirement:"记录处理结果", verify:"人工验证",
  lifecycle_link:"建立关联", lifecycle_unlink:"移除关联", title:"标题", description:"描述", impact:"影响范围",
  assignee:"负责人", priority:"优先级", acceptance:"验收要求", status:"状态", environment:"环境",
  reproSteps:"复现步骤", expectedResult:"预期结果", actualResult:"实际结果", relatedFiles:"关联文件",meta:"其他信息",
};

export function IssueHistory({ target, bug, revision, onSelect }: {
  target: EntityRef; bug: boolean; revision: unknown; onSelect: (ref: EntityRef, trigger?: HTMLElement) => void;
}) {
  const [expanded,setExpanded] = useState(false);
  const [refresh,setRefresh] = useState(0);
  const result = useLifecycleResource(JSON.stringify([target,revision,refresh]), () =>
    invokeCommand<History>("development_issue_history", {
      workspaceProjectId:target.workspaceProjectId, planId:target.planningProjectId, issueId:target.id,
    }), expanded);
  const data = result.data;
  return <section className="lifecycle-detail-body">
    <button type="button" className="btn small" aria-expanded={expanded} onClick={()=>{
      if (!expanded) setRefresh(v=>v+1);
      setExpanded(!expanded);
    }}>{bug ? "处理时间线与相似 Bug" : "需求变更与处理时间线"}</button>
    {expanded && <>
      {result.busy && <p role="status">正在读取处理记录…</p>}
      {result.error && <p role="alert">{errorMessage(result.error)} <button type="button" className="btn small" onClick={()=>setRefresh(v=>v+1)}>重试</button></p>}
      {data && !result.busy && !result.error && <>
        {bug && <>
          <h4>同计划相似 Bug</h4>
          {!data.similar.length && <p>本次检查未发现相似候选。</p>}
          {data.similar.map(item=><p key={item.id}>
            <button type="button" className="btn ghost small" onClick={e=>onSelect({...target,id:item.id},e.currentTarget)}>{item.title} · {item.id.slice(-8)}</button>
            {status[item.status] ?? item.status} · {item.reason}
          </p>)}
          {data.truncated && <p>只检查最近更新的 40 条，最多展示 8 条候选，结果可能不完整。</p>}
          {!!data.similar.length && <p>请核对原记录后再决定是否标记重复。查看候选不会改变状态。</p>}
        </>}
        <h4>处理时间线</h4>
        {!data.events.length && <p>暂无处理记录。</p>}
        <ol className="lifecycle-records">{data.events.map((event,index)=><li key={index}>
          <strong>{labels[event.action] ?? event.action}</strong> · {event.actor} · {formatLocalizedDateTime(event.at)}
          {event.revision != null && <span> · 修订 {event.revision}</span>}
          {!!event.fields.length && <p>{event.fields.map(name=>labels[name] ?? name).join("、")}</p>}
          {event.from && event.to && event.from!==event.to && <p>{status[event.from] ?? event.from} → {status[event.to] ?? event.to}</p>}
          {event.reason && <p className="lifecycle-prose">{event.reason}</p>}
        </li>)}</ol>
        {data.more && <p>仅显示最近 100 条处理记录。</p>}
      </>}
    </>}
  </section>;
}
