import { useState } from "react";
import { Dialog, SearchField, Select } from "../../../../components/ui";
import { queryLifecycleItems, type LifecyclePlan, type WorkItem } from "../../../../lib/developmentLifecycle";
import { queryLifecycleReleases, writeLifecycleRelease, type LifecycleRelease, type LifecycleReleaseKind, type LifecycleReleases } from "../../../../lib/developmentLifecycleDelivery";
import { queryDevelopmentReleaseCandidates } from "../../../../lib/developmentReleaseCandidates";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import "./lifecycleQualityRelease.css";

const ITEM_LABELS = { feature: "功能", bug: "Bug", deliverable: "交付物", build: "构建" };
const itemKey = (item: { kind: LifecycleReleaseKind; id: string }) => JSON.stringify([item.kind, item.id]);
type ReleaseOption = { kind: LifecycleReleaseKind; id: string; title: string; detail: string };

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
  const [chosen, setChosen] = useState<ReleaseOption[]>(() => release?.items ?? []);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState<string | null>(null);
  const [kind, setKind] = useState<LifecycleReleaseKind>("feature");
  const [cursor, setCursor] = useState<string | undefined>();
  const [previousPages, setPreviousPages] = useState<(string | undefined)[]>([]);
  const [refresh, setRefresh] = useState(0);
  const mutation = useLifecycleMutation();
  const candidates = useLifecycleResource(JSON.stringify([root, kind, query, cursor]), async () => {
    if (kind === "deliverable" || kind === "build") return queryDevelopmentReleaseCandidates({
      workspaceProjectId: root, kind, query: query ?? "", limit: 50, cursor,
    });
    const page = await queryLifecycleItems({ workspaceProjectId: root, typeFilter: kind, query: query ?? "", limit: 50, cursor });
    return { items: page.items.map((item): ReleaseOption => ({ id: item.ref.id,
      kind: item.ref.kind === "feature" ? "feature" : "bug", title: item.title, detail: item.nativeStatus.label })),
      total: page.coverage.total, nextCursor: page.nextCursor, readOnly: page.readOnly };
  }, query !== null, refresh);
  const domainItems = items.filter((item) => item.ref.kind === "feature" || item.displayKind === "bug")
    .map((item) => ({ id: item.ref.id, kind: (item.ref.kind === "feature" ? "feature" : "bug") as LifecycleReleaseKind, title: item.title, detail: item.nativeStatus.label }));
  const initialOptions = [...new Map([
    ...(release?.items ?? []), ...domainItems,
    ...snapshot.deliverables.map((item) => ({ ...item, kind: "deliverable" as const })),
    ...snapshot.builds.map((item) => ({ ...item, kind: "build" as const })),
  ].map((item) => [itemKey(item), item])).values()];
  const options = query === null ? initialOptions : candidates.data?.items ?? [];
  const nextCandidateCursor = candidates.data?.nextCursor;
  const selected = chosen.map(({ kind: itemKind, id }) => ({ kind: itemKind, id }));
  function searchCandidates() { setQuery(search.trim()); setCursor(undefined); setPreviousPages([]); setRefresh((value) => value + 1); }
  const input = { version: version.trim(), targetDate: date || null, notes, knownIssues, items: selected };
  return <section className="lifecycle-form lifecycle-delivery-form" aria-label="编辑版本清单">
    <header className="lifecycle-delivery-heading"><h3>{release ? "维护版本草稿" : "建立版本清单"}</h3>
      <span className="lifecycle-delivery-status" data-state="draft">草稿</span></header>
    <p className="lifecycle-delivery-hint">先选择本次范围，再保存版本与证据快照。发布事实将在保存后单独登记。</p>
    <div className="lifecycle-delivery-fields">
    <label>版本号<input className="input" value={version} disabled={mutation.busy} onChange={(event) => setVersion(event.target.value)} /></label>
    <label>目标日期<input className="input" type="date" value={date} disabled={mutation.busy} onChange={(event) => setDate(event.target.value)} /></label>
    </div>
    <label>变更说明<textarea className="input" value={notes} disabled={mutation.busy} onChange={(event) => setNotes(event.target.value)} /></label>
    <label>已知问题<textarea className="input" value={knownIssues} disabled={mutation.busy} onChange={(event) => setKnownIssues(event.target.value)} /></label>
    <fieldset className="lifecycle-criterion" disabled={mutation.busy}><legend>明确选择本版本包含范围</legend>
      <p className="lifecycle-delivery-hint" role="status">已选择 {chosen.length} / 100 项；切换查找条件或翻页会保留选择。</p>
      {!!chosen.length && <section className="lifecycle-release-chosen" aria-label="已选择的版本范围"><ul className="lifecycle-records lifecycle-delivery-list">{chosen.map((item) =>
        <li key={itemKey(item)}><span className="lifecycle-delivery-record">{ITEM_LABELS[item.kind]} · {item.title}</span>
          <button className="btn ghost small" type="button" aria-label={`移除${ITEM_LABELS[item.kind]}：${item.title}`}
            onClick={() => setChosen((previous) => previous.filter((row) => itemKey(row) !== itemKey(item)))}>移除</button></li>)}</ul></section>}
      <form role="search" aria-label="查找版本候选" className="lifecycle-actions lifecycle-release-search" onSubmit={(event) => { event.preventDefault(); searchCandidates(); }}>
        <Select ariaLabel="查找版本对象类型" value={kind}
        onChange={(value) => { setKind(value); setQuery(search.trim()); setCursor(undefined); setPreviousPages([]); }} options={[
          { value: "feature", label: "功能" }, { value: "bug", label: "Bug" },
          { value: "deliverable", label: "交付物" }, { value: "build", label: "构建" }]} />
        <SearchField ariaLabel="查找版本范围" value={search} onChange={setSearch} />
        <button className="btn small" type="submit">查找本项目对象</button></form>
      <p className="lifecycle-delivery-hint">交付物支持标题、路径、链接或证据；构建支持构建号、仓库或备注。留空可逐页浏览全部候选。</p>
      {candidates.busy && query !== null && <p role="status">正在查找版本候选…</p>}
      {candidates.error && <p role="alert">{errorMessage(candidates.error)}</p>}
      <ul className="lifecycle-records lifecycle-scope-picker lifecycle-delivery-list lifecycle-release-candidates">{options.map((item) => <li key={itemKey(item)}><label>
        <input type="checkbox" checked={chosen.some((row) => itemKey(row) === itemKey(item))}
          disabled={candidates.data?.readOnly || (chosen.length >= 100 && !chosen.some((row) => itemKey(row) === itemKey(item)))}
          onChange={(event) => { const checked = event.target.checked; setChosen((previous) => checked
            ? previous.some((row) => itemKey(row) === itemKey(item)) ? previous : [...previous, item]
            : previous.filter((row) => itemKey(row) !== itemKey(item))); }} />
        <span>{ITEM_LABELS[item.kind]} · {item.title}</span></label><span className="lifecycle-delivery-hint">{item.detail}</span></li>)}</ul>
      {!options.length && (query === null || !candidates.busy) && <p>{query === null ? "当前没有候选。先建立功能、记录 Bug 或登记构建与交付物，再选择版本范围。" : "没有符合条件的本项目候选，请调整查找条件。"}</p>}
      {query !== null && candidates.data && <div className="lifecycle-actions">
        <span>当前第 {previousPages.length + 1} 页 · {candidates.data.total === null ? "总数暂不可用" : `共 ${candidates.data.total} 项`}</span>
        {!!previousPages.length && <button className="btn small" type="button" disabled={candidates.busy} onClick={() => {
          setCursor(previousPages[previousPages.length - 1]); setPreviousPages((pages) => pages.slice(0, -1)); }}>上一页候选</button>}
        {nextCandidateCursor && <button className="btn small" type="button" disabled={candidates.busy} onClick={() => {
          setPreviousPages((pages) => [...pages, cursor]); setCursor(nextCandidateCursor); }}>下一页候选</button>}
      </div>}
    </fieldset>
    {mutation.error && <p role="alert">{errorMessage(mutation.error)}；当前草稿已保留。</p>}
    {mutation.error && release && <button className="btn" type="button" disabled={mutation.busy} onClick={() => void mutation.run("refresh-draft",
      () => queryLifecycleReleases(root, { releaseId: release.id }), (value) => { const latest = value.releases.find((row) => row.id === release.id);
        if (latest) { setRevision(latest.revision); setStillDraft(latest.status === "draft"); } })}>读取最新版本并保留草稿</button>}
    {!stillDraft && <p role="alert">版本已不再是草稿。当前输入已保留，可核对后返回查看已保存记录。</p>}
    <div className="lifecycle-actions"><button className="btn primary" type="button" disabled={!version.trim() || !selected.length || selected.length > 100 || !stillDraft || mutation.busy}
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
