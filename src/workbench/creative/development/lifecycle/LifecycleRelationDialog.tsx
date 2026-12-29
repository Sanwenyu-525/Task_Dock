import { useEffect, useRef, useState } from "react";
import { Dialog, SearchField, Select } from "../../../../components/ui";
import { queryLifecycleItems, queryLifecycleObject, type WorkItem, type LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { linkLifecycleObjects, matchesScopedLifecycleRef, unlinkLifecycleObjects, writeLifecycleFeatureTask,
  LIFECYCLE_RELATION_LABELS, type LifecycleRelation, type LifecycleTraceEdge } from "../../../../lib/developmentLifecycleTrace";
import { duplicateTaskTitles, taskLabel } from "../../../../lib/taskDisplay";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import { usePendingFeatureCreation } from "./featureCreationPending";
import { FeatureCreationPendingNotice, HistoricalFeatureCreation } from "./FeatureCreationRecovery";

interface RelationDialogProps {
  source: WorkItem; initialTarget?: WorkItem; readOnly?: boolean; plans?: readonly LifecyclePlan[];
  onClose: () => void; onChanged: () => void;
}
export function LifecycleRelationDialog(props: RelationDialogProps) {
  return <ScopedLifecycleRelationDialog key={JSON.stringify(props.source.ref)} {...props} />;
}
function ScopedLifecycleRelationDialog({ source, initialTarget, readOnly = false, plans, onClose, onChanged }: RelationDialogProps) {
  const root = source.ref.workspaceProjectId;
  const { pending, store } = usePendingFeatureCreation(source.ref);
  const original = pending?.original;
  const pendingBusy = pending?.phase === "writing" || pending?.phase === "checking";
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [creationError, setCreationError] = useState<string | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const bug = source.displayKind === "bug";
  const issueSource = source.ref.kind === "issue";
  const [mode, setMode] = useState<"feature" | "task" | "new_feature">(original ? "new_feature" : initialTarget?.ref.kind === "task" || source.ref.kind === "feature" ? "task" : "feature");
  const [featureRelation, setFeatureRelation] = useState<"implements" | "tests" | "supports">("implements");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState(initialTarget?.ref.id ?? "");
  const [title, setTitle] = useState(original?.title ?? source.title);
  const [description, setDescription] = useState(original?.description ?? "");
  const [acceptance, setAcceptance] = useState(original?.acceptanceCriteria ?? "");
  const [priority, setPriority] = useState<"P0" | "P1" | "P2">(original?.priority ?? "P2");
  const [revision, setRevision] = useState(source.nativeRevision);
  const [reload, setReload] = useState(0);
  const mutation = useLifecycleMutation();
  const reading = useLifecycleMutation();
  const [reviewedMutationError, setReviewedMutationError] = useState(mutation.error);
  const visibleMutationError = mutation.error !== reviewedMutationError ? mutation.error : null;
  const busy = mutation.busy || reading.busy || pendingBusy;
  const locked = busy || Boolean(pending) || readOnly;
  const canReplay = Boolean(pending && !readOnly && !source.archived
    && plans?.some(plan => plan.id === pending.original.planningProjectId && !plan.archived));
  const candidates = useLifecycleResource(JSON.stringify([root, mode, query]), () => queryLifecycleItems({
    workspaceProjectId: root, typeFilter: mode === "task" ? "task" : "feature", query, limit: 50,
  }), mode !== "new_feature" && !pending, reload);
  const targetRows = [...new Map([...(initialTarget?.ref.kind === mode ? [initialTarget] : []), ...(candidates.data?.items ?? [])]
    .map((item) => [item.ref.id, item])).values()];
  const available = targetRows.filter(item => !item.archived);
  const repeated = duplicateTaskTitles(available.map(item => item.title));
  function display(item: WorkItem) {
    if (item.ref.kind === "task") return taskLabel(item.title, item.ref.id, source.ref.kind === "task" || repeated.has(item.title));
    return repeated.has(item.title) ? `${item.title} · ${item.ref.id}` : item.title;
  }
  const target = available.find((item) => item.ref.id === targetId);
  const relation: LifecycleRelation = mode === "task" ? bug ? "fixed_by" : "handled_by" : bug ? "affects" : "implemented_by";
  const feature = source.ref.kind === "feature" ? { ...source, nativeRevision: revision } : target;
  const task = source.ref.kind === "task" ? { ...source, nativeRevision: revision } : target;
  const valid = issueSource ? typeof revision === "number" && (mode === "new_feature"
    ? Boolean(title.trim() && source.ref.planningProjectId) : Boolean(target && target.nativeRevision !== null && !target.archived))
    : Boolean(target && !target.archived && feature?.ref.kind === "feature" && typeof feature.nativeRevision === "number"
      && task?.ref.kind === "task" && typeof task.nativeRevision === "string");
  const payload = { mode, root, source: source.ref.id, revision, targetId, relation, featureRelation, title, description, acceptance, priority };
  function submit() {
    if (!valid || readOnly || source.archived || pending || busy || needsRefresh) return;
    setCreationError(null);
    if (issueSource && mode === "new_feature") {
      void store.start(source.ref, { workspaceProjectId: root, issueId: source.ref.id,
        planningProjectId: source.ref.planningProjectId!, expectedIssueRevision: revision as number,
        title: title.trim(), description, acceptanceCriteria: acceptance, priority }).then(outcome => {
        if (!mounted.current) return;
        if (outcome.state === "saved" && !outcome.result.replayed) {
          store.acknowledge(source.ref, outcome.original.operationId);
          onChanged(); onClose();
        } else if (outcome.state === "failed" && !outcome.uncertain) {
          setCreationError(errorMessage(outcome.error));
          setNeedsRefresh(outcome.error.code !== "VALIDATION_ERROR");
        }
      });
      return;
    }
    void mutation.run<unknown>(payload, (operationId) => !issueSource
      ? writeLifecycleFeatureTask({ workspaceProjectId: root, featureId: feature!.ref.id, taskId: task!.ref.id,
        relation: featureRelation, expectedFeatureRevision: feature!.nativeRevision as number,
        expectedTaskRevision: task!.nativeRevision as string, operationId }) : linkLifecycleObjects({ workspaceProjectId: root, issueId: source.ref.id, targetKind: mode as "feature" | "task",
        targetId, relation, expectedIssueRevision: revision as number, expectedTargetRevision: target!.nativeRevision!, operationId }),
    () => { onChanged(); onClose(); });
  }
  async function refreshEndpoints() {
    const latest = await queryLifecycleObject(source.ref);
    if (!mounted.current) return;
    if (!matchesScopedLifecycleRef(latest.item.ref, source.ref)) throw new Error("重读来源范围不一致，已保留草稿。");
    setRevision(latest.item.nativeRevision);
    setReload((value) => value + 1);
    setNeedsRefresh(latest.item.archived);
    setCreationError(null);
  }
  function finish() {
    if (pending?.phase === "committed") store.acknowledge(pending.source, pending.original.operationId);
    if (pending) onChanged();
    onClose();
  }
  async function checkCreation() {
    if (!pending) return;
    const result = await store.check(pending.source);
    if (mounted.current && result === "revisionChanged") {
      setMode("new_feature"); setTitle(pending.original.title); setDescription(pending.original.description ?? "");
      setAcceptance(pending.original.acceptanceCriteria ?? ""); setPriority(pending.original.priority);
      setNeedsRefresh(true); setCreationError("原提交未见回执且来源版本已更新，请重新读取并核对草稿。");
    }
  }
  return <Dialog open title="建立追溯关系" onClose={() => !busy && finish()}
    footer={pending?.phase === "committed" ? <button type="button" className="btn" onClick={finish}>返回来源</button>
      : <button className="btn primary" type="button" disabled={!valid || locked || needsRefresh || Boolean(candidates.error)}
      onClick={submit}>{busy ? "正在保存…" : pending ? "已锁定本次提交" : mode === "new_feature" ? "确认创建功能并关联" : "确认关联"}</button>}>
    {pending?.phase === "committed" ? <HistoricalFeatureCreation pending={pending} onFinish={finish} /> : <div className="lifecycle-form">
      <p>来源：{display(source)}。建立关系不会关闭或删除任何对象。</p>
      <label>操作<Select ariaLabel="关联操作" value={pending ? "new_feature" : mode} disabled={locked} onChange={(value) => {
        setMode(value); setTargetId("");
      }} options={[...(source.ref.kind !== "feature" ? [{ value: "feature" as const, label: "关联已有功能" }] : []),
        ...(source.ref.kind !== "task" ? [{ value: "task" as const, label: "关联已有任务" }] : []),
        ...(issueSource && !bug ? [{ value: "new_feature" as const, label: "创建功能并关联" }] : [])]} /></label>
      {!issueSource && <label>关系类型<Select ariaLabel="功能任务关系类型" value={featureRelation} disabled={locked}
        onChange={setFeatureRelation} options={[{ value: "implements", label: "实现任务" }, { value: "tests", label: "测试任务" }, { value: "supports", label: "支持任务" }]} /></label>}
      {mode === "new_feature" || pending ? <>
        <label>功能标题<input className="input" value={original?.title ?? title} disabled={locked} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>功能说明<textarea className="input" value={original ? original.description ?? "" : description} disabled={locked} onChange={(event) => setDescription(event.target.value)} /></label>
        <label>验收标准<textarea className="input" value={original ? original.acceptanceCriteria ?? "" : acceptance} disabled={locked} onChange={(event) => setAcceptance(event.target.value)} /></label>
        <label>功能优先级<Select ariaLabel="功能优先级" value={original?.priority ?? priority} disabled={locked}
          onChange={setPriority} options={["P0", "P1", "P2"].map((value) => ({ value: value as typeof priority, label: value }))} /></label>
        <p>来源优先级：{source.priority?.label ?? "未设置"}；新功能采用上方明确选择的优先级。</p>
      </> : <>
        <div className="lifecycle-actions"><SearchField ariaLabel="查找关联目标" value={search} onChange={setSearch} disabled={locked} />
          <button className="btn" type="button" disabled={locked} onClick={() => setQuery(search.trim())}>查找</button></div>
        {candidates.busy && <p role="status">正在读取本项目的可关联对象…</p>}
        {candidates.error && <p role="alert">{errorMessage(candidates.error)}</p>}
        <label>目标对象<Select ariaLabel="关联目标" value={targetId} onChange={setTargetId} disabled={locked || candidates.busy}
          placeholder="选择本项目对象" options={available.map((item) => ({
            value: item.ref.id, label: `${display(item)} · ${item.nativeStatus.label}`,
          }))} /></label>
        {candidates.data?.coverage.truncated && <p>仅显示前 50 项，请用搜索缩小范围。</p>}
        {target && <p>{issueSource ? `${display(source)} → ${LIFECYCLE_RELATION_LABELS[relation]} → ${display(target)}`
          : `${feature && display(feature)} → ${LIFECYCLE_RELATION_LABELS[featureRelation]} → ${task && display(task)}`}</p>}
      </>}
      {pending && <FeatureCreationPendingNotice pending={pending} writable={canReplay}
        onCheck={() => void checkCreation()} onRetry={() => { if (canReplay) void store.retry(pending.source); }} />}
      {!pending && <>
        {visibleMutationError && <p role="alert">{errorMessage(visibleMutationError)}</p>}
        {creationError && <p role="alert">{creationError}</p>}
        {reading.error && <p role="alert">{errorMessage(reading.error)}</p>}
        {(visibleMutationError || creationError || needsRefresh) && <button className="btn" type="button" disabled={busy}
          onClick={() => void reading.run(["refresh", source.ref], refreshEndpoints, () => setReviewedMutationError(mutation.error))}>重新读取端点后核对</button>}
      </>}
    </div>}
  </Dialog>;
}

export function LifecycleUnlinkDialog({ edge, onClose, onChanged }: {
  edge: LifecycleTraceEdge; onClose: () => void; onChanged: () => void;
}) {
  const featureTask = edge.sourceRef?.domain === "planning_feature_task_links";
  const issue = edge.from.kind === "issue" ? edge.from : edge.to;
  const current = useLifecycleResource(JSON.stringify(edge), async () => {
    const [from, to] = await Promise.all([queryLifecycleObject(edge.from), queryLifecycleObject(edge.to)]);
    return { issue: from.item.ref.kind === "issue" ? from.item : to.item,
      feature: from.item.ref.kind === "feature" ? from.item : to.item, task: from.item.ref.kind === "task" ? from.item : to.item };
  });
  const mutation = useLifecycleMutation();
  const revision = current.data?.issue.nativeRevision;
  const valid = edge.origin === "persisted" && edge.writable && edge.sourceRef
    && (featureTask ? typeof current.data?.feature.nativeRevision === "number" && typeof current.data.task.nativeRevision === "string"
      && !current.data.feature.archived && !current.data.task.archived : typeof revision === "number" && !current.data?.issue.archived);
  return <Dialog open title="解除追溯关系" onClose={() => !mutation.busy && onClose()}
    footer={<button className="btn danger" type="button" disabled={!valid || mutation.busy}
      onClick={() => { if (valid) void mutation.run<unknown>(edge,
        (operationId) => featureTask ? writeLifecycleFeatureTask({ workspaceProjectId: edge.from.workspaceProjectId,
          featureId: current.data!.feature.ref.id, taskId: current.data!.task.ref.id,
          expectedFeatureRevision: current.data!.feature.nativeRevision as number, expectedTaskRevision: current.data!.task.nativeRevision as string,
          relation: edge.relation as "implements" | "tests" | "supports", removeLinkId: edge.sourceRef!.relationId, operationId })
          : unlinkLifecycleObjects({ workspaceProjectId: issue.workspaceProjectId,
          linkId: edge.sourceRef!.relationId, expectedIssueRevision: revision as number, operationId }),
        () => { onChanged(); onClose(); }); }}>确认解除关系</button>}>
    <p>仅解除「{LIFECYCLE_RELATION_LABELS[edge.relation] ?? "追溯关系"}」，两端需求、功能和任务都会保留。</p>
    {current.busy && <p role="status">正在核对关系来源…</p>}
    {current.error && <p role="alert">{errorMessage(current.error)}</p>}
    {mutation.error && <p role="alert">{errorMessage(mutation.error)}</p>}
  </Dialog>;
}
