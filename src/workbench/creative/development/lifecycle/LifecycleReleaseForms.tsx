import { useState } from "react";
import { Dialog, SearchField, Select } from "../../../../components/ui";
import { queryLifecycleItems, type LifecyclePlan, type WorkItem } from "../../../../lib/developmentLifecycle";
import { queryLifecycleReleases, writeLifecycleRelease, type LifecycleRelease, type LifecycleReleaseKind, type LifecycleReleases } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";

const ITEM_LABELS = { feature: "功能", bug: "Bug", deliverable: "交付物", build: "构建" };
const itemKey = (item: { kind: LifecycleReleaseKind; id: string }) => JSON.stringify([item.kind, item.id]);

export function LifecycleReleaseEditor({ root, release, snapshot, items, onClose, onChanged }: {
  root: string; release: LifecycleRelease | null; snapshot: LifecycleReleases; items: readonly WorkItem[];
  onClose: () => void; onChanged: (id: string) => void;
}) {
  const [version, setVersion] = useState(release?.version ?? "");
  const [date, setDate] = useState(release?.targetDate ?? "");
  const [notes, setNotes] = useState(release?.notes ?? "");
  const [knownIssues, setKnownIssues] = useState(release?.knownIssues ?? "");
  const [revision, setRevision] = useState(release?.revision ?? 0);
  const [stillDraft, setStillDraft] = useState(true);
  const [chosen, setChosen] = useState(() => (release?.items ?? []).map(itemKey));
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState<string | null>(null);
  const [kind, setKind] = useState<"feature" | "bug">("feature");
  const mutation = useLifecycleMutation();
  const candidates = useLifecycleResource(JSON.stringify([root, kind, query]), () => queryLifecycleItems({
    workspaceProjectId: root, typeFilter: kind, query: query ?? "", limit: 100,
  }), query !== null);
  const domainItems = [...items, ...(candidates.data?.items ?? [])].filter((item) => item.ref.kind === "feature" || item.displayKind === "bug")
    .map((item) => ({ id: item.ref.id, kind: (item.ref.kind === "feature" ? "feature" : "bug") as LifecycleReleaseKind, title: item.title, detail: item.nativeStatus.label }));
  const options = [...new Map([
    ...(release?.items ?? []), ...domainItems,
    ...snapshot.deliverables.map((item) => ({ ...item, kind: "deliverable" as const })),
    ...snapshot.builds.map((item) => ({ ...item, kind: "build" as const })),
  ].map((item) => [itemKey(item), item])).values()];
  const selected = options.filter((item) => chosen.includes(itemKey(item))).map(({ kind: itemKind, id }) => ({ kind: itemKind, id }));
  const input = { version: version.trim(), targetDate: date || null, notes, knownIssues, items: selected };
  return <section className="lifecycle-form" aria-label="编辑版本清单">
    <h3>{release ? "维护版本草稿" : "建立版本清单"}</h3>
    <p>保存版本范围与证据快照。登记发布事实由后续确认完成，此处不会执行部署。</p>
    <label>版本号<input className="input" value={version} disabled={mutation.busy} onChange={(event) => setVersion(event.target.value)} /></label>
    <label>目标日期<input className="input" type="date" value={date} disabled={mutation.busy} onChange={(event) => setDate(event.target.value)} /></label>
    <label>变更说明<textarea className="input" value={notes} disabled={mutation.busy} onChange={(event) => setNotes(event.target.value)} /></label>
    <label>已知问题<textarea className="input" value={knownIssues} disabled={mutation.busy} onChange={(event) => setKnownIssues(event.target.value)} /></label>
    <fieldset className="lifecycle-criterion" disabled={mutation.busy}><legend>明确选择本版本包含范围</legend>
      <div className="lifecycle-actions"><Select ariaLabel="查找版本对象类型" value={kind}
        onChange={(value) => { setKind(value); setQuery(null); }} options={[{ value: "feature", label: "功能" }, { value: "bug", label: "Bug" }]} />
        <SearchField ariaLabel="查找版本范围" value={search} onChange={setSearch} />
        <button className="btn small" type="button" onClick={() => setQuery(search.trim())}>查找本项目对象</button></div>
      {candidates.busy && query !== null && <p role="status">正在查找版本候选…</p>}
      {candidates.error && <p role="alert">{errorMessage(candidates.error)}</p>}
      <ul className="lifecycle-records lifecycle-scope-picker">{options.map((item) => <li key={itemKey(item)}><label>
        <input type="checkbox" checked={chosen.includes(itemKey(item))} onChange={(event) => setChosen((previous) => event.target.checked
          ? [...previous, itemKey(item)] : previous.filter((key) => key !== itemKey(item)))} />
        {ITEM_LABELS[item.kind]} · {item.title}</label><span>{item.detail}</span></li>)}</ul>
      {!options.length && <p>当前没有候选。先建立功能、记录 Bug 或登记构建与交付物，再选择版本范围。</p>}
      {candidates.data?.coverage.truncated && <p>搜索结果仅含前 100 项，请进一步缩小条件。</p>}
    </fieldset>
    {mutation.error && <p role="alert">{errorMessage(mutation.error)}；当前草稿已保留。</p>}
    {mutation.error && release && <button className="btn" type="button" disabled={mutation.busy} onClick={() => void mutation.run("refresh-draft",
      () => queryLifecycleReleases(root, { releaseId: release.id }), (value) => { const latest = value.releases.find((row) => row.id === release.id);
        if (latest) { setRevision(latest.revision); setStillDraft(latest.status === "draft"); } })}>读取最新版本并保留草稿</button>}
    {!stillDraft && <p role="alert">版本已不再是草稿。当前输入已保留，可核对后返回查看已保存记录。</p>}
    <div className="lifecycle-actions"><button className="btn primary" type="button" disabled={!version.trim() || !selected.length || !stillDraft || mutation.busy}
      onClick={() => void mutation.run({ ...input, releaseId: release?.id, revision }, (operationId) => writeLifecycleRelease(root,
        release ? { kind: "edit", operationId, releaseId: release.id, expectedRevision: revision, ...input }
          : { kind: "create", operationId, ...input }), onChanged)}>{mutation.busy ? "正在保存…" : "保存版本清单"}</button>
      <button className="btn" type="button" disabled={mutation.busy} onClick={onClose}>返回版本</button></div>
  </section>;
}

export function LifecyclePublishDialog({ root, release, kind, onClose, onChanged }: {
  root: string; release: LifecycleRelease; kind: "publish" | "withdraw"; onClose: () => void; onChanged: () => void;
}) {
  const [revision, setRevision] = useState(release.revision);
  const [status, setStatus] = useState(release.status);
  const [target, setTarget] = useState("");
  const [method, setMethod] = useState("");
  const [evidence, setEvidence] = useState("");
  const mutation = useLifecycleMutation();
  const valid = target.trim() && method.trim() && evidence.trim() && (kind === "publish" ? status === "draft" : status === "published");
  const title = kind === "publish" ? "登记发布" : "登记撤回";
  const action = { kind, releaseId: release.id, expectedRevision: revision, target, method, evidence };
  return <Dialog open title={title} onClose={() => !mutation.busy && onClose()}
    footer={<button className="btn primary" type="button" disabled={!valid || mutation.busy}
      onClick={() => void mutation.run(action, (operationId) => writeLifecycleRelease(root, { ...action, operationId }), onChanged)}>
      {mutation.busy ? "正在登记…" : `确认${title}`}</button>}>
    <div className="lifecycle-form"><p>版本 {release.version}。登记你已完成的发布或撤回事实，不执行远程部署。</p>
      <label>实际目标<input className="input" value={target} disabled={mutation.busy} onChange={(event) => setTarget(event.target.value)} /></label>
      <label>实际方式<input className="input" value={method} disabled={mutation.busy} onChange={(event) => setMethod(event.target.value)} /></label>
      <label>发布或撤回证据<textarea className="input" value={evidence} disabled={mutation.busy} onChange={(event) => setEvidence(event.target.value)} /></label>
      {mutation.error && <p role="alert">{errorMessage(mutation.error)}；填写内容已保留。</p>}
      {mutation.error && <button className="btn" type="button" disabled={mutation.busy} onClick={() => void mutation.run("refresh-release",
        () => queryLifecycleReleases(root, { releaseId: release.id }), (value) => { const latest = value.releases.find((row) => row.id === release.id);
          if (latest) { setRevision(latest.revision); setStatus(latest.status); } })}>读取最新版本后核对</button>}
    </div>
  </Dialog>;
}

export function LifecycleRetroDialog({ root, release, plans, onClose, onChanged }: {
  root: string; release: LifecycleRelease; plans: readonly LifecyclePlan[]; onClose: () => void; onChanged: () => void;
}) {
  const writable = plans.filter((plan) => !plan.archived);
  const [planId, setPlanId] = useState(writable.find((plan) => plan.active)?.id ?? (writable.length === 1 ? writable[0].id : ""));
  const [problem, setProblem] = useState(""); const [cause, setCause] = useState(""); const [action, setAction] = useState("");
  const [issueKind, setIssueKind] = useState<"bug" | "improvement">("improvement");
  const [revision, setRevision] = useState(release.revision);
  const mutation = useLifecycleMutation();
  const input = { kind: "feedback" as const, releaseId: release.id, expectedRevision: revision,
    planningProjectId: planId, problem, cause, action, issueKind };
  return <Dialog open title="复盘并回流需求" onClose={() => !mutation.busy && onClose()}
    footer={<button className="btn primary" type="button" disabled={mutation.busy || !planId || !problem.trim() || !cause.trim() || !action.trim()}
      onClick={() => void mutation.run(input, (operationId) => writeLifecycleRelease(root, { ...input, operationId }), onChanged)}>确认登记并建立反馈</button>}>
    <div className="lifecycle-form"><p>版本 {release.version} 的反馈会成为明确计划内的新需求或 Bug，并保留与版本的来源关系。</p>
      <label>反馈计划<Select ariaLabel="复盘反馈计划" value={planId} disabled={mutation.busy} onChange={setPlanId}
        options={writable.map((plan) => ({ value: plan.id, label: plan.title }))} placeholder="明确选择反馈计划" /></label>
      <label>反馈类型<Select ariaLabel="复盘反馈类型" value={issueKind} disabled={mutation.busy} onChange={setIssueKind}
        options={[{ value: "improvement", label: "改进需求" }, { value: "bug", label: "Bug" }]} /></label>
      <label>问题<textarea className="input" value={problem} disabled={mutation.busy} onChange={(event) => setProblem(event.target.value)} /></label>
      <label>原因<textarea className="input" value={cause} disabled={mutation.busy} onChange={(event) => setCause(event.target.value)} /></label>
      <label>改进行动<textarea className="input" value={action} disabled={mutation.busy} onChange={(event) => setAction(event.target.value)} /></label>
      {mutation.error && <p role="alert">{errorMessage(mutation.error)}；复盘草稿已保留。</p>}
      {mutation.error && <button className="btn" type="button" disabled={mutation.busy} onClick={() => void mutation.run("refresh-feedback",
        () => queryLifecycleReleases(root, { releaseId: release.id }), (value) => { const latest = value.releases.find((row) => row.id === release.id);
          if (latest) setRevision(latest.revision); })}>读取最新版本并保留复盘草稿</button>}
    </div>
  </Dialog>;
}
