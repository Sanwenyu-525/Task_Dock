import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog, Dialog, Select } from "../ui";
import { fetchTask, projectHubGetProject, type ProjectHubTask } from "../../lib/bridge";
import { addFeatureTaskLink, featureTaskRelations, listFeatureTaskLinks, relationLabel,
  removeFeatureTaskLink, type FeatureTaskLink, type FeatureTaskRelation } from "../../lib/featureTaskLinks";
import { useFeatureTaskQuery } from "../../hooks/useFeatureTaskQuery";
import { errorMessage } from "../../lib/errors";
import { formatTaskDay, taskPriorityLabel } from "../../workbench/projectPanelText";
import { useUiStore } from "../../store/useUiStore";
import "./feature-task-links.css";

const taskStatus = (value: string) => ({ pending: "待办", completed: "已完成", in_progress: "进行中", cancelled: "已取消" } as Record<string, string>)[value] ?? value;

export function FeatureTaskLinks({ workspaceProjectId, planId, featureId, readOnly }: {
  workspaceProjectId: string; planId: string; featureId: string; readOnly: boolean;
}) {
  return <ScopedFeatureTaskLinks key={JSON.stringify([workspaceProjectId, planId, featureId])}
    {...{ workspaceProjectId, featureId, readOnly }} />;
}

function ScopedFeatureTaskLinks({ workspaceProjectId, featureId, readOnly }: {
  workspaceProjectId: string; featureId: string; readOnly: boolean;
}) {
  const scope = JSON.stringify([workspaceProjectId, featureId]);
  const load = useCallback(() => listFeatureTaskLinks(workspaceProjectId, featureId), [workspaceProjectId, featureId]);
  const { query, reload } = useFeatureTaskQuery(scope, load);
  const [picker, setPicker] = useState(false);
  const [remove, setRemove] = useState<FeatureTaskLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const writing = useRef(false);
  const alive = useRef(false);
  const openContext = useUiStore((state) => state.openContext);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  async function write(operation: () => Promise<unknown>, close: () => void) {
    if (readOnly || writing.current) return;
    writing.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await operation();
      if (alive.current) { close(); reload(); }
    } catch (cause) {
      if (alive.current) setFailure(errorMessage(cause));
    } finally {
      writing.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const taskOpenSequence = useRef(0);
  async function openTask(taskId: string) {
    const intent = ++taskOpenSequence.current;
    setFailure(null);
    try {
      const task = await fetchTask(taskId);
      if (alive.current && taskOpenSequence.current === intent) openContext(task, workspaceProjectId);
    } catch (cause) {
      if (alive.current && taskOpenSequence.current === intent) setFailure(errorMessage(cause));
    }
  }

  return <section className="planning-detail-block feature-task-trace" aria-label="关联研发任务">
    <div className="feature-task-trace-head"><h4>关联研发任务</h4>
      {readOnly ? <span>归档只读</span> : <button type="button" className="btn sm" disabled={busy}
        onClick={() => { setFailure(null); setPicker(true); }}>关联已有任务</button>}
    </div>
    {query.kind === "loading" && <p role="status">正在读取关联研发任务…</p>}
    {query.kind === "error" && <p role="alert">读取失败：{query.message} <button type="button" className="btn sm" onClick={reload}>重试</button></p>}
    {query.kind === "ready" && (query.rows.length ? <ul className="feature-task-trace-list">
      {query.rows.map((item) => <li key={item.id}>
        <button className="btn sm feature-task-trace-title" type="button"
          onClick={() => void openTask(item.task_id)} aria-label={`打开任务详情：${item.task_title}`}>{item.task_title}</button>
        <span>{relationLabel(item.relation)} · {taskStatus(item.task_status)} · {taskPriorityLabel(item.task_priority)}{item.task_due_at ? ` · ${formatTaskDay(item.task_due_at)}` : ""}</span>
        {!readOnly && <button className="btn sm" type="button" disabled={busy}
          onClick={() => { setFailure(null); setRemove(item); }}
          aria-label={`解除${item.task_title}的${relationLabel(item.relation)}关系`}>解除</button>}
      </li>)}
    </ul> : <p className="planning-section-empty">暂无关联研发任务。</p>)}
    {!picker && !remove && failure && <p role="alert">{failure}</p>}
    {picker && !readOnly && <TaskPicker workspaceProjectId={workspaceProjectId} failure={failure} busy={busy}
      onClose={() => { if (!busy) { setPicker(false); setFailure(null); } }}
      onConfirm={(taskId, relation) => void write(
        () => addFeatureTaskLink({ workspaceProjectId, featureId, taskId, relation }),
        () => setPicker(false),
      )} />}
    {remove && !readOnly && <ConfirmDialog open busy={busy} danger title="解除指定功能关系"
      detail={<>{remove.task_title} · {relationLabel(remove.relation)}{failure && <> <span role="alert">{failure}</span></>}</>}
      confirmLabel="解除关系" onCancel={() => { if (!busy) { setRemove(null); setFailure(null); } }}
      onConfirm={() => void write(
        () => removeFeatureTaskLink({ workspaceProjectId, featureId, taskId: remove.task_id, relation: remove.relation }),
        () => setRemove(null),
      )} />}
  </section>;
}

function TaskPicker({ workspaceProjectId, busy, failure, onConfirm, onClose }: {
  workspaceProjectId: string; busy: boolean; failure: string | null;
  onConfirm: (taskId: string, relation: FeatureTaskRelation) => void; onClose: () => void;
}) {
  const load = useCallback(async () => {
    const snapshot = await projectHubGetProject(workspaceProjectId);
    if (snapshot.project.id !== workspaceProjectId) throw new Error("任务候选不属于当前项目");
    return [...new Map(snapshot.tasks.map((task) => [task.id, task])).values()];
  }, [workspaceProjectId]);
  const { query, reload } = useFeatureTaskQuery<ProjectHubTask>(workspaceProjectId, load);
  const [filter, setFilter] = useState("");
  const [taskId, setTaskId] = useState("");
  const [relation, setRelation] = useState<FeatureTaskRelation>("implements");
  const matching = query.rows.filter((row) => row.title.toLowerCase().includes(filter.trim().toLowerCase()));
  const eligible = matching.some((task) => task.id === taskId);
  return <Dialog open title="关联已有研发任务" onClose={onClose} dismissOnScrim={!busy}
    footer={<><button type="button" className="btn sm" onClick={onClose} disabled={busy}>取消</button>
      <button type="button" className="btn sm primary" disabled={!eligible || busy}
        onClick={() => onConfirm(taskId, relation)}>{busy ? "正在关联…" : "确认关联"}</button></>}>
    <div className="feature-task-trace-picker">
      {query.kind === "loading" && <p role="status">正在读取项目任务…</p>}
      {query.kind === "error" && <p role="alert">任务读取失败：{query.message} <button className="btn sm" onClick={reload}>重试</button></p>}
      {query.kind === "ready" && <>
        <label>搜索任务<input className="input" value={filter} onChange={(event) => setFilter(event.target.value)} disabled={busy} /></label>
        <Select ariaLabel="选择项目任务" value={eligible ? taskId : ""} onChange={setTaskId} disabled={busy}
          placeholder="选择任务" options={matching.map((task) => ({ value: task.id, label: task.title }))} />
        {!matching.length && <p>暂无可选任务。未归属的任务请先通过项目工作空间的「任务关联」入口关联。</p>}
        {eligible && <Select ariaLabel="选择关系类型" value={relation} disabled={busy}
          onChange={(value) => setRelation(value as FeatureTaskRelation)} options={featureTaskRelations.map((x) => ({ ...x }))} />}
      </>}
      {failure && <p role="alert">{failure}</p>}
    </div>
  </Dialog>;
}

