import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Select } from "../../../components/ui";
import type { ExecutionResult, TaskExecutionAction, TaskExecutionPage, TaskHandoff } from "../../../lib/developmentTaskExecution";

export const resultLabels: Record<ExecutionResult, string> = {
  partial: "部分完成", blocked: "受阻", failed: "失败", completed: "自述完成",
};

interface FormProps {
  locked: boolean;
  submit: (action: TaskExecutionAction) => void;
}

function lines(value: string) {
  return value.split("\n").map(line => line.trim()).filter(Boolean);
}

function invalidList(items: string[]) {
  return items.length > 50 || items.some(item => [...item].length > 500);
}

const listHint = "每行一项，最多 50 项，每项最多 500 字。";

export function AssignmentForm({ page, locked, conflict, submit }: FormProps & { page: TaskExecutionPage; conflict: boolean }) {
  const [target, setTarget] = useState("");
  const [summary, setSummary] = useState("");
  const [plan, setPlan] = useState("");
  const [search, setSearch] = useState("");
  const id = useId();
  const agents = page.agents.filter(agent => [agent.displayName, agent.agentId].some(value =>
    value.toLowerCase().includes(search.trim().toLowerCase())));
  const agent = agents.find(candidate => candidate.rowId === target);
  const steps = lines(plan);
  const tooLong = [...summary.trim()].length > 2000;
  const planInvalid = invalidList(steps);
  const ready = agent && summary.trim() && !tooLong && steps.length > 0 && !planInvalid && !locked;
  function assign(event: FormEvent) {
    event.preventDefault();
    if (ready) submit({ kind: "assign", agentRowId: target, summary: summary.trim(), nextSteps: steps });
  }

  if (!page.agents.length) return <p>暂无可接手的 Agent。请在 Agent 管理中核对项目授权和交接权限后刷新。</p>;
  return <form className="task-execution-grid" onSubmit={assign}>
    {page.agents.length > 1 && <label>搜索 Agent<input className="input" type="search" value={search}
      placeholder="名称或编号" disabled={locked} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
      onChange={event => { setSearch(event.target.value); setTarget(""); }} /></label>}
    <div><label htmlFor={id}>选择 Agent</label>
      <Select block id={id} ariaLabel="选择 Agent" value={agent?.rowId ?? ""} placeholder="请选择接手人"
        disabled={locked || !agents.length} onChange={setTarget}
        options={agents.map(item => ({ value: item.rowId, label: `${item.displayName} · ${item.agentId}` }))} />
      {!agents.length && <p role="status">没有匹配的 Agent，请更换关键词。</p>}
    </div>
    <label>任务摘要<textarea className="input" rows={2} required readOnly={conflict} disabled={locked && !conflict} value={summary}
      aria-invalid={tooLong} aria-describedby={`${id}-summary`} placeholder="说明目标和交付要求" onChange={event => setSummary(event.target.value)} /></label>
    <small id={`${id}-summary`} role={tooLong ? "alert" : undefined}>任务摘要最多 2000 字。</small>
    <label>执行计划<textarea className="input" rows={3} required readOnly={conflict} disabled={locked && !conflict} value={plan}
      aria-invalid={planInvalid} aria-describedby={`${id}-steps`} onChange={event => setPlan(event.target.value)} /></label>
    <small id={`${id}-steps`} role={planInvalid ? "alert" : undefined}>至少填写一步。{listHint}</small>
    <div><button type="submit" className="btn primary" disabled={!ready}>{page.total ? "重新交接" : "创建交接"}</button></div>
  </form>;
}

const fields = { completedItems: "已完成事项", pendingItems: "待办事项", filesChanged: "材料", risks: "风险" };

export function ReportForm({ handoff, locked, submit, onCancel }: FormProps & { handoff: TaskHandoff; onCancel: () => void }) {
  const [result, setResult] = useState<ExecutionResult>("partial");
  const intro = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => { intro.current?.focus(); }, []);
  const [summary, setSummary] = useState("");
  const [items, setItems] = useState({ completedItems: "", pendingItems: "", filesChanged: "", risks: "" });
  const id = useId();
  const tooLong = [...summary.trim()].length > 4000;
  const ready = summary.trim() && !tooLong && !Object.values(items).some(value => invalidList(lines(value))) && !locked;
  function record(event: FormEvent) {
    event.preventDefault();
    if (ready) submit({ kind: "report", handoffId: handoff.id, baseRevision: handoff.revision,
      result, summary: summary.trim(), completedItems: lines(items.completedItems), pendingItems: lines(items.pendingItems),
      risks: lines(items.risks), filesChanged: lines(items.filesChanged) });
  }
  return <form className="task-execution-grid" onSubmit={record}>
    <p ref={intro} tabIndex={-1}>本机人工记录，提交后只能追加。自述完成不会结束交接，也不会完成任务或验收。</p>
    <div><label htmlFor={id}>进展状态</label>
      <Select block id={id} ariaLabel="进展状态" value={result} disabled={locked} onChange={setResult}
        options={(Object.keys(resultLabels) as ExecutionResult[]).map(value => ({ value, label: resultLabels[value] }))} /></div>
    <label>进展摘要<textarea className="input" rows={2} required readOnly={locked} value={summary}
      aria-invalid={tooLong} aria-describedby={`${id}-summary`} onChange={event => setSummary(event.target.value)} /></label>
    <small id={`${id}-summary`} role={tooLong ? "alert" : undefined}>进展摘要最多 4000 字。</small>
    <small id={`${id}-lists`}>以下各项选填。{listHint}</small>
    <div className="task-execution-fields">
      {(Object.keys(fields) as (keyof typeof fields)[]).map(key => <div key={key}>
        <label>{fields[key]}<textarea className="input" rows={2} readOnly={locked} value={items[key]}
          aria-invalid={invalidList(lines(items[key]))} aria-describedby={`${id}-lists`}
          onChange={event => setItems({ ...items, [key]: event.target.value })} /></label>
        {invalidList(lines(items[key])) && <span role="alert">{fields[key]}超出限制。{listHint}</span>}
      </div>)}
    </div>
    <div className="task-execution-actions">
      <button type="submit" className="btn primary" disabled={!ready}>提交报告</button>
      <button type="button" className="btn" disabled={locked} onClick={onCancel}>取消记录</button>
    </div>
  </form>;
}
