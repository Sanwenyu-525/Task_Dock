import { useState } from "react";
import { Dialog, SearchField, Select } from "../../../../components/ui";
import { queryLifecycleItems, queryLifecycleObject, type WorkItem } from "../../../../lib/developmentLifecycle";
import { createLifecycleFeature, linkLifecycleObjects, unlinkLifecycleObjects, writeLifecycleFeatureTask,
  LIFECYCLE_RELATION_LABELS, type LifecycleRelation, type LifecycleTraceEdge } from "../../../../lib/developmentLifecycleTrace";
import { duplicateTaskTitles, taskLabel } from "../../../../lib/taskDisplay";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";

export function LifecycleRelationDialog({ source, initialTarget, onClose, onChanged }: {
  source: WorkItem; initialTarget?: WorkItem; onClose: () => void; onChanged: () => void;
}) {
  const root = source.ref.workspaceProjectId;
  const bug = source.displayKind === "bug";
  const issueSource = source.ref.kind === "issue";
  const [mode, setMode] = useState<"feature" | "task" | "new_feature">(initialTarget?.ref.kind === "task" || source.ref.kind === "feature" ? "task" : "feature");
  const [featureRelation, setFeatureRelation] = useState<"implements" | "tests" | "supports">("implements");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState(initialTarget?.ref.id ?? "");
  const [title, setTitle] = useState(source.title);
  const [description, setDescription] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [priority, setPriority] = useState<"P0" | "P1" | "P2">("P2");
  const [revision, setRevision] = useState(source.nativeRevision);
  const [reload, setReload] = useState(0);
  const mutation = useLifecycleMutation();
  const candidates = useLifecycleResource(JSON.stringify([root, mode, query]), () => queryLifecycleItems({
    workspaceProjectId: root, typeFilter: mode === "task" ? "task" : "feature", query, limit: 50,
  }), mode !== "new_feature", reload);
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
    if (!valid) return;
    void mutation.run<unknown>(payload, (operationId) => !issueSource
      ? writeLifecycleFeatureTask({ workspaceProjectId: root, featureId: feature!.ref.id, taskId: task!.ref.id,
        relation: featureRelation, expectedFeatureRevision: feature!.nativeRevision as number,
        expectedTaskRevision: task!.nativeRevision as string, operationId }) : mode === "new_feature"
      ? createLifecycleFeature({ workspaceProjectId: root, issueId: source.ref.id,
        planningProjectId: source.ref.planningProjectId!, expectedIssueRevision: revision as number, operationId,
        title: title.trim(), description, acceptanceCriteria: acceptance, priority })
      : linkLifecycleObjects({ workspaceProjectId: root, issueId: source.ref.id, targetKind: mode,
        targetId, relation, expectedIssueRevision: revision as number, expectedTargetRevision: target!.nativeRevision!, operationId }),
    () => { onChanged(); onClose(); });
  }
  async function refreshEndpoints() {
    const latest = await queryLifecycleObject(source.ref);
    setRevision(latest.item.nativeRevision);
    setReload((value) => value + 1);
  }
  return <Dialog open title="建立追溯关系" onClose={() => !mutation.busy && onClose()}
    footer={<button className="btn primary" type="button" disabled={!valid || mutation.busy || Boolean(candidates.error)}
      onClick={submit}>{mutation.busy ? "正在保存…" : mode === "new_feature" ? "确认创建功能并关联" : "确认关联"}</button>}>
    <div className="lifecycle-form">
      <p>来源：{display(source)}。建立关系不会关闭或删除任何对象。</p>
      <label>操作<Select ariaLabel="关联操作" value={mode} disabled={mutation.busy} onChange={(value) => {
        setMode(value); setTargetId("");
      }} options={[...(source.ref.kind !== "feature" ? [{ value: "feature" as const, label: "关联已有功能" }] : []),
        ...(source.ref.kind !== "task" ? [{ value: "task" as const, label: "关联已有任务" }] : []),
        ...(issueSource && !bug ? [{ value: "new_feature" as const, label: "创建功能并关联" }] : [])]} /></label>
      {!issueSource && <label>关系类型<Select ariaLabel="功能任务关系类型" value={featureRelation} disabled={mutation.busy}
        onChange={setFeatureRelation} options={[{ value: "implements", label: "实现任务" }, { value: "tests", label: "测试任务" }, { value: "supports", label: "支持任务" }]} /></label>}
      {mode === "new_feature" ? <>
        <label>功能标题<input className="input" value={title} disabled={mutation.busy} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>功能说明<textarea className="input" value={description} disabled={mutation.busy} onChange={(event) => setDescription(event.target.value)} /></label>
        <label>验收标准<textarea className="input" value={acceptance} disabled={mutation.busy} onChange={(event) => setAcceptance(event.target.value)} /></label>
        <label>功能优先级<Select ariaLabel="功能优先级" value={priority} disabled={mutation.busy}
          onChange={setPriority} options={["P0", "P1", "P2"].map((value) => ({ value: value as typeof priority, label: value }))} /></label>
        <p>来源优先级：{source.priority?.label ?? "未设置"}；新功能采用上方明确选择的优先级。</p>
      </> : <>
        <div className="lifecycle-actions"><SearchField ariaLabel="查找关联目标" value={search} onChange={setSearch} disabled={mutation.busy} />
          <button className="btn" type="button" disabled={mutation.busy} onClick={() => setQuery(search.trim())}>查找</button></div>
        {candidates.busy && <p role="status">正在读取本项目的可关联对象…</p>}
        {candidates.error && <p role="alert">{errorMessage(candidates.error)}</p>}
        <label>目标对象<Select ariaLabel="关联目标" value={targetId} onChange={setTargetId} disabled={mutation.busy || candidates.busy}
          placeholder="选择本项目对象" options={available.map((item) => ({
            value: item.ref.id, label: `${display(item)} · ${item.nativeStatus.label}`,
          }))} /></label>
        {candidates.data?.coverage.truncated && <p>仅显示前 50 项，请用搜索缩小范围。</p>}
        {target && <p>{issueSource ? `${display(source)} → ${LIFECYCLE_RELATION_LABELS[relation]} → ${display(target)}`
          : `${feature && display(feature)} → ${LIFECYCLE_RELATION_LABELS[featureRelation]} → ${task && display(task)}`}</p>}
      </>}
      {mutation.error && <p role="alert">{errorMessage(mutation.error)}</p>}
      {mutation.error && <button className="btn" type="button" disabled={mutation.busy}
        onClick={() => void mutation.run(["refresh", source.ref], refreshEndpoints, () => {})}>重新读取端点后核对</button>}
    </div>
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
