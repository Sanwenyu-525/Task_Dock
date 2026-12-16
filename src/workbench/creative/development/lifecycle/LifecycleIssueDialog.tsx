import { useLayoutEffect, useRef, useState } from "react";
import { Dialog, Select } from "../../../../components/ui";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { EMPTY_ISSUE_DRAFT, ISSUE_KIND_LABEL, IssueFields, draftToIssueInput, type IssueDraft } from "../../../../components/collab/IssueFields";
import { createLifecycleIssue, previewLifecycleIssue, createCapabilityIssue, previewCapabilityIssue, type EntityRef, type LifecycleIssueInput, type LifecycleIssuePreview, type LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { errorMessage, normalizeError } from "../../../../lib/errors";
import { createRequestId, emptyRequestIdState, resolveRequestId } from "../../../../lib/projectHub/requestId";
import "../../../../components/collab/collab.css";
import { LIFECYCLE_NATIVE_STATUS_LABELS } from "./lifecycleStatus";
import { lifecyclePlanLabel } from "./lifecyclePlanLabel";
import type { ArtifactTestRun } from "../artifactTestApi";
import { createFailureBug, previewFailureBug, type FailureRef } from "../failureBugApi";
import "./lifecycleIntake.css";

const requirementKinds = Object.entries(ISSUE_KIND_LABEL)
  .filter(([value]) => value !== "bug")
  .map(([value, label]) => ({ value: value as keyof typeof ISSUE_KIND_LABEL, label: value === "feature" ? "功能需求" : label }));

const kindLabel = (kind: string) => kind === "feature_request" || kind === "feature" ? "功能需求"
  : ISSUE_KIND_LABEL[kind as keyof typeof ISSUE_KIND_LABEL] ?? kind;

type Operation = { kind: "preview" | "create" };

interface LifecycleIssueDialogProps {
  workspaceProjectId: string;
  plans: LifecyclePlan[];
  allPlans?: readonly LifecyclePlan[];
  preferredPlanId?: string;
  failureSource?: { failure: FailureRef; run: ArtifactTestRun };
  bug: boolean;
  open?: boolean;
  readOnly?: boolean;
  /** 能力需求来源：查重预览与创建都绑定该能力需求，创建时在同一事务内写入来源关联。 */
  capabilitySource?: { requirementId: string; name: string };
  /** 预填草稿（如由能力需求转研发需求）；会话由 sourceKey 隔离。 */
  prefill?: IssueDraft;
  sourceKey?: string;
  onClose: () => void;
  onCreated: (ref: EntityRef, duplicates: number) => void;
  onOpenExisting?: (ref: EntityRef, source?: HTMLElement) => void;
}

// 项目或录入类型切换后建立独立会话，旧请求的回包不能修改新会话。
export function LifecycleIssueDialog(props: LifecycleIssueDialogProps) {
  return <LifecycleIssueIntake key={JSON.stringify([props.workspaceProjectId, props.bug, props.failureSource?.failure, props.sourceKey ?? ""])} {...props} />;
}

function LifecycleIssueIntake({ workspaceProjectId, plans, allPlans = plans, preferredPlanId, bug, open = true, readOnly = false,
  failureSource, capabilitySource, prefill, onClose, onCreated, onOpenExisting }: LifecycleIssueDialogProps) {
  const writable = plans.filter((plan) => !plan.archived);
  const [planId, setPlanId] = useState(() => writable.find((plan) => plan.id === preferredPlanId)?.id
    ?? writable.find((plan) => plan.active)?.id ?? (writable.length === 1 ? writable[0].id : ""));
  const source = failureSource?.failure;
  const [draft, setDraft] = useState<IssueDraft>(() => {
    if (prefill) return { ...prefill };
    if (!failureSource) return { ...EMPTY_ISSUE_DRAFT, kind: bug ? "bug" : "feature" };
    const { assertionName } = failureSource.failure;
    // 标题和描述共同参与查重。提交哈希、文件名与路径只展示在来源区。
    const title = Array.from(assertionName.trim()).slice(0, 200).join("");
    return { ...EMPTY_ISSUE_DRAFT, kind: "bug",
      title: Array.from(title).length > 1 ? title : `测试失败 · ${title}`,
      actualResult: `用例「${assertionName}」执行失败` };
  });
  const [preview, setPreview] = useState<{ result: LifecycleIssuePreview; input: LifecycleIssueInput; signature: string } | null>(null);
  const [busy, setBusy] = useState<"preview" | "create" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const operation = useRef<Operation | null>(null);
  const created = useRef(false);
  const requestId = useRef(emptyRequestIdState());
  const content = useRef<HTMLDivElement>(null);
  const failureTarget = useRef<HTMLParagraphElement>(null);
  const openedCandidate = useRef<string | null>(null);
  const signature = JSON.stringify([workspaceProjectId, planId, draft]);
  const shortTitle = Array.from(draft.title.trim()).length < 2;
  const plan = writable.find((entry) => entry.id === planId);
  const usablePlan = !readOnly && Boolean(plan);
  const checked = preview?.signature === signature && usablePlan ? preview : null;

  // 即使用户改回原稿或计划恢复可写，已取消的请求也不能覆盖新预览。
  useLayoutEffect(() => {
    if (!usablePlan) {
      setPreview(null);
      setBusy(null);
      setFailure(null);
    }
    return () => { operation.current = null; };
  }, [usablePlan]);

  useLayoutEffect(() => {
    if (!open || failure) return;
    const target = checked
      ? Array.from(content.current?.querySelectorAll<HTMLButtonElement>("[data-candidate-id]") ?? [])
        .find((button) => button.dataset.candidateId === openedCandidate.current)
        ?? content.current?.querySelector<HTMLElement>("h3")
      : content.current?.querySelector<HTMLInputElement>("input");
    target?.focus();
  }, [open, Boolean(checked)]);

  useLayoutEffect(() => {
    if (open && failure) failureTarget.current?.focus();
  }, [open, failure]);

  function close() {
    if (operation.current?.kind === "create") return;
    operation.current = null;
    onClose();
  }

  function edit(nextDraft: IssueDraft, nextPlanId = planId) {
    if (operation.current?.kind === "create" || created.current || JSON.stringify([workspaceProjectId, nextPlanId, nextDraft]) === signature) return;
    operation.current = null;
    setBusy(null);
    setDraft(nextDraft);
    setPlanId(nextPlanId);
    setPreview(null);
    setFailure(null);
    requestId.current = emptyRequestIdState();
    openedCandidate.current = null;
  }

  async function checkSimilar() {
    if (operation.current || checked || created.current || !usablePlan || shortTitle) return;
    const request = resolveRequestId(requestId.current, signature, createRequestId);
    requestId.current = request.state;
    const input = { ...draftToIssueInput(draft), clientRequestId: request.id };
    const intent: Operation = { kind: "preview" };
    operation.current = intent;
    setBusy(intent.kind);
    setFailure(null);
    try {
      const result = source ? await previewFailureBug(source, planId, input)
        : capabilitySource ? await previewCapabilityIssue(workspaceProjectId, capabilitySource.requirementId, planId, input)
        : await previewLifecycleIssue(workspaceProjectId, planId, input);
      if (operation.current !== intent) return;
      if (result.workspaceProjectId !== workspaceProjectId || result.planningProjectId !== planId || !result.previewToken) {
        throw new Error(`相似${noun}预览返回了不一致的范围，请重新检查。`);
      }
      setPreview({ result, input, signature });
    } catch (cause) {
      if (operation.current === intent) setFailure(errorMessage(cause));
    } finally {
      if (operation.current === intent) {
        operation.current = null;
        setBusy(null);
      }
    }
  }

  async function submit() {
    if (operation.current || created.current || !checked) return;
    const intent: Operation = { kind: "create" };
    operation.current = intent;
    setBusy(intent.kind);
    setFailure(null);
    try {
      const confirmation = { previewToken: checked.result.previewToken, confirmed: true } as const;
      const result = source ? await createFailureBug(source, planId, checked.input, confirmation)
        : capabilitySource ? await createCapabilityIssue(workspaceProjectId, capabilitySource.requirementId, planId, checked.input, confirmation)
        : await createLifecycleIssue(workspaceProjectId, planId, checked.input, confirmation);
      if (operation.current !== intent) return;
      if (result.issue.projectId !== planId) throw new Error("新建工作项返回了不一致的计划");
      if (source && (result.issue.kind !== "bug" || !result.issue.id)) throw new Error("未收到关联 Bug 的有效回执");
      created.current = true;
      onCreated({ workspaceProjectId, planningProjectId: planId, id: result.issue.id, kind: "issue" }, result.duplicateCandidates.length);
    } catch (cause) {
      if (operation.current !== intent) return;
      const code = normalizeError(cause).code;
      if (code === "CONFLICT" || code === "PERMISSION_DENIED") {
        setPreview(null);
        const message = errorMessage(cause);
        const hint = `请重新检查相似${noun}`;
        setFailure(message.includes(hint) ? message : `${message} ${hint}后再创建。`);
      } else setFailure(errorMessage(cause));
    } finally {
      if (operation.current === intent) {
        operation.current = null;
        setBusy(null);
      }
    }
  }

  const noun = bug ? " Bug" : "需求";
  return <Dialog open={open} title={checked ? `检查相似${noun}` : `新建${noun}`}
    size={checked ? "lg" : "md"} dismissOnScrim={false} onClose={close}
    footer={checked ? <>
      <button type="button" className="btn primary" disabled={Boolean(busy) || created.current} onClick={() => void submit()}>
        {busy === "create" ? "创建中…" : `${checked.result.candidates.length ? "仍然" : "确认"}创建${source ? "并关联 Bug" : capabilitySource ? "并关联能力需求" : bug ? " Bug" : "新需求"}`}</button>
      <button type="button" className="btn" disabled={Boolean(busy) || created.current} onClick={() => { setPreview(null); setFailure(null); }}>返回继续编辑</button>
    </> : <>
      <button type="button" className="btn primary" disabled={Boolean(busy) || !usablePlan || shortTitle}
        onClick={() => void checkSimilar()}>{busy === "preview" ? `正在检查相似${noun}…` : `检查相似${noun}`}</button>
      <button type="button" className="btn" onClick={close}>取消</button>
    </>}>
    <div ref={content} aria-busy={Boolean(busy)} className="lifecycle-intake">
      {failureSource && <div>
        <p>创建后将关联失败用例「{failureSource.failure.assertionName}」。</p>
        <p className="lifecycle-intake-meta">
          <span>构建 {failureSource.run.snapshot.target.buildId}</span>
          <span>{failureSource.run.snapshot.target.artifactName}</span>
          <span>提交 {failureSource.run.snapshot.current.commit.slice(0, 12)}</span>
          <span>报告 {failureSource.run.snapshot.report.sourceName}/{failureSource.run.snapshot.report.reportFile}</span>
        </p>
      </div>}
      {capabilitySource && <div>
        <p>创建后将作为能力需求「{capabilitySource.name}」的来源需求，并自动建立来源关联；不会自动改变能力需求状态。</p>
      </div>}
      {busy && <p role="status">{busy === "preview" ? `正在检查相似${noun}…` : `正在创建${noun}…`}</p>}
      {failure && <p ref={failureTarget} role="alert" tabIndex={-1}>{failure}</p>}
      {checked ? <section className="lifecycle-intake-preview" aria-label="相似工作项预览">
        <header><h3 tabIndex={-1}>{draft.title}</h3><p>检查范围：{plan && lifecyclePlanLabel(plan, allPlans)} · {kindLabel(checked.result.scope.kind)} · 未归档工作项</p>
          <p>检查时间：{formatLocalizedDateTime(checked.result.previewedAt)}{checked.input.priority && ` · 优先级：${checked.input.priority}`}</p>
          <p>已扫描 {checked.result.scope.scanned} / {checked.result.scope.total} 项 · {checked.result.scope.truncated ? "展示" : "发现"} {checked.result.candidates.length} 条相似候选</p></header>
        {checked.result.scope.truncated && <p role="status">最多检查最近更新的 {checked.result.scope.scanLimit} 项、展示 {checked.result.scope.candidateLimit} 条候选；当前结果未覆盖完整范围，不能视为完整去重。</p>}
        {checked.result.candidates.length ? <>
          <p>请先查看已有{noun}。相似候选仅供判断，不会自动合并或修改已有记录。</p>
          <ul className="lifecycle-intake-candidates">{checked.result.candidates.map((candidate) => <li key={candidate.id}
            className={candidate.score >= 0.6 ? "is-high-similarity" : undefined}>
            <h4>{candidate.title}</h4>
            <p className="lifecycle-intake-meta"><span>{kindLabel(candidate.kind)}</span><span>状态：{LIFECYCLE_NATIVE_STATUS_LABELS[candidate.status] ?? candidate.status}</span>
              <span>优先级：{candidate.priority}</span><span>版本：{candidate.revision}</span><span data-tip={`匹配分数：${candidate.score}`}>相似度 {Math.round(candidate.score * 100)}%{candidate.score >= 0.6 ? " · 高度相似" : ""}</span></p>
            <p>命中原因：{candidate.reason}</p>
            {onOpenExisting && <button type="button" className="btn small" data-candidate-id={candidate.id}
              aria-label={`查看已有${candidate.kind === "bug" ? " Bug" : "需求"}：${candidate.title}`} disabled={Boolean(busy) || created.current} onClick={(event) => {
                openedCandidate.current = candidate.id;
                onOpenExisting({ workspaceProjectId, planningProjectId: planId, kind: "issue", id: candidate.id }, event.currentTarget);
              }}>查看已有{candidate.kind === "bug" ? " Bug" : "需求"}</button>}
          </li>)}</ul>
        </> : <p role="status">未发现相似{noun}。你仍需确认后才会创建新记录。</p>}
      </section> : <fieldset className="collab-create-form lifecycle-intake-fields" disabled={busy === "create" || readOnly}>
        <label>所属计划（必填）
          <Select value={planId} options={writable.map((plan) => ({ value: plan.id, label: lifecyclePlanLabel(plan, allPlans) }))}
            onChange={(value) => edit(draft, value)} ariaLabel="所属计划" placeholder="选择计划" block disabled={busy === "create" || readOnly} />
        </label>
        {shortTitle && <p role="status">标题至少需要 2 个字符，补充后才能检查相似{noun}。</p>}
        <IssueFields draft={draft} onChange={(value) => edit(value)} kindOptions={bug ? [] : requirementKinds} />
      </fieldset>}
      {!usablePlan && <p role="status">{readOnly ? "当前项目或计划只读，不能创建工作项。" : "请选择未归档的有效计划后继续。"}</p>}
    </div>
  </Dialog>;
}
