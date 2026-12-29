import { useId, useLayoutEffect, useRef, useState } from "react";
import { Dialog, Select } from "../ui";
import { featureTaskRelations, relationLabel, type FeatureTaskRelation } from "../../lib/featureTaskLinks";
import { queryLifecycleObject } from "../../lib/developmentLifecycle";
import { errorMessage } from "../../lib/errors";
import { hasCurrentFeatureTaskRelation, usePendingFeatureTaskCreation } from "./featureTaskCreationPending";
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
  featureId: string; featureTitle: string; featureRevision?: number;
  readOnly?: boolean; disabled?: boolean; refreshOnClose?: boolean; onSaved: () => void; onOpen: (taskId: string) => void;
}
const rejectedCodes = ["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED", "PERMISSION_REQUIRED"];

export function FeatureTaskCreateButton(props: Props) {
  const [open, setOpen] = useState(false);
  const scope = { workspaceProjectId: props.workspaceProjectId, planningProjectId: props.planningProjectId,
    featureId: props.featureId };
  const { pending } = usePendingFeatureTaskCreation(scope);
  if (!pending && (props.readOnly || typeof props.featureRevision !== "number")) return null;
  return <>
    <button type="button" className="btn small" disabled={Boolean(props.disabled && !pending)} onClick={() => setOpen(true)}>
      {pending?.phase === "committed" ? "查看拆分任务回执" : pending ? "核对拆分任务回执" : "拆分任务"}</button>
    {open && <FeatureTaskCreateDialog key={JSON.stringify([scope.workspaceProjectId, scope.planningProjectId, scope.featureId])}
      {...props} onClose={() => setOpen(false)} />}
  </>;
}

function FeatureTaskCreateDialog({ workspaceProjectId, planningProjectId, planningProjectTitle,
  featureId, featureTitle, featureRevision, refreshOnClose, readOnly = false, disabled = false,
  onClose, onSaved, onOpen }: Props & { onClose: () => void }) {
  const formId = useId();
  const scope = { workspaceProjectId, planningProjectId, featureId };
  const { pending, store } = usePendingFeatureTaskCreation(scope);
  const [source, setSource] = useState({ featureTitle, planningProjectTitle, revision: featureRevision });
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("2");
  const [relation, setRelation] = useState<FeatureTaskRelation>("implements");
  const [directSuccess, setDirectSuccess] = useState(false);
  const [currentRelation, setCurrentRelation] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState<"title" | "description" | null>(null);
  const working = useRef(false);
  const mounted = useRef(false);
  const notified = useRef(false);
  const tasksRefreshed = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const receipt = pending?.phase === "committed" ? pending.historicalReceipt : null;
  const busy = reading || pending?.phase === "writing" || pending?.phase === "checking";
  const rejectedReplay = Boolean(pending?.phase === "unknown" && pending.error && !pending.error.legacy
    && rejectedCodes.includes(pending.error.code));
  const shown = pending?.original ?? { title, description, priority: Number(priority), relation };
  const canWrite = !readOnly && !disabled && !blocked && typeof source.revision === "number";
  const locked = busy || Boolean(pending) || !canWrite;
  const showFailure = pending?.error ? `${errorMessage(pending.error)}。${rejectedReplay ? "请返回功能核对关联任务，避免重复创建。" : "尚未确认创建结果，请核对或精确重试原请求。"}` : error;
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    if (showFailure || receipt) feedback.current?.focus();
  }, [showFailure, receipt]);

  function notifySaved() {
    if (!notified.current) { notified.current = true; onSaved(); }
  }
  function refreshTasks() {
    if (!tasksRefreshed.current) { tasksRefreshed.current = true; void useTasksStore.getState().refresh(); }
  }

  function acknowledgeAndClose() {
    // Unknown requests survive closing either entrance. Refresh the visible
    // feature as before, but only acknowledging a known receipt clears it.
    if (pending?.phase === "committed") {
      store.acknowledge(scope, pending.original.operationId);
      if (!directSuccess) refreshTasks();
      if (refreshOnClose || !directSuccess) notifySaved();
    } else if (pending || blocked) notifySaved();
    onClose();
  }
  function finish() { if (!working.current && !busy) acknowledgeAndClose(); }

  async function recheck() {
    if (working.current) return;
    working.current = true;
    setReading(true); setError("");
    try {
      const { item } = await queryLifecycleObject({ workspaceProjectId, planningProjectId, kind: "feature", id: featureId });
      if (!mounted.current) return;
      if (item.ref.workspaceProjectId !== workspaceProjectId || item.ref.planningProjectId !== planningProjectId
        || item.ref.kind !== "feature" || item.ref.id !== featureId || typeof item.nativeRevision !== "number") {
        throw new Error("无法确认原功能和所属计划，请重新打开功能详情。");
      }
      setSource({ featureTitle: item.title, planningProjectTitle: item.planningProjectTitle ?? planningProjectTitle, revision: item.nativeRevision });
      setConflict(false);
      if (item.archived || readOnly) { setBlocked(true); setError("功能或所属计划已归档，只能查看。"); }
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { working.current = false; if (mounted.current) setReading(false); }
  }

  async function submit() {
    if (working.current || !canWrite || conflict || receipt || rejectedReplay || busy) return;
    if (!pending && (!title.trim() || [...title.trim()].length > 200)) {
      setInvalid("title"); titleField.current?.focus(); return;
    }
    if (!pending && [...description.trim()].length > 20000) {
      setInvalid("description"); descriptionField.current?.focus(); return;
    }
    if (typeof source.revision !== "number") return;
    setError("");
    const result = pending ? await store.retry(scope) : await store.start(scope, {
      ...scope, expectedFeatureRevision: source.revision, title: title.trim(), description: description.trim(),
      priority: Number(priority), relation,
    });
    if (!mounted.current) return;
    if (result.state === "saved") {
      setDirectSuccess(true);
      // Preserve the direct response behavior: refresh global tasks once and
      // defer unified-detail refresh until the user handles the result.
      refreshTasks();
      if (!refreshOnClose) notifySaved();
    } else if (result.state === "failed" && !result.uncertain) {
      setConflict(result.error.code !== "VALIDATION_ERROR");
      setError(result.error.message);
    }
  }

  async function check() {
    const original = pending?.original;
    if (!original || busy || working.current) return;
    setError("");
    const outcome = await store.check(scope);
    if (!mounted.current) return;
    if (outcome === "committed") refreshTasks();
    if (outcome === "revisionChanged") {
      // Only exact conflict + newer CAS + repeat NotObserved unlocks an
      // explicit new request. Restore every original field before rechecking.
      setTitle(original.title); setDescription(original.description); setPriority(String(original.priority));
      setRelation(original.relation); setConflict(true);
      await recheck();
    }
  }

  async function checkCurrent(openAfterCheck = false) {
    if (!receipt || !pending || working.current || busy) return;
    working.current = true; setReading(true); setError(""); setCurrentRelation(false);
    try {
      const exists = await hasCurrentFeatureTaskRelation(pending);
      if (!mounted.current) return;
      setCurrentRelation(exists);
      if (!exists) setError("原任务或原关联已不存在。历史创建回执仍保留，不会打开替代任务。");
      else if (openAfterCheck) {
        // Recheck the live link again at the actual navigation click, not only
        // when the historical receipt was originally inspected.
        acknowledgeAndClose(); onOpen(receipt.taskId);
      }
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { working.current = false; if (mounted.current) setReading(false); }
  }

  return <Dialog open title={receipt ? directSuccess ? "已创建并关联任务" : "已核对任务创建回执" : "拆分研发任务"} onClose={finish}
    dismissOnScrim={false} panelClassName="feature-task-dialog"
    footer={receipt ? <>
      {directSuccess || currentRelation
        ? <button type="button" className="btn primary" disabled={busy} onClick={() => {
          if (directSuccess) { finish(); onOpen(receipt.taskId); } else void checkCurrent(true);
        }}>打开任务详情</button>
        : <button type="button" className="btn primary" disabled={busy} onClick={() => void checkCurrent()}>核对当前关联</button>}
      <button type="button" className="btn" disabled={busy} onClick={finish}>完成</button>
    </> : <>
      {pending?.phase === "unknown" && <button type="button" className="btn" disabled={busy} onClick={() => void check()}>核对原任务回执</button>}
      {conflict && !pending ? <button key="recheck" type="button" className="btn primary" disabled={busy || readOnly} onClick={() => void recheck()}>
        {busy ? "正在核对…" : "重新核对功能"}</button> :
        !blocked && !rejectedReplay && !readOnly && <button key="create" type="submit" form={formId} className="btn primary" disabled={busy || !canWrite}>
          {busy ? "正在创建…" : pending ? "重试原请求" : "创建并关联"}</button>}
      <button type="button" className="btn" disabled={busy} onClick={finish}>{pending || blocked ? "返回功能核对" : "取消"}</button>
    </>}>
    <div className="feature-task-context">
      <span>所属计划 · {source.planningProjectTitle || planningProjectId}</span>
      <strong>来源功能 · {source.featureTitle}</strong>
    </div>
    {receipt ? <div className="feature-task-result">
      <p ref={feedback} tabIndex={-1} role="status">{relationLabel(shown.relation)} · <strong>{shown.title.trim()}</strong></p>
      <span>{directSuccess ? "任务编号" : "历史任务编号"} · {receipt.taskId}</span>
      {!directSuccess && <span>历史关联编号 · {receipt.linkId}</span>}
      {!directSuccess && currentRelation && <p role="status">已核对当前任务和原关联。</p>}
      {!directSuccess && !currentRelation && <p>创建回执只证明历史提交，不代表原任务或关联仍然存在。</p>}
      {showFailure && <p role="alert" ref={feedback} tabIndex={-1}>{showFailure}</p>}
    </div> : <form id={formId} className="feature-task-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p>在全局任务中创建一条任务并关联到此功能，功能状态和步骤保持不变。</p>
      {source.revision !== featureRevision && <p role="status">已重新读取功能，请核对后再创建。</p>}
      {pending?.phase === "unknown" && pending.notObserved && <p role="status">尚未观察到原提交回执，不代表未提交；原请求保持不变。</p>}
      {readOnly && <p role="status">当前项目或计划只读，可核对原提交回执。</p>}
      {showFailure && <p role="alert" ref={feedback} tabIndex={-1}>{showFailure}</p>}
      <label>任务标题<input className="input" ref={titleField} data-autofocus aria-required="true"
        disabled={locked} value={shown.title} placeholder="要完成的具体工作"
        aria-invalid={invalid === "title"} aria-describedby={invalid === "title" ? formId + "-error" : undefined}
        onChange={event => { setTitle(event.target.value); setInvalid(null); }} /></label>
      {invalid === "title" && <p role="alert" id={formId + "-error"}>{title.trim() ? "任务标题不能超过 200 个字。" : "请填写任务标题。"}</p>}
      <label>任务说明<textarea className="input" ref={descriptionField} rows={3} disabled={locked} value={shown.description}
        placeholder="选填，可写下工作范围和完成标准" aria-invalid={invalid === "description"}
        aria-describedby={invalid === "description" ? formId + "-error" : undefined}
        onChange={event => { setDescription(event.target.value); setInvalid(null); }} /></label>
      {invalid === "description" && <p role="alert" id={formId + "-error"}>任务说明不能超过 20000 个字。</p>}
      <div className="feature-task-options">
        <div>优先级<Select block ariaLabel="优先级" value={String(shown.priority)} onChange={setPriority} disabled={locked}
          options={["P0 紧急", "P1 高", "P2 中", "P3 低"].map((label, value) => ({ value: String(value), label }))} /></div>
        <div>任务关系<Select block ariaLabel="任务关系" value={shown.relation} disabled={locked}
          onChange={setRelation} options={featureTaskRelations} /></div>
      </div>
    </form>}
  </Dialog>;
}
