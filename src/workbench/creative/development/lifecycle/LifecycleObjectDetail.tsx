import { useEffect, useId, useRef, useState } from "react";
import { Dialog, InlineDisclosure, Select } from "../../../../components/ui";
import { FeatureDesignLinks } from "../../../../components/roadmap/FeatureDesignLinks";
import { ambiguousTaskTitles, FeatureTaskCreateButton } from "../../../../components/roadmap/FeatureTaskCreateDialog";
import { TaskExecutionButton } from "../TaskExecutionButton";
import { IssueFields, draftToIssueInput, issueToDraft, type IssueDraft } from "../../../../components/collab/IssueFields";
import { collabIssueGet, collabIssueList, collabPlanGet, type IssueDetail, type PlanDetail, type TaskDraft } from "../../../../lib/collab";
import {
  createLifecyclePlan, lifecycleRefKey, queryLifecycleObject, writeLifecycleIssue, writeLifecyclePlan,
  type EntityRef, type LifecycleDetail, type LifecyclePlan, type WorkItem,
} from "../../../../lib/developmentLifecycle";
import { AppError, errorMessage } from "../../../../lib/errors";
import { WorkbenchDetailFacts } from "../../../pageDetail";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { LIFECYCLE_RELATION_LABELS } from "../../../../lib/developmentLifecycleTrace";
import { useLifecycleResource } from "./useLifecycleResource";
import { workItemPriority } from "./LifecycleViews";
import { lifecyclePlanLabel } from "./lifecyclePlanLabel";
import { RequirementImpact } from "./RequirementImpact";
import { BugFailureSources } from "./BugFailureSources";
import { LifecycleDescriptionView } from "./LifecycleDescriptionView";
import { LifecyclePlanningTask, type ItemMove } from "./LifecyclePlanningTask";
import LifecycleEvidenceDetail, { type LifecycleEvidenceRef } from "./LifecycleEvidenceDetail";
import { canRecordTriage, LifecycleTriageDialog, LifecycleTriageHistory } from "./LifecycleTriage";
import { canPlanRequirement, LifecycleFeaturePlanning } from "./LifecycleFeaturePlanning";

const actionLabel = {
  edit: "编辑", triage: "采纳并标记已分诊", start: "开始处理", resolve: "记录修复",
  attachEvidence: "添加回归证据", verify: "人工验证", submit: "提交审阅", review: "审阅方案",
  createTasks: "生成研发任务", createPlan: "创建研发方案", editPlan: "编辑方案",
  close: "关闭工作项", reject: "登记分诊拒绝", reopen: "重新打开", duplicate: "标记重复关系",
};

export type LifecycleActionId = keyof typeof actionLabel;
type Action = LifecycleActionId;

function isAction(id: string): id is Action {
  return Object.hasOwn(actionLabel, id);
}

const relationLabels: Record<string, string> = {
  ...LIFECYCLE_RELATION_LABELS,
  issue_plan: "研发方案", plan_issue: "来源需求", plan_task: "拆解任务", task_plan: "来源方案",
  feature_task: "关联任务", task_feature: "关联功能", related: "相关", duplicate: "重复",
  blocks: "阻塞", caused_by: "由此引起", implements: "实现关联", tests: "测试关联", supports: "支持关联",
  fixed_by: "修复任务 / Bug", handled_by: "处理任务 / 需求",
};
const actionName = (action: Action, item: WorkItem) => action === "attachEvidence" && item.displayKind !== "bug" ? "添加验证记录"
  : action === "resolve" && item.displayKind !== "bug" ? "记录处理结果" : actionLabel[action];
const planDraft = (detail: PlanDetail) => ({ title: detail.plan.title, summary: detail.plan.summary,
  solutionMd: detail.plan.solutionMd, breakdown: detail.plan.breakdown });

export function LifecycleObjectSummary({ detail, onOpen, onSelect, onVersion, plans = [], expandedDescription = false }: {
  plans?: readonly LifecyclePlan[];
  detail: LifecycleDetail;
  expandedDescription?: boolean;
  onOpen?: () => void;
  onSelect: (ref: EntityRef, trigger?: HTMLElement) => void;
  onVersion?: (releaseId: string) => void;
}) {
  const item = detail.item;
  const plan = plans.find(entry => entry.id === item.ref.planningProjectId);
  const displayedFeatures = new Set(item.requirementTrace?.features.map(feature => lifecycleRefKey(feature.ref)));
  const otherRelations = detail.relations.filter(link =>
    link.relation !== "implemented_by" || !displayedFeatures.has(lifecycleRefKey(link.ref)));
  const taskTitles = ambiguousTaskTitles(otherRelations.filter(link => link.ref.kind === "task").map(link => [link.title, link.ref.id]));
  const relationListId = useId();
  const descriptionTitle = item.displayKind === "requirement" ? "需求描述"
    : item.displayKind === "bug" ? "问题描述" : "工作项描述";
  return <div className="lifecycle-detail-body lifecycle-object-summary">
    <div className="lifecycle-object-summary-head">
      <div className="lifecycle-object-summary-facts">
        <WorkbenchDetailFacts rows={[
          { label: "状态", value: item.nativeStatus.label },
          item.priority && { label: "优先级", value: workItemPriority(item.priority.namespace, item.priority.label) },
          (plan || item.planningProjectTitle) && { label: "所属计划", value: plan ? lifecyclePlanLabel(plan, plans) : item.planningProjectTitle } || null,
          item.archived && { label: "访问", value: "归档只读" },
          item.assignee && { label: "负责人", value: item.assignee } || null,
          item.dueAt && { label: "目标日期", value: item.dueAt } || null,
          { label: "最近更新", value: formatLocalizedDateTime(item.updatedAt) || "时间未知" },
          { label: "来源", value: ({ collab: "研发协作", planning: "项目规划", tasks: "任务" } as Record<string, string>)[item.source.domain] ?? "项目工作区" },
        ]} />
      </div>
      {onOpen && <div className="lifecycle-object-summary-actions">
        <button type="button" className="btn small" onClick={onOpen}>打开完整详情</button>
      </div>}
    </div>
    <div className="lifecycle-object-summary-content lifecycle-detail-body">
    {detail.description && (item.displayKind === "requirement"
      ? <LifecycleDescriptionView key={lifecycleRefKey(item.ref)} title={descriptionTitle} description={detail.description} expanded={expandedDescription} />
      : <section className="lifecycle-object-summary-description" aria-label={descriptionTitle}>
          <h4>{descriptionTitle}</h4>
          <p>{detail.description}</p>
        </section>)}
    <RequirementImpact item={item} onInspect={onSelect} />
    {detail.origin?.kind === "import" && <InlineDisclosure title={`清单出处 · ${detail.origin.source} · 第 ${detail.origin.line} 项`}>
      <p className="lifecycle-prose">{detail.origin.originalText}</p></InlineDisclosure>}
    {detail.origin?.kind === "release" && <section aria-label="版本反馈出处">
      <h4>来自版本 {detail.origin.version} 的复盘</h4><p>问题：{detail.origin.problem}</p>
      <p>原因：{detail.origin.cause}</p><p>改进行动：{detail.origin.action}</p>
      {onVersion && <button className="btn ghost small" type="button" onClick={() => {
        if (detail.origin?.kind === "release") onVersion(detail.origin.releaseId);
      }}>查看来源版本</button>}</section>}
    {detail.relationsUnavailable && <p role="status">关联数据暂时无法读取。可返回工作项刷新后重试。</p>}
    {otherRelations.length > 0 && <section className={item.ref.kind === "feature" ? "dwl-relations feature-task-relations" : "dwl-relations"} aria-label="已有关系">
      <h4>已有关系</h4>
      <ul>{otherRelations.map((link, index) => <li key={`${link.relation}-${lifecycleRefKey(link.ref)}`}>
        {link.ref.kind === "capability" ? <span>{link.title}</span> : <button type="button" className="btn ghost small" onClick={(event) => onSelect(link.ref, event.currentTarget)}
          aria-describedby={link.ref.kind === "task" && taskTitles.has(link.title) ? `${relationListId}-${index}` : undefined}>
          {link.title}
        </button>}<span>{relationLabels[link.relation] ?? link.relation}</span>
        {link.ref.kind === "task" && taskTitles.has(link.title) && <span id={`${relationListId}-${index}`}>任务编号 · {link.ref.id}</span>}
      </li>)}</ul>
      {detail.relationsTruncated && <p>仅显示当前工作项的前 200 条关系。</p>}
    </section>}
    </div>
  </div>;
}

export function LifecycleObjectDetail({ detail, onClose, onSelect, onChanged, initialAction, readOnly, onVersion, onReturn, onSource, initialMove, returnLabel = "返回来源对象", workspaceProjectTitle, plans = [], onOpenFeature }: {
  detail: LifecycleDetail;
  onClose: () => void;
  onSelect: (ref: EntityRef, trigger?: HTMLElement) => void;
  onChanged: () => void;
  initialAction?: LifecycleActionId;
  readOnly: boolean;
  onVersion?: (releaseId: string) => void;
  onReturn?: () => void;
  onSource?: () => void;
  initialMove?: ItemMove;
  returnLabel?: string;
  workspaceProjectTitle?: string;
  plans?: LifecyclePlan[];
  onOpenFeature?: (ref: EntityRef, source?: EntityRef) => void;
}) {
  const { item } = detail;
  const { kind, id, planningProjectId } = item.ref;
  const [issueResult, setIssue] = useState<{ key: string; value: IssueDetail } | null>(null);
  const [planResult, setPlan] = useState<{ key: string; value: PlanDetail } | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [evidence, setEvidence] = useState<LifecycleEvidenceRef | null>(null);
  const [planningFeature, setPlanningFeature] = useState(false);
  const actionHost = useRef<HTMLDivElement>(null);
  const objectKey = JSON.stringify(item.ref);
  // 先建立外详情的栈层与恢复焦点，再挂专用动作层，避免首次同时挂载时内外顺序倒置。
  useEffect(() => {
    setEvidence(null);
    if (initialAction) actionHost.current?.closest<HTMLElement>(".ui-dialog")?.focus({ preventScroll: true });
    setAction(initialAction ?? null);
  }, [initialAction, objectKey]);
  const [failure, setFailure] = useState<string | null>(null);
  const [readAgain, setReadAgain] = useState(0);
  const detailKey = JSON.stringify([objectKey, item.nativeRevision, readAgain]);
  const issue = issueResult?.key === detailKey ? issueResult.value : null;
  const plan = planResult?.key === detailKey ? planResult.value : null;

  useEffect(() => {
    let current = true;
    setFailure(null);
    if (kind === "issue") void collabIssueGet(id).then((value) => {
      if (value.issue.id !== id || value.issue.projectId !== planningProjectId) throw new Error("需求详情与所选计划不一致");
      if (current) setIssue({ key: detailKey, value });
    }).catch((cause) => { if (current) setFailure(errorMessage(cause)); });
    if (kind === "collab_plan") void collabPlanGet(id).then((value) => {
      if (value.plan.id !== id || value.plan.projectId !== planningProjectId) throw new Error("方案详情与所选计划不一致");
      if (current) setPlan({ key: detailKey, value });
    }).catch((cause) => { if (current) setFailure(errorMessage(cause)); });
    return () => { current = false; };
  }, [kind, id, planningProjectId, detailKey]);

  const issueFields = issue?.issue;
  const existingPlan = detail.relations.find((link) => link.ref.kind === "collab_plan");
  const featurePlan = kind === "feature" ? plans.find(entry => entry.id === planningProjectId) : undefined;
  const decisions = (["triage", "reject", "duplicate"] as const).filter(id =>
    kind === "issue" && !readOnly && typeof item.nativeRevision === "number"
    && item.actions.some(entry => entry.id === id && entry.enabled) && (id !== "triage" || canRecordTriage(item)));
  return <Dialog open title={item.title} onClose={onClose} size="lg" panelClassName="lifecycle-detail-dialog">
    {onReturn && <button type="button" className="btn ghost small" onClick={onReturn}>{returnLabel}</button>}
    {decisions.length > 0 && <div className="lifecycle-actions lifecycle-decisions" role="group" aria-label="分诊决定">
      <strong>分诊决定</strong>
      {decisions.map(id => <button key={id} className={id === "triage" ? "btn primary small" : "btn small"} type="button"
        onClick={() => setAction(id)}>{actionName(id, item)}</button>)}
    </div>}
    <LifecycleObjectSummary detail={detail} plans={plans} onSelect={onSelect} onVersion={onVersion} />
    {kind === "issue" && item.displayKind === "bug" && <BugFailureSources target={item.ref} />}
    <LifecyclePlanningTask detail={detail} readOnly={readOnly} onChanged={onChanged} onSource={onSource} initialMove={initialMove} />
    {kind === "feature" && planningProjectId && <FeatureDesignLinks workspaceProjectId={item.ref.workspaceProjectId}
      planningProjectId={planningProjectId} planningProjectTitle={item.planningProjectTitle ?? undefined} featureId={id}
      featureTitle={item.title} featureRevision={typeof item.nativeRevision === "number" ? item.nativeRevision : undefined}
      readOnly={readOnly || item.archived} />}
    {kind === "issue" && <LifecycleTriageHistory history={detail.triageHistory} />}
    {failure && <p role="alert">{failure}{" "}<button type="button" className="btn small"
      onClick={() => setReadAgain((value) => value + 1)}>重试补充详情</button></p>}
    {issueFields && <div className="lifecycle-detail-body">
      {issueFields.acceptance && <LifecycleDescriptionView title="验收要求" description={issueFields.acceptance} />}
      <WorkbenchDetailFacts rows={[

        issueFields.expectedResult ? { label: "预期结果", value: issueFields.expectedResult } : null,
        issueFields.actualResult ? { label: "实际结果", value: issueFields.actualResult } : null,
        issueFields.environment ? { label: "环境", value: issueFields.environment } : null,
        issueFields.resolution ? { label: "处理与处置记录", value: issueFields.resolution } : null,
      ]} />
      {issueFields.reproSteps.length > 0 && <section aria-label="复现步骤"><h4>复现步骤</h4>
        <ol>{issueFields.reproSteps.map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}</ol></section>}
      {issue && issue.evidence.length > 0 && <section aria-label="证据"><h4>证据</h4>
        <ul>{issue.evidence.map((record) => <li key={record.id}><button className="btn ghost small" type="button"
          onClick={() => setEvidence({ kind: "collab", id: record.id, title: record.title })}>{record.title}</button></li>)}</ul></section>}
    </div>}
    {plan && <div className="lifecycle-detail-body">
      {plan.plan.solutionMd && <p>{plan.plan.solutionMd}</p>}
      {plan.plan.breakdown.length > 0 && <section aria-label="任务草案"><h4>任务草案</h4>
        <ul>{plan.plan.breakdown.map((draft, index) => <li key={`${index}-${draft.title}`}>{draft.title}</li>)}</ul></section>}
      {plan.plan.reviewNote && <p>{plan.plan.reviewNote}</p>}
    </div>}
    <div className="lifecycle-actions" ref={actionHost}>
      {kind === "task" && <TaskExecutionButton key={objectKey} workspaceProjectId={item.ref.workspaceProjectId}
        taskId={id} title={item.title} readOnly={readOnly || item.archived || plans.some(plan => plan.id === planningProjectId && plan.archived)} />}
      {kind === "feature" && planningProjectId && !readOnly && !item.archived && !featurePlan?.archived
        && typeof item.nativeRevision === "number" && <FeatureTaskCreateButton key={objectKey}
          workspaceProjectId={item.ref.workspaceProjectId} planningProjectId={planningProjectId}
          planningProjectTitle={item.planningProjectTitle ?? featurePlan?.title} featureId={id}
          featureTitle={item.title} featureRevision={item.nativeRevision} refreshOnClose onSaved={onChanged}
          onOpen={taskId => onSelect({ workspaceProjectId: item.ref.workspaceProjectId, kind: "task", id: taskId, planningProjectId })} />}
      {!readOnly && canPlanRequirement(detail) && <button className="btn primary small" type="button"
        onClick={() => setPlanningFeature(true)}>规划为功能</button>}
      {!readOnly && typeof item.nativeRevision === "number" && item.actions.map(({ id, enabled }) => isAction(id) && enabled
        && id !== "triage" && id !== "reject" && id !== "duplicate"
        && (id !== "edit" && id !== "verify" || issue) && (id !== "editPlan" || plan) ? <button key={id} className="btn small" type="button"
          onClick={() => id === "createPlan" && existingPlan ? onSelect(existingPlan.ref) : setAction(id)}>
          {id === "createPlan" && existingPlan ? "打开研发方案" : actionName(id, item)}</button> : null)}
    </div>
    {item.actions.some((entry) => entry.id === "triage" && !entry.enabled && entry.reasonCode === "DUPLICATE")
      && <p role="status">此工作项已有有效重复关系，请查看原始工作项继续处理。</p>}
    {initialAction && !item.actions.some((entry) => entry.id === initialAction && entry.enabled) &&
      <p role="status">当前工作项状态已变化，请按详情中的可用操作处理。</p>}
    {!readOnly && action && item.actions.some((entry) => entry.id === action && entry.enabled)
      && ((action !== "edit" && action !== "verify") || issue) && (action !== "editPlan" || plan)
      && (action === "triage" ? canRecordTriage(item) && <LifecycleTriageDialog plans={plans} key={objectKey} detail={detail} workspaceProjectTitle={workspaceProjectTitle}
        onClose={() => setAction(null)} onChanged={() => { setAction(null); setReadAgain((value) => value + 1); onChanged(); }} />
        : <LifecycleActionDialog key={`${objectKey}:${action}`} item={item} action={action} issue={issue} plan={plan} onSelect={onSelect}
          onClose={() => setAction(null)} onChanged={() => { setAction(null); setReadAgain((value) => value + 1); onChanged(); }} />)}
    {evidence && <LifecycleEvidenceDetail workspaceProjectId={item.ref.workspaceProjectId} evidence={evidence}
      sourceLabel={item.displayKind === "bug" ? "Bug 详情" : "工作项详情"} onClose={() => setEvidence(null)} />}
    {planningFeature && <LifecycleFeaturePlanning detail={detail} plans={plans}
      onClose={() => setPlanningFeature(false)} onSaved={onChanged} onSelect={onSelect} onOpenFeature={onOpenFeature} />}
  </Dialog>;
}

function LifecycleActionDialog({ item, action, issue, plan, onSelect, onClose, onChanged }: {
  item: WorkItem;
  action: Action;
  issue: IssueDetail | null;
  plan: PlanDetail | null;
  onSelect: (ref: EntityRef) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [revision, setRevision] = useState(item.nativeRevision);
  const [baseDraft, setBaseDraft] = useState(() => issue ? issueToDraft(issue.issue) : null);
  const [draft, setDraft] = useState(baseDraft);
  const [basePlan, setBasePlan] = useState(() => plan ? planDraft(plan) : null);
  const [planValue, setPlanValue] = useState(basePlan);
  const [eligible, setEligible] = useState(true);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [evidenceId, setEvidenceId] = useState("");
  const [inspectedEvidence, setInspectedEvidence] = useState<LifecycleEvidenceRef | null>(null);
  const [decision, setDecision] = useState<"approve" | "request_changes">("request_changes");
  const [failure, setFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [targetQuery, setTargetQuery] = useState("");
  const [targetSearch, setTargetSearch] = useState("");
  const [targetId, setTargetId] = useState("");
  const [targetRefresh, setTargetRefresh] = useState(0);
  const duplicateCandidates = useLifecycleResource(JSON.stringify([item.ref, targetQuery]),
    () => collabIssueList(item.ref.planningProjectId!, { search: targetQuery, pageSize: 100 }), action === "duplicate", targetRefresh);
  const targets = duplicateCandidates.data?.items.filter((candidate) => candidate.id !== item.ref.id
    && candidate.projectId === item.ref.planningProjectId && candidate.status !== "archived") ?? [];
  const duplicateTarget = targets.find((candidate) => candidate.id === targetId);
  const permitted = eligible && typeof revision === "number" && (
    action === "edit" ? Boolean(draft?.title.trim()) :
    action === "editPlan" ? Boolean(planValue?.title.trim() && planValue.breakdown.every((entry) => entry.title.trim())) :
    action === "verify" ? Boolean(evidenceId) :
    action === "attachEvidence" ? Boolean(title.trim() && text.trim()) :
    action === "duplicate" ? Boolean(duplicateTarget && !duplicateCandidates.busy && !duplicateCandidates.error && text.trim()) :
    ["close", "reject", "reopen"].includes(action) ? Boolean(text.trim()) :
    action === "resolve" ? Boolean(text.trim()) : true);

  async function run(operation: () => Promise<void>) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setFailure(null);
    try { await operation(); }
    catch (cause) {
      setFailure(errorMessage(cause));
      setConflict(cause instanceof AppError && cause.code === "CONFLICT");
    } finally { writing.current = false; setBusy(false); }
  }

  function submit() {
    if (!permitted || typeof revision !== "number") return;
    void run(async () => {
      const ref = item.ref;
      if (action === "createPlan") {
        const value = await createLifecyclePlan(ref, revision);
        if (value.projectId !== ref.planningProjectId) throw new Error("研发方案不属于当前计划");
        onChanged();
        onSelect({ workspaceProjectId: ref.workspaceProjectId, kind: "collab_plan", id: value.id, planningProjectId: value.projectId });
        return;
      } else if (action === "editPlan" && planValue) await writeLifecyclePlan(ref, revision, { kind: "edit", patch: planValue });
      else if (action === "edit" && draft) {
        const { kind: _kind, ...patch } = draftToIssueInput(draft);
        await writeLifecycleIssue(ref, revision, { kind: "edit", patch });
      } else if (action === "resolve") await writeLifecycleIssue(ref, revision, { kind: action, resolution: text });
      else if (action === "close" || action === "reject" || action === "reopen") await writeLifecycleIssue(ref, revision, { kind: action, reason: text });
      else if (action === "duplicate" && duplicateTarget) await writeLifecycleIssue(ref, revision, { kind: action, reason: text,
        target: { workspaceProjectId: ref.workspaceProjectId, planningProjectId: duplicateTarget.projectId, kind: "issue", id: duplicateTarget.id },
        expectedTargetRevision: duplicateTarget.revision });
      else if (action === "attachEvidence") await writeLifecycleIssue(ref, revision, { kind: action, title, evidenceText: text });
      else if (action === "verify") await writeLifecycleIssue(ref, revision, { kind: action, evidenceId });
      else if (action === "start") await writeLifecycleIssue(ref, revision, { kind: action });
      else if (action === "review") await writeLifecyclePlan(ref, revision, { kind: action, decision, note: text });
      else if (action === "submit" || action === "createTasks") await writeLifecyclePlan(ref, revision, { kind: action });
      onChanged();
    });
  }

  function refreshRevision() {
    void run(async () => {
      const latest = await queryLifecycleObject(item.ref);
      const enabled = latest.item.actions.some((entry) => entry.id === action && entry.enabled);
      if (enabled && action === "edit" && draft && baseDraft) {
        const current = (await collabIssueGet(item.ref.id)).issue;
        if (current.id !== item.ref.id || current.projectId !== item.ref.planningProjectId) throw new Error("新版本不属于当前工作项");
        const nextDraft = issueToDraft(current);
        const merged = { ...nextDraft };
        for (const key of Object.keys(nextDraft) as (keyof IssueDraft)[]) {
          if (key !== "kind" && draft[key] !== baseDraft[key]) merged[key] = draft[key];
        }
        setDraft(merged);
        setBaseDraft(nextDraft);
        setRevision(current.revision);
      } else if (enabled && action === "editPlan" && planValue && basePlan) {
        const current = await collabPlanGet(item.ref.id);
        if (current.plan.id !== item.ref.id || current.plan.projectId !== item.ref.planningProjectId) throw new Error("新版本不属于当前方案");
        const next = planDraft(current);
        const merged = { ...next };
        for (const key of Object.keys(next) as (keyof typeof next)[]) {
          if (JSON.stringify(planValue[key]) !== JSON.stringify(basePlan[key])) Object.assign(merged, { [key]: planValue[key] });
        }
        setBasePlan(next); setPlanValue(merged); setRevision(current.plan.revision);
      } else setRevision(latest.item.nativeRevision);
      setEligible(enabled);
      if (action === "duplicate") setTargetRefresh((value) => value + 1);
      setConflict(false);
      if (!enabled) setFailure("工作项当前状态已不允许此操作。已保留你输入的内容。");
    });
  }

  return <Dialog open title={actionName(action, item)} onClose={() => !writing.current && onClose()}
    footer={<button type="button" className="btn primary" onClick={submit} disabled={busy || conflict || !permitted}>
      {busy ? "处理中…" : action === "reject" ? "拒绝并关闭" : action === "duplicate" ? "标记重复" : "确认"}</button>}>
    <div className="collab-create-form">
      <p>{item.title}</p>
      {action === "edit" && draft && <IssueFields draft={draft} onChange={(value) => { if (!writing.current) setDraft(value); }} kindOptions={[]} />}
      {action === "editPlan" && planValue && <PlanFields value={planValue} disabled={busy} onChange={setPlanValue} />}
      {action === "attachEvidence" && <label>证据标题<input className="input" value={title} disabled={busy}
        onChange={(event) => setTitle(event.target.value)} /></label>}
      {action === "review" && <label>审阅结果<Select value={decision} onChange={setDecision} ariaLabel="审阅结果"
        options={[{ value: "request_changes", label: "要求修改" }, { value: "approve", label: "批准" }]} block disabled={busy} /></label>}
      {action === "reject" && <p>这是人工分诊拒绝决定，会记录理由并关闭工作项；不代表功能完成或验收通过。</p>}
      {action === "close" && <p>仅关闭已满足前置状态的工作项，不自动完成任务、功能或版本验收。</p>}
      {action === "reopen" && <p>记录回归失败或重新处理的理由，恢复为待处理；已有说明与证据保留。</p>}
      {action === "duplicate" && <>
        <p>明确指向同一计划内的原始需求或 Bug，只登记重复关系，不关闭、合并或删除对象。</p>
        <label>查找原始工作项<input className="input" value={targetSearch} disabled={busy}
          onChange={(event) => setTargetSearch(event.target.value)} /></label>
        <button className="btn small" type="button" disabled={busy} onClick={() => setTargetQuery(targetSearch.trim())}>查找原始工作项</button>
        <label>原始工作项（必填）<Select ariaLabel="重复指向的工作项" value={targetId} disabled={busy || duplicateCandidates.busy}
          onChange={setTargetId} placeholder="明确选择原始工作项" options={targets.map((candidate) => ({ value: candidate.id,
            label: `${candidate.kind === "bug" ? "Bug" : "需求"} · ${candidate.title}` }))} /></label>
        {duplicateCandidates.error && <p role="alert">{errorMessage(duplicateCandidates.error)}</p>}
        {duplicateCandidates.data && duplicateCandidates.data.total > duplicateCandidates.data.items.length
          && <p>只显示前 100 项，请进一步搜索。</p>}
      </>}
      {(action === "resolve" || action === "attachEvidence" || action === "review") && <label>
        {action === "resolve" ? item.displayKind === "bug" ? "修复说明" : "处理结果" : action === "attachEvidence" ? item.displayKind === "bug" ? "回归记录" : "验证记录" : "审阅说明"}
        <textarea className="input" rows={3} value={text} disabled={busy} onChange={(event) => setText(event.target.value)} />
      </label>}
      {["close", "reject", "reopen", "duplicate"].includes(action) && <label><span>处置理由<span aria-hidden="true">（必填）</span></span><textarea required className="input" rows={3}
        value={text} disabled={busy} onChange={(event) => setText(event.target.value)} /></label>}
      {action === "verify" && <label>回归证据<Select value={evidenceId} onChange={setEvidenceId} ariaLabel="回归证据"
        placeholder="选择当前 Bug 的证据" options={(issue?.evidence ?? []).map((record) => ({ value: record.id, label: record.title }))} block disabled={busy} /></label>}
      {action === "verify" && evidenceId && <button className="btn ghost small" type="button" disabled={busy}
        onClick={() => setInspectedEvidence({ kind: "collab", id: evidenceId,
          title: issue?.evidence.find((record) => record.id === evidenceId)?.title })}>查看所选回归证据</button>}
      {failure && <p role="alert">{failure}</p>}
      {conflict && <button type="button" className="btn" disabled={busy} onClick={refreshRevision}>读取最新版本并保留输入</button>}
    </div>
    {inspectedEvidence && <LifecycleEvidenceDetail workspaceProjectId={item.ref.workspaceProjectId} evidence={inspectedEvidence}
      sourceLabel="Bug 人工验证" onClose={() => setInspectedEvidence(null)} />}
  </Dialog>;
}

function PlanFields({ value, disabled, onChange }: {
  value: { title: string; summary: string; solutionMd: string; breakdown: TaskDraft[] }; disabled: boolean;
  onChange: (value: { title: string; summary: string; solutionMd: string; breakdown: TaskDraft[] }) => void;
}) {
  return <fieldset className="lifecycle-criterion" disabled={disabled}><legend>研发方案与任务草案</legend>
    <label>方案标题<input className="input" value={value.title} onChange={(event) => onChange({ ...value, title: event.target.value })} /></label>
    <label>方案摘要<textarea className="input" value={value.summary} onChange={(event) => onChange({ ...value, summary: event.target.value })} /></label>
    <label>解决方案<textarea className="input" rows={5} value={value.solutionMd} onChange={(event) => onChange({ ...value, solutionMd: event.target.value })} /></label>
    {value.breakdown.map((draft, index) => <fieldset className="lifecycle-criterion" key={index}><legend>任务草案 {index + 1}</legend>
      <label>任务标题<input className="input" value={draft.title} onChange={(event) => onChange({ ...value,
        breakdown: value.breakdown.map((row, position) => position === index ? { ...row, title: event.target.value } : row) })} /></label>
      <label>任务说明<textarea className="input" value={draft.description ?? ""} onChange={(event) => onChange({ ...value,
        breakdown: value.breakdown.map((row, position) => position === index ? { ...row, description: event.target.value } : row) })} /></label>
      <label>任务优先级<Select ariaLabel={`任务草案 ${index + 1} 优先级`} value={String(draft.priority ?? 0)}
        onChange={(priority) => onChange({ ...value, breakdown: value.breakdown.map((row, position) => position === index ? { ...row, priority: Number(priority) } : row) })}
        options={[0, 1, 2, 3].map((number) => ({ value: String(number), label: String(number) }))} /></label>
      <button className="btn small" type="button" onClick={() => onChange({ ...value, breakdown: value.breakdown.filter((_, position) => position !== index) })}>移除这项草案</button>
    </fieldset>)}
    <button className="btn small" type="button" onClick={() => onChange({ ...value, breakdown: [...value.breakdown, { title: "", description: "", priority: 0 }] })}>添加任务草案</button>
  </fieldset>;
}
