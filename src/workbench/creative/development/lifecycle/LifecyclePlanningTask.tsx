import { useEffect, useRef, useState } from "react";
import { Dialog, Select } from "../../../../components/ui";
import { AppError, errorMessage } from "../../../../lib/errors";
import { describeRecurrence, fromLocalInputValue, toLocalInputValue } from "../../../../lib/format";
import { lifecycleRefKey, queryLifecycleObject, writeLifecycleItem, type LifecycleDetail, type LifecycleItemWrite } from "../../../../lib/developmentLifecycle";
import { WorkbenchDetailFacts } from "../../../pageDetail";
import { LifecycleArchivedTaskSource } from "./LifecycleArchivedTaskSource";

export const FEATURE_MOVE = {
  planned: "待开始", in_progress: "进行中", review: "评审中", completed: "已完成", blocked: "受阻", paused: "已暂停",
} as const;
type FeatureStatus = keyof typeof FEATURE_MOVE;
export type ItemMove = FeatureStatus | "pending";
type Mode = "edit" | "taskStatus" | "featureStatus";

function snapshot(detail: LifecycleDetail) {
  const { item, fields } = detail;
  const task = fields?.kind === "task";
  return {
    title: item.title, description: detail.description, priority: String(task ? fields.task.priority : item.priority?.raw ?? "P2"),
    due: task ? toLocalInputValue(item.dueAt) : item.dueAt ?? "",
    acceptance: fields?.kind === "feature" ? fields.acceptanceCriteria : "",
    phase: fields?.kind === "feature" ? fields.milestoneId ?? "" : "",
    status: item.nativeStatus.value,
  };
}

interface PlanningTaskProps {
  detail: LifecycleDetail;
  readOnly: boolean;
  onChanged: () => void;
  onSource?: () => void;
  initialMove?: ItemMove;
}

export function LifecyclePlanningTask(props: PlanningTaskProps) {
  const ref = props.detail.item.ref;
  return <ScopedPlanningTask key={JSON.stringify([lifecycleRefKey(ref), ref.planningProjectId])} {...props} />;
}

function ScopedPlanningTask({ detail, readOnly, onChanged, onSource, initialMove }: PlanningTaskProps) {
  const { fields, item } = detail;
  const movable = initialMove && item.actions.some(({ id, enabled }) => id === initialMove && enabled)
    && initialMove !== item.nativeStatus.value;
  const [mode, setMode] = useState<Mode | null>(null);
  const [viewArchivedTask, setViewArchivedTask] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  // Open the action after the parent detail dialog has taken focus.
  useEffect(() => {
    if (!movable) return;
    host.current?.closest<HTMLElement>(".ui-dialog")?.focus({preventScroll:true});
    setMode(fields?.kind === "feature" ? "featureStatus" : "taskStatus");
  }, [fields?.kind, movable]);
  if (!fields) return null;
  const canWrite = !readOnly && !item.archived
    && (fields.kind === "feature" ? typeof item.nativeRevision === "number" : typeof item.nativeRevision === "string" && fields.writableSource);
  const task = fields.kind === "task" ? fields.task : null;
  const readOnlyTask = fields.kind === "task" && (readOnly || item.archived || !fields.writableSource) ? fields.task : null;
  const statusAction = item.nativeStatus.value === "completed" ? "pending" : task?.recurrence ? "completeOccurrence" : "completed";
  const canChangeStatus = item.actions.some(({ id, enabled }) => id === statusAction && enabled);
  const statusLabel = item.nativeStatus.value === "completed" ? "重新打开任务" : task?.recurrence ? "完成当前期次" : "完成任务";
  return <section className="lifecycle-detail-body" aria-label={task ? "任务详情" : "功能详情"}>
    {fields.kind === "feature" && <WorkbenchDetailFacts rows={[
      { label: "验收标准", value: fields.acceptanceCriteria || "未填写" },
      { label: "阶段或里程碑", value: fields.milestones.find(({ id }) => id === fields.milestoneId)?.title ?? "未关联" },
    ]} />}
    {task && <WorkbenchDetailFacts rows={[
      { label: "分类", value: task.category || "未分类" },
      { label: "标签", value: task.tags.join("、") || "无" },
      { label: "提醒时间", value: task.remind_at ?? "未设置" },
      { label: "重复规则", value: task.recurrence ? describeRecurrence(task.recurrence) : "不重复" },
      { label: "本项目关联 Agent 会话", value: fields.kind === "task" && fields.projectAgentCount != null
        ? String(fields.projectAgentCount) : "未读取" },
    ]} />}
    {fields.kind === "task" && !fields.writableSource && !readOnly && <p role="status">仅有历史或手工证据关联，不能在本项目编辑这项全局任务。</p>}
    <div className="lifecycle-actions" ref={host}>
      {canWrite && <button className="btn small" type="button" onClick={() => setMode("edit")}>{task ? "编辑任务" : "编辑功能"}</button>}
      {canWrite && task && canChangeStatus && <button className="btn small" type="button" onClick={() => setMode("taskStatus")}>{statusLabel}</button>}
      {readOnlyTask && <button className="btn ghost small" type="button" onClick={() => setViewArchivedTask(true)}>
        查看任务来源与 Agent 记录（只读）
      </button>}
      {onSource && !readOnlyTask && <button className="btn ghost small" type="button" onClick={onSource}>
        {task ? "打开任务来源与 Agent 记录" : "前往功能规划"}
      </button>}
    </div>
    {readOnlyTask && viewArchivedTask && <LifecycleArchivedTaskSource key={JSON.stringify([lifecycleRefKey(item.ref), item.ref.planningProjectId])}
      target={item.ref} task={readOnlyTask} onClose={() => setViewArchivedTask(false)} />}
    {canWrite && mode && <ItemEditor detail={detail} mode={mode} initialMove={initialMove}
      onClose={() => setMode(null)} onChanged={() => { setMode(null); onChanged(); }} />}
  </section>;
}

function ItemEditor({ detail, mode, initialMove, onClose, onChanged }: {
  detail: LifecycleDetail; mode: Mode; initialMove?: ItemMove; onClose: () => void; onChanged: () => void;
}) {
  const [base, setBase] = useState(detail);
  const [draft, setDraft] = useState(() => snapshot(detail));
  const [failure, setFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [allowed, setAllowed] = useState(true);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const baseline = snapshot(base);
  const task = base.fields?.kind === "task";
  const [targetStatus] = useState(() => task ? initialMove === "pending" || initialMove === "completed" ? initialMove
    : baseline.status === "completed" ? "pending" : "completed" : null);
  const taskStatusLabel = targetStatus === "pending" ? "重新打开任务"
    : base.fields?.kind === "task" && base.fields.task.recurrence ? "完成当前期次" : "完成任务";
  const title = mode === "taskStatus" ? taskStatusLabel : mode === "featureStatus" ? "确认功能状态" : task ? "编辑任务" : "编辑功能";
  const utcDue = task && draft.due ? fromLocalInputValue(draft.due) : null;
  // A spring-forward gap can silently normalize to the next hour in Date.
  const invalidDue = task && draft.due !== baseline.due && Boolean(draft.due)
    && (!utcDue || toLocalInputValue(utcDue) !== draft.due);
  const hasChanges = mode !== "edit" || (Object.keys(draft) as (keyof typeof draft)[]).some((key) => draft[key] !== baseline[key]);
  const mixedCompletion = !task && mode === "edit" && draft.status === "completed"
    && (Object.keys(draft) as (keyof typeof draft)[]).some((key) => key !== "status" && draft[key] !== baseline[key]);
  const update = (name: keyof typeof draft, value: string) => setDraft((previous) => ({ ...previous, [name]: value }));

  async function run(operation: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setFailure(null);
    try { await operation(); }
    catch (cause) {
      setFailure(errorMessage(cause));
      if (cause instanceof AppError && cause.code === "CONFLICT") setConflict(true);
    } finally { lock.current = false; setBusy(false); }
  }

  function submit() {
    const revision = base.item.nativeRevision;
    if (!allowed || conflict || !hasChanges || revision === null || !draft.title.trim() || invalidDue || mixedCompletion) return;
    const common = {
      title: draft.title === baseline.title ? undefined : draft.title,
      description: draft.description === baseline.description ? undefined : draft.description,
    };
    let request: LifecycleItemWrite;
    if (mode === "taskStatus" && targetStatus) request = { kind: "taskStatus", status: targetStatus };
    else if (mode === "featureStatus" && initialMove && initialMove !== "pending") request = { kind: "feature", patch: { status: initialMove } };
    else if (task) request = { kind: "task", patch: { ...common,
      priority: draft.priority === baseline.priority ? undefined : Number(draft.priority),
      due_at: draft.due === baseline.due ? undefined : utcDue } };
    else request = { kind: "feature", patch: { ...common,
      priority: draft.priority === baseline.priority ? undefined : draft.priority,
      status: draft.status === baseline.status ? undefined : draft.status,
      acceptance_criteria: draft.acceptance === baseline.acceptance ? undefined : draft.acceptance,
      milestone_id: draft.phase === baseline.phase ? undefined : draft.phase || null,
      target_date: draft.due === baseline.due ? undefined : draft.due || null } };
    void run(async () => { await writeLifecycleItem(base.item.ref, revision, request); if (mounted.current) onChanged(); });
  }

  function refresh() {
    void run(async () => {
      const next = await queryLifecycleObject(base.item.ref);
      if (lifecycleRefKey(next.item.ref) !== lifecycleRefKey(base.item.ref)
          || next.item.ref.planningProjectId !== base.item.ref.planningProjectId
          || next.fields?.kind !== base.fields?.kind) throw new Error("工作项范围已变化");
      const nextDraft = snapshot(next);
      for (const key of Object.keys(draft) as (keyof typeof draft)[]) {
        if (draft[key] !== baseline[key]) nextDraft[key] = draft[key];
      }
      setBase(next); setDraft(nextDraft); setConflict(false);
      const canContinue = !next.item.archived && (next.fields?.kind !== "task" || next.fields.writableSource);
      const wasRecurring = base.fields?.kind === "task" && Boolean(base.fields.task.recurrence);
      const isRecurring = next.fields?.kind === "task" && Boolean(next.fields.task.recurrence);
      setAllowed(canContinue);
      if (!canContinue) setFailure("工作项已变为只读，未保存的输入仍保留。");
      else if (mode === "taskStatus" && (next.item.nativeStatus.value !== base.item.nativeStatus.value
        || wasRecurring !== isRecurring
        || ((wasRecurring || isRecurring) && next.item.nativeRevision !== base.item.nativeRevision))) {
        setAllowed(false); setFailure("任务状态或期次已更新。请关闭确认框并刷新详情，再决定是否操作。");
      }
    });
  }

  return <Dialog open title={title} onClose={() => !lock.current && onClose()} footer={
    <button className="btn primary" type="button" disabled={busy || conflict || !allowed || !hasChanges || !draft.title.trim() || invalidDue || mixedCompletion}
      onClick={submit}>{busy ? "处理中…" : "确认"}</button>}>
    <div className="collab-create-form">
      {mode === "taskStatus" && <p>{base.item.title} · {taskStatusLabel}。这是全局任务，所有项目将看到同一状态。</p>}
      {mode === "featureStatus" && initialMove && initialMove !== "pending" && <p>{base.item.title}：{base.item.nativeStatus.label} → {FEATURE_MOVE[initialMove]}。</p>}
      {mode === "edit" && <>
        {task && <p>这是全局任务。本次编辑将同步影响引用它的其他项目。</p>}
        <label>标题<input className="input" value={draft.title} disabled={busy} onChange={(e) => update("title", e.target.value)} /></label>
        <label>描述<textarea className="input" rows={3} value={draft.description} disabled={busy} onChange={(e) => update("description", e.target.value)} /></label>
        <label>优先级<Select ariaLabel="优先级" value={draft.priority} onChange={(value) => update("priority", value)} disabled={busy}
          options={(task ? ["0", "1", "2", "3"] : ["P0", "P1", "P2"]).map((value) => ({ value, label: task ? `P${value}` : value }))} /></label>
        <label>{task ? "截止时间" : "目标日期"}<input className="input" type={task ? "datetime-local" : "date"} value={draft.due}
          disabled={busy} onChange={(e) => update("due", e.target.value)} /></label>
        {base.fields?.kind === "feature" && <>
          <label>验收标准<textarea className="input" rows={3} value={draft.acceptance} disabled={busy} onChange={(e) => update("acceptance", e.target.value)} /></label>
          <label>阶段或里程碑<Select ariaLabel="阶段或里程碑" value={draft.phase} onChange={(value) => update("phase", value)} disabled={busy}
            options={[{ value: "", label: "未关联" }, ...base.fields.milestones.map(({ id, title: name, kind }) => ({
              value: id, label: `${kind === "phase" ? "阶段" : "里程碑"} · ${name}`,
            }))]} /></label>
          <label>功能状态<Select ariaLabel="功能状态" value={draft.status} onChange={(value) => update("status", value)} disabled={busy}
            options={Object.entries(FEATURE_MOVE).map(([value, label]) => ({ value, label }))} /></label>
        </>}
      </>}
      {mixedCompletion ? <p role="alert">请先切换到未完成状态保存修改，再重新验收并标记完成。</p>
        : !task && (mode === "edit" || initialMove === "completed") && <p>标记完成前，请先完成全部关联任务，再到质量页逐项验收。最新验收必须全部通过。</p>}
      {invalidDue && <p role="alert">截止时间无效或在本地时区不存在，请检查日期和时间。</p>}
      {failure && <p role="alert">{failure}</p>}
      {conflict && <button type="button" className="btn" disabled={busy} onClick={refresh}>读取最新版本并保留输入</button>}
    </div>
  </Dialog>;
}

