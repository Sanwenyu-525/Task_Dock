import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog, Dialog, Select } from "../ui";
import { fetchTask, projectHubGetProject, type ProjectHubTask } from "../../lib/bridge";
import { addFeatureTaskLink, featureTaskRelations, listFeatureTaskLinks, relationLabel,
  removeFeatureTaskLink, type FeatureTaskLink, type FeatureTaskRelation } from "../../lib/featureTaskLinks";
import { useFeatureTaskQuery } from "../../hooks/useFeatureTaskQuery";
import { errorMessage } from "../../lib/errors";
import { duplicateTaskTitles, taskCode, taskLabel } from "../../lib/taskDisplay";
import { formatTaskDay, taskPriorityLabel } from "../../workbench/projectPanelText";
import { useUiStore } from "../../store/useUiStore";
import { ambiguousTaskTitles, FeatureTaskCreateButton } from "./FeatureTaskCreateDialog";
import { usePendingFeatureTaskCreation } from "./featureTaskCreationPending";
import { TaskExecutionButton } from "../../workbench/creative/development/TaskExecutionButton";
import "./feature-task-links.css";

const taskStatus = (value: string) => ({ pending: "待办", completed: "已完成", in_progress: "进行中", cancelled: "已取消" } as Record<string, string>)[value] ?? value;

interface FeatureTaskLinksProps {
  workspaceProjectId: string; planId: string; featureId: string; readOnly: boolean;
  featureTitle?: string; planningProjectTitle?: string; featureRevision?: number;
}

export function FeatureTaskLinks(props: FeatureTaskLinksProps) {
  return <ScopedFeatureTaskLinks key={JSON.stringify([props.workspaceProjectId, props.planId, props.featureId])} {...props} />;
}

function ScopedFeatureTaskLinks({ workspaceProjectId, planId, featureId, readOnly,
  featureTitle, planningProjectTitle, featureRevision }: FeatureTaskLinksProps) {
  const scope = JSON.stringify([workspaceProjectId, featureId]);
  const { pending: pendingCreation } = usePendingFeatureTaskCreation({ workspaceProjectId, planningProjectId: planId, featureId });
  const load = useCallback(() => listFeatureTaskLinks(workspaceProjectId, featureId), [workspaceProjectId, featureId]);
  const { query, reload } = useFeatureTaskQuery(scope, load);
  const duplicates = ambiguousTaskTitles(query.rows.map(item => [item.task_title, item.task_id]));
  const linkedLabel = (item: FeatureTaskLink) => taskLabel(item.task_title, item.task_id, duplicates.has(item.task_title));
  const listId = useId();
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
      if (task.id !== taskId) throw new Error("读取的任务与所选任务不一致，请刷新后重试。");
      if (alive.current && taskOpenSequence.current === intent) openContext(task, workspaceProjectId);
    } catch (cause) {
      if (alive.current && taskOpenSequence.current === intent) setFailure(errorMessage(cause));
    }
  }

  return <section className="planning-detail-block feature-task-trace" aria-label="关联研发任务">
    <div className="feature-task-trace-head"><h4>关联研发任务</h4>
      {readOnly && !pendingCreation ? <span>归档只读</span> : <div className="feature-task-actions">
        {readOnly && <span>归档只读</span>}
        {(pendingCreation || featureTitle && typeof featureRevision === "number") && <FeatureTaskCreateButton
          workspaceProjectId={workspaceProjectId} planningProjectId={planId} planningProjectTitle={planningProjectTitle}
          featureId={featureId} featureTitle={featureTitle ?? featureId} featureRevision={featureRevision} disabled={busy}
          readOnly={readOnly || !featureTitle || typeof featureRevision !== "number"} onSaved={reload} onOpen={openTask} />}
        {!readOnly && <button type="button" className="btn sm" disabled={busy}
          onClick={() => { setFailure(null); setPicker(true); }}>关联已有任务</button>}
      </div>}
    </div>
    {query.kind === "loading" && <p role="status">正在读取关联研发任务…</p>}
    {query.kind === "error" && <p role="alert">读取失败：{query.message} <button type="button" className="btn sm" onClick={reload}>重试</button></p>}
    {query.kind === "ready" && (query.rows.length ? <ul className="feature-task-trace-list">
      {query.rows.map((item) => {
        const label = linkedLabel(item);
        const sourceId = duplicates.has(item.task_title) ? `${listId}-${item.id}` : undefined;
        return <li key={item.id} className="feature-task-row">
          <div className="feature-task-summary">
            <button className="btn sm feature-task-trace-title" type="button" aria-describedby={sourceId}
              onClick={() => void openTask(item.task_id)} aria-label={`打开任务详情：${label}`}>{label}</button>
            <span>{relationLabel(item.relation)} · {taskStatus(item.task_status)} · {item.task_priority === 0 ? "紧急" : taskPriorityLabel(item.task_priority)}{item.task_due_at ? ` · ${formatTaskDay(item.task_due_at)}` : ""}</span>
            {sourceId && <span id={sourceId}>关联功能 · {featureTitle || featureId}</span>}
          </div>
          <div className="feature-task-actions">
            {typeof featureRevision === "number" && <TaskExecutionButton workspaceProjectId={workspaceProjectId}
              taskId={item.task_id} title={label} readOnly={readOnly} disabled={busy} describedBy={sourceId} />}
            {!readOnly && <button className="btn sm" type="button" disabled={busy} aria-describedby={sourceId}
              onClick={() => { setFailure(null); setRemove(item); }}
              aria-label={`解除${label}的${relationLabel(item.relation)}关系`}>解除</button>}
          </div>
        </li>;
      })}
    </ul> : <p className="planning-section-empty">暂无关联研发任务。</p>)}
    {!picker && !remove && failure && <p role="alert">{failure}</p>}
    {picker && !readOnly && <TaskPicker workspaceProjectId={workspaceProjectId} failure={failure} busy={busy}
      onClose={() => { if (!busy) { setPicker(false); setFailure(null); } }}
      onConfirm={(taskId, relation) => void write(
        () => addFeatureTaskLink({ workspaceProjectId, featureId, taskId, relation }),
        () => setPicker(false),
      )} />}
    {remove && !readOnly && <ConfirmDialog open busy={busy} danger title="解除指定功能关系"
      detail={<>{linkedLabel(remove)} · {relationLabel(remove.relation)}
        {duplicates.has(remove.task_title) && <> · 关联功能 {featureTitle || featureId} · 任务编号 {remove.task_id}</>}
        {failure && <> <span role="alert">{failure}</span></>}</>}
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
    return [...new Map(snapshot.tasks.map((task) => [task.id, task])).values()].map(task => ({
      ...task, projectName: snapshot.project.name || workspaceProjectId,
    }));
  }, [workspaceProjectId]);
  const { query, reload } = useFeatureTaskQuery<ProjectHubTask & { projectName: string }>(workspaceProjectId, load);
  const searchInput = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState("");
  const [taskId, setTaskId] = useState("");
  const [relation, setRelation] = useState<FeatureTaskRelation>("implements");
  const duplicates = duplicateTaskTitles(query.rows.map(task => task.title));
  const keyword = filter.trim().toLowerCase();
  const matching = query.rows.filter(row => row.title.toLowerCase().includes(keyword) || `#${row.id}`.toLowerCase().includes(keyword));
  const eligible = matching.find(task => task.id === taskId);
  return <Dialog open title="关联已有研发任务" onClose={onClose} dismissOnScrim={!busy}
    footer={<><button type="button" className="btn sm primary" disabled={!eligible || busy}
        onClick={() => onConfirm(taskId, relation)}>{busy ? "正在关联…" : "确认关联"}</button>
      <button type="button" className="btn sm" onClick={onClose} disabled={busy}>取消</button></>}>
    <div className="feature-task-trace-picker">
      {query.kind === "loading" && <p role="status">正在读取项目任务…</p>}
      {query.kind === "error" && <p role="alert">任务读取失败：{query.message} <button className="btn sm" onClick={reload}>重试</button></p>}
      {query.kind === "ready" && <>
        {query.rows.length ? <label>搜索任务<input className="input" ref={searchInput} placeholder="标题或编号"
          value={filter} onChange={(event) => setFilter(event.target.value)} disabled={busy} /></label>
          : <p>暂无可选任务。未归属的任务请先通过项目工作空间的「任务关联」入口关联。</p>}
        {matching.length > 0 && <Select ariaLabel="选择项目任务" value={eligible ? taskId : ""} onChange={setTaskId} disabled={busy}
          placeholder="选择任务" options={matching.map((task) => ({
            value: task.id, label: task.title,
            hint: duplicates.has(task.title) ? `#${taskCode(task.id)} · ${task.projectName}` : undefined,
          }))} />}
        {query.rows.length > 0 && !matching.length && <div role="status">没有匹配的任务。
          <button type="button" className="btn sm" disabled={busy}
            onClick={() => { setFilter(""); searchInput.current?.focus(); }}>清空搜索</button>
        </div>}
        {eligible && duplicates.has(eligible.title) && <span role="status">
          已选 {taskLabel(eligible.title, eligible.id, true)} · {eligible.projectName}
        </span>}
        {eligible && <Select ariaLabel="选择关系类型" value={relation} disabled={busy}
          onChange={(value) => setRelation(value as FeatureTaskRelation)} options={featureTaskRelations.map((x) => ({ ...x }))} />}
      </>}
      {failure && <p role="alert">{failure}</p>}
    </div>
  </Dialog>;
}

