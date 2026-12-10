import { useLayoutEffect, useRef, useState } from "react";
import { Dialog, Select } from "../../../../components/ui";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { EMPTY_ISSUE_DRAFT, ISSUE_KIND_LABEL, IssueFields, draftToIssueInput, type IssueDraft } from "../../../../components/collab/IssueFields";
import { createLifecycleIssue, previewLifecycleIssue, type EntityRef, type LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { errorMessage, normalizeError } from "../../../../lib/errors";
import { createRequestId, emptyRequestIdState, resolveRequestId } from "../../../../lib/projectHub/requestId";
import "../../../../components/collab/collab.css";

const requirementKinds = Object.entries(ISSUE_KIND_LABEL)
  .filter(([value]) => value !== "bug")
  .map(([value, label]) => ({ value: value as keyof typeof ISSUE_KIND_LABEL, label: value === "feature" ? "功能需求" : label }));

type IssuePreview = Awaited<ReturnType<typeof previewLifecycleIssue>>;
type Operation = { kind: "preview" | "create" };

export function LifecycleIssueDialog({ workspaceProjectId, plans, preferredPlanId, bug, onClose, onCreated, onOpenCandidate }: {
  workspaceProjectId: string;
  plans: LifecyclePlan[];
  preferredPlanId?: string;
  bug: boolean;
  onClose: () => void;
  onCreated: (ref: EntityRef, duplicates: number) => void;
  onOpenCandidate?: (ref: EntityRef) => void;
}) {
  const writable = plans.filter((plan) => !plan.archived);
  const [planId, setPlanId] = useState(() => writable.find((plan) => plan.id === preferredPlanId)?.id
    ?? writable.find((plan) => plan.active)?.id ?? (writable.length === 1 ? writable[0].id : ""));
  const [draft, setDraft] = useState<IssueDraft>({ ...EMPTY_ISSUE_DRAFT, kind: bug ? "bug" : "feature" });
  const [pending, setPending] = useState<Operation["kind"] | null>(null);
  const [preview, setPreview] = useState<IssuePreview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const operation = useRef<Operation | null>(null);
  const created = useRef(false);
  const reviewFocus = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const requestId = useRef(emptyRequestIdState());
  const usablePlan = writable.some((plan) => plan.id === planId);
  const inspectLabel = bug ? "检查相似 Bug" : "检查相似需求";
  const confirmLabel = bug ? "仍然创建新 Bug" : "仍然创建新需求";

  useLayoutEffect(() => {
    setPending(null);
    setPreview(null);
    setFailure(null);
    requestId.current = emptyRequestIdState();
    created.current = false;
    return () => { operation.current = null; };
  }, [workspaceProjectId, usablePlan]);

  useLayoutEffect(() => {
    if (preview) reviewFocus.current?.focus();
  }, [preview]);

  function resetReview(inputChanged: boolean) {
    operation.current = null;
    setPending(null);
    setPreview(null);
    setFailure(null);
    if (inputChanged) requestId.current = emptyRequestIdState();
  }

  async function review() {
    if (operation.current || preview || created.current || !usablePlan || !draft.title.trim()) return;
    const intent: Operation = { kind: "preview" };
    operation.current = intent;
    setPending("preview");
    setFailure(null);
    try {
      const result = await previewLifecycleIssue(workspaceProjectId, planId, draftToIssueInput(draft));
      if (operation.current !== intent) return;
      if (result.workspaceProjectId !== workspaceProjectId || result.planningProjectId !== planId || !result.previewId) {
        throw new Error("预览结果与所选项目或计划不一致，请重新预览。");
      }
      setPreview(result);
    } catch (cause) {
      if (operation.current === intent) setFailure(errorMessage(cause));
    } finally {
      if (operation.current === intent) {
        setPending(null);
        operation.current = null;
      }
    }
  }

  async function submit() {
    if (operation.current || !preview || created.current || !usablePlan) return;
    if (preview.workspaceProjectId !== workspaceProjectId || preview.planningProjectId !== planId) return;
    const input = draftToIssueInput(draft);
    const request = resolveRequestId(requestId.current, JSON.stringify([workspaceProjectId, planId, input]), createRequestId);
    requestId.current = request.state;
    const intent: Operation = { kind: "create" };
    operation.current = intent;
    setPending("create");
    setFailure(null);
    try {
      const result = await createLifecycleIssue(workspaceProjectId, planId, input,
        { clientRequestId: request.id, previewId: preview.previewId, confirmed: true });
      if (operation.current !== intent) return;
      if (result.issue.projectId !== planId) throw new Error("新建工作项返回了不一致的计划");
      created.current = true;
      onCreated({ workspaceProjectId, planningProjectId: planId, id: result.issue.id, kind: "issue" }, preview.duplicateCandidates.length);
    } catch (cause) {
      if (operation.current !== intent) return;
      const error = normalizeError(cause);
      if (error.code === "CONFLICT") {
        setPreview(null);
        setFailure(`${error.message} 请重新预览后再确认创建。`);
      } else {
        setFailure(error.message);
      }
    } finally {
      if (operation.current === intent) {
        setPending(null);
        operation.current = null;
      }
    }
  }

  return <Dialog open title={bug ? "新建 Bug" : "新建需求"} onClose={() => {
    if (operation.current?.kind === "create") return;
    operation.current = null;
    onClose();
  }} footer={preview ? <>
    <button type="button" className="btn" disabled={pending === "create"} onClick={() => {
      resetReview(false);
      requestAnimationFrame(() => previewButton.current?.focus());
    }}>返回编辑</button>
    <button type="button" className="btn primary" disabled={pending === "create" || !usablePlan || created.current}
      onClick={() => void submit()}>{pending === "create" ? "创建中…" : confirmLabel}</button>
  </> : <button ref={previewButton} type="button" className="btn primary" disabled={pending !== null || !usablePlan || !draft.title.trim()}
    onClick={() => void review()}>{pending === "preview" ? "正在检查…" : inspectLabel}</button>}>
    <div className="collab-create-form">
      {pending && <p role="status">{pending === "preview" ? "正在检查相似工作项…" : "正在创建工作项…"}</p>}
      {preview ? <section aria-label="创建预览" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <h3 ref={reviewFocus} tabIndex={-1}>检查重复并确认创建</h3>
        <p>所属计划：{writable.find((plan) => plan.id === planId)?.title}</p>
        <p>标题：{preview.inputSummary.title}</p>
        <p>类型：{ISSUE_KIND_LABEL[preview.inputSummary.kind as keyof typeof ISSUE_KIND_LABEL] ?? preview.inputSummary.kind}
          {preview.inputSummary.priority && ` · 优先级：${preview.inputSummary.priority}`}</p>
        <p>检查时间：{formatLocalizedDateTime(preview.previewedAt)}</p>
        {preview.duplicateCandidates.length ? (
          <><p>发现 {preview.duplicateCandidates.length} 个可能重复的工作项。查看后再决定是否创建。</p>
          <ul>{preview.duplicateCandidates.map((candidate) => (
            <li key={candidate.id}>
              <strong>{candidate.title}</strong>
              <p>类型：{ISSUE_KIND_LABEL[candidate.kind as keyof typeof ISSUE_KIND_LABEL] ?? candidate.kind} · 状态：{candidate.status}
                {candidate.priority && ` · 优先级：${candidate.priority}`} · 匹配分数：{candidate.score}</p>
              <p>命中原因：{candidate.reason}</p>
              <p>版本：{candidate.revision}</p>
              {onOpenCandidate && <button type="button" className="btn" disabled={pending === "create"} onClick={() =>
                onOpenCandidate({ workspaceProjectId, planningProjectId: planId, id: candidate.id, kind: "issue" })
              } aria-label={`查看候选详情：${candidate.title}`}>查看详情</button>}
            </li>
          ))}</ul></>
        ) : <p>未找到可能重复的工作项。</p>}
        {preview.truncated && <p role="status">只展示部分候选，仍可能有其他重复工作项。</p>}
      </section> : <>
        <label>所属计划
          <Select value={planId} options={writable.map((plan) => ({ value: plan.id, label: plan.title }))}
            onChange={(id) => { if (id !== planId) { resetReview(true); setPlanId(id); } }}
            ariaLabel="所属计划" placeholder="选择计划" block />
        </label>
        <IssueFields draft={draft} onChange={(value) => { resetReview(true); setDraft(value); }}
          kindOptions={bug ? [] : requirementKinds} />
      </>}
      {failure && <p role="alert">{failure}</p>}
    </div>
  </Dialog>;
}
