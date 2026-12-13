import { useId, useLayoutEffect, useRef, useState } from "react";
import { Dialog, Select } from "../ui";
import { createFeatureTask, featureTaskRelations, relationLabel, type CreateFeatureTaskRequest,
  type CreatedFeatureTask, type FeatureTaskRelation } from "../../lib/featureTaskLinks";
import { queryLifecycleObject } from "../../lib/developmentLifecycle";
import { errorMessage, normalizeError } from "../../lib/errors";
import { createRequestId } from "../../lib/projectHub/requestId";
import { useTasksStore } from "../../store/useTasksStore";
import "./feature-task-links.css";

// 同一任务可以有多种关系，只有不同任务重名时才需要额外展示编号。
export function ambiguousTaskTitles(tasks: Array<[string, string]>) {
  const ids = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const [title, id] of tasks) {
    if (ids.has(title) && ids.get(title) !== id) duplicates.add(title);
    ids.set(title, id);
  }
  return duplicates;
}

interface Props {
  workspaceProjectId: string; planningProjectId: string; planningProjectTitle?: string;
  featureId: string; featureTitle: string; featureRevision: number;
  disabled?: boolean; refreshOnClose?: boolean; onSaved: () => void; onOpen: (taskId: string) => void;
}

export function FeatureTaskCreateButton(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn small" disabled={props.disabled} onClick={() => setOpen(true)}>拆分任务</button>
    {open && <FeatureTaskCreateDialog {...props} onClose={() => setOpen(false)} />}
  </>;
}

function FeatureTaskCreateDialog({ workspaceProjectId, planningProjectId, planningProjectTitle,
  featureId, featureTitle, featureRevision, refreshOnClose, onClose, onSaved, onOpen }: Props & { onClose: () => void }) {
  const formId = useId();
  const [source, setSource] = useState({ featureTitle, planningProjectTitle, revision: featureRevision });
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("2");
  const [relation, setRelation] = useState<FeatureTaskRelation>("implements");
  const [receipt, setReceipt] = useState<CreatedFeatureTask | null>(null);
  const [pending, setPending] = useState<CreateFeatureTaskRequest | null>(null);
  const [conflict, setConflict] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState<"title" | "description" | null>(null);
  const working = useRef(false);
  const mounted = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const locked = busy || !!pending || blocked;
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    if (error || receipt) feedback.current?.focus();
  }, [error, receipt]);

  function finish() {
    if (working.current) return;
    // 统一详情刷新会卸载当前弹窗，必须等用户处理完回执后再刷新。
    if (pending || blocked || (receipt && refreshOnClose)) onSaved();
    onClose();
  }

  async function recheck() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const { item } = await queryLifecycleObject({ workspaceProjectId, planningProjectId, kind: "feature", id: featureId });
      if (!mounted.current) return;
      if (item.ref.workspaceProjectId !== workspaceProjectId || item.ref.planningProjectId !== planningProjectId
        || item.ref.kind !== "feature" || item.ref.id !== featureId || typeof item.nativeRevision !== "number") {
        throw new Error("无法确认原功能和所属计划，请重新打开功能详情。");
      }
      setSource({ featureTitle: item.title, planningProjectTitle: item.planningProjectTitle ?? planningProjectTitle, revision: item.nativeRevision });
      setConflict(false);
      if (item.archived) { setBlocked(true); setError("功能或所属计划已归档，只能查看。"); }
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  }

  async function submit() {
    if (working.current || conflict || blocked || receipt) return;
    if (!title.trim() || [...title.trim()].length > 200) {
      setInvalid("title"); titleField.current?.focus(); return;
    }
    if ([...description.trim()].length > 20000) {
      setInvalid("description"); descriptionField.current?.focus(); return;
    }
    const request = pending ?? { workspaceProjectId, planningProjectId, featureId, expectedFeatureRevision: source.revision,
      operationId: createRequestId(), title: title.trim(), description: description.trim(), priority: Number(priority), relation };
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await createFeatureTask(request);
      if (!result?.taskId?.trim() || !result.linkId?.trim() || typeof result.replayed !== "boolean") {
        throw new Error("未收到完整的任务关联回执。");
      }
      if (!mounted.current) return;
      setPending(null);
      setReceipt(result);
    } catch (cause) {
      if (!mounted.current) return;
      const problem = normalizeError(cause);
      const rejected = ["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED", "PERMISSION_REQUIRED"].includes(problem.code);
      if (pending && rejected) {
        setPending(null); setBlocked(true);
        setError(`${problem.message}。请返回功能核对关联任务，避免重复创建。`);
      } else if (!rejected) {
        setPending(request);
        setError(`尚未确认创建结果，请重试原请求，避免重复创建。${problem.message}`);
      } else {
        setConflict(problem.code !== "VALIDATION_ERROR");
        setError(problem.message);
      }
      return;
    } finally { working.current = false; if (mounted.current) setBusy(false); }
    // 全局任务按当前筛选重新读取。读取失败由任务面板呈现，不撤销创建回执。
    void useTasksStore.getState().refresh();
    if (!refreshOnClose) onSaved();
  }

  return <Dialog open title={receipt ? "已创建并关联任务" : "拆分研发任务"} onClose={finish}
    dismissOnScrim={false} panelClassName="feature-task-dialog"
    footer={receipt ? <>
      <button type="button" className="btn primary" onClick={() => { finish(); onOpen(receipt.taskId); }}>打开任务详情</button>
      <button type="button" className="btn" onClick={finish}>完成</button>
    </> : <>
      {/* 核对返回时不能把本次点击的按钮复用成提交按钮，否则浏览器可能继续执行表单提交。 */}
      {conflict ? <button key="recheck" type="button" className="btn primary" disabled={busy} onClick={() => void recheck()}>
        {busy ? "正在核对…" : "重新核对功能"}</button> :
        !blocked && <button key="create" type="submit" form={formId} className="btn primary" disabled={busy}>
          {busy ? "正在创建…" : pending ? "重试原请求" : "创建并关联"}</button>}
      <button type="button" className="btn" disabled={busy} onClick={finish}>{pending || blocked ? "返回功能核对" : "取消"}</button>
    </>}>
    <div className="feature-task-context">
      <span>所属计划 · {source.planningProjectTitle || planningProjectId}</span>
      <strong>来源功能 · {source.featureTitle}</strong>
    </div>
    {receipt ? <div className="feature-task-result">
      <p ref={feedback} tabIndex={-1} role="status">{relationLabel(relation)} · <strong>{title.trim()}</strong></p>
      <span>任务编号 · {receipt.taskId}</span>
    </div> : <form id={formId} className="feature-task-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p>在全局任务中创建一条任务并关联到此功能，功能状态和步骤保持不变。</p>
      {source.revision !== featureRevision && <p role="status">已重新读取功能，请核对后再创建。</p>}
      {error && <p role="alert" ref={feedback} tabIndex={-1}>{error}</p>}
      <label>任务标题<input className="input" ref={titleField} data-autofocus aria-required="true"
        disabled={locked} value={title} placeholder="要完成的具体工作"
        aria-invalid={invalid === "title"} aria-describedby={invalid === "title" ? formId + "-error" : undefined}
        onChange={event => { setTitle(event.target.value); setInvalid(null); }} /></label>
      {invalid === "title" && <p role="alert" id={formId + "-error"}>{title.trim() ? "任务标题不能超过 200 个字。" : "请填写任务标题。"}</p>}
      <label>任务说明<textarea className="input" ref={descriptionField} rows={3} disabled={locked} value={description}
        placeholder="选填，可写下工作范围和完成标准" aria-invalid={invalid === "description"}
        aria-describedby={invalid === "description" ? formId + "-error" : undefined}
        onChange={event => { setDescription(event.target.value); setInvalid(null); }} /></label>
      {invalid === "description" && <p role="alert" id={formId + "-error"}>任务说明不能超过 20000 个字。</p>}
      <div className="feature-task-options">
        <div>优先级<Select block ariaLabel="优先级" value={priority} onChange={setPriority} disabled={locked}
          options={["P0 紧急", "P1 高", "P2 中", "P3 低"].map((label, value) => ({ value: String(value), label }))} /></div>
        <div>任务关系<Select block ariaLabel="任务关系" value={relation} disabled={locked}
          onChange={setRelation} options={featureTaskRelations} /></div>
      </div>
    </form>}
  </Dialog>;
}
