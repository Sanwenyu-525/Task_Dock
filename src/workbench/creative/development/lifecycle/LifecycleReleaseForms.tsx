import { useLayoutEffect, useRef, useState } from "react";
import { Checkbox, DatePicker, Dialog, InlineDisclosure, SearchField, Select } from "../../../../components/ui";
import { queryLifecycleItems, type LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { queryLifecycleReleases, writeLifecycleRelease, type LifecycleRelease, type LifecycleReleaseKind,
  type LifecycleReleases, type ReleaseReview } from "../../../../lib/developmentLifecycleDelivery";
import { queryDevelopmentReleaseCandidates } from "../../../../lib/developmentReleaseCandidates";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import { usePendingReleaseFeedback } from "./releaseFeedbackPending";
import { baselineAllowsDraft, type ReleaseCandidateBaseline } from "./releaseCandidateBaseline";
import { formatItemReleaseDetail } from "./lifecycleStatus";
import { missingArtifacts, ItemReviewHints, ReleaseArtifactDialog, ReleaseArtifactSummary } from "./ReleaseArtifactReview";
import { ReleaseFileCheck, type CheckedDelivery } from "./ReleaseFileCheck";
import "./lifecycleQualityRelease.css";

const ITEM_LABELS: Record<LifecycleReleaseKind, string> = { feature: "功能", bug: "Bug", deliverable: "交付物", build: "构建", item: "事项" };
const SEARCH_HINTS: Record<LifecycleReleaseKind, string> = {
  feature: "按功能标题或描述查找", bug: "按 Bug 标题或描述查找",
  deliverable: "按交付物标题、路径、链接或证据查找", build: "按构建号、仓库或备注查找",
  item: "按事项标题、阶段或状态查找",
};
const itemKey = (item: { kind: LifecycleReleaseKind; id: string }) => JSON.stringify([item.kind, item.id]);
export type ReleaseOption = { kind: LifecycleReleaseKind; id: string; title: string; detail: string; review?: ReleaseReview };

export function LifecycleReleaseEditor({ root, release, snapshot, snapshotBusy = false, active = true,
  snapshotError, snapshotReadOnly = false, onRetrySnapshot, candidateBaseline, initialItems, onRetryBaseline, onClose, onChanged }: {
  root: string; release: LifecycleRelease | null; snapshot: LifecycleReleases; candidateBaseline: ReleaseCandidateBaseline;
  snapshotBusy?: boolean;
  active?: boolean; snapshotError?: string; snapshotReadOnly?: boolean; onRetrySnapshot?: () => void;
  /** 从交付物等外部入口带入的预选范围：只作为本次草稿的初始勾选，不写回任何业务记录。 */
  initialItems?: readonly ReleaseOption[];
  onRetryBaseline?: () => void;
  onClose: () => void; onChanged: (id: string) => void;
}) {
  const versionField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    versionField.current?.focus({ preventScroll: true });
    versionField.current?.scrollIntoView?.({ block: "center" });
  }, []);
  const [version, setVersion] = useState(release?.version ?? "");
  const [date, setDate] = useState(release?.targetDate ?? "");
  const [notes, setNotes] = useState(release?.notes ?? "");
  const [knownIssues, setKnownIssues] = useState(release?.knownIssues ?? "");
  const [revision, setRevision] = useState(release?.revision ?? 0);
  const [stillDraft, setStillDraft] = useState(true);
  const [recheckDenied, setRecheckDenied] = useState(false);
  const [chosen, setChosen] = useState<ReleaseOption[]>(() => {
    const seeded = [...(release?.items ?? []), ...(initialItems ?? [])];
    return [...new Map(seeded.map((item) => [itemKey(item), item])).values()];
  });
  const [checking, setChecking] = useState<ReleaseOption | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState<string | null>(null);
  const [kind, setKind] = useState<LifecycleReleaseKind>("feature");
  const [cursor, setCursor] = useState<string | undefined>();
  const [previousPages, setPreviousPages] = useState<(string | undefined)[]>([]);
  const [refresh, setRefresh] = useState(0);
  const mutation = useLifecycleMutation();
  const candidates = useLifecycleResource(JSON.stringify([root, kind, query, cursor]), async () => {
    if (kind === "deliverable" || kind === "build" || kind === "item") {
      const data = await queryDevelopmentReleaseCandidates({ workspaceProjectId: root, kind, query: query ?? "", limit: 50, cursor });
      return { ...data, partial: Boolean(data.nextCursor) };
    }
    const page = await queryLifecycleItems({ workspaceProjectId: root, typeFilter: kind, query: query ?? "", limit: 50, cursor });
    if (page.workspaceProjectId !== root || page.items.some((item) => item.ref.workspaceProjectId !== root
      || (kind === "feature" ? item.ref.kind !== "feature" : item.ref.kind !== "issue" || item.displayKind !== "bug"))) {
      throw new Error("版本候选与当前项目或对象类型不一致");
    }
    if (page.coverage.state === "error") throw new Error("未能核实当前范围的版本候选");
    return { items: page.items.map((item): ReleaseOption => ({ id: item.ref.id,
      kind, title: item.title, detail: item.nativeStatus.label })),
      total: page.coverage.total, nextCursor: page.nextCursor, readOnly: page.readOnly,
      partial: page.coverage.state === "partial" || page.coverage.truncated || Boolean(page.nextCursor) };
  }, active && query !== null, refresh);
  const domainItems = (candidateBaseline.state === "ready" ? candidateBaseline.items : [])
    .filter((item) => item.ref.kind === "feature" || item.displayKind === "bug")
    .map((item) => ({ id: item.ref.id, kind: (item.ref.kind === "feature" ? "feature" : "bug") as LifecycleReleaseKind, title: item.title, detail: item.nativeStatus.label }));
  const initialOptions = [...new Map([
    ...(release?.items ?? []), ...domainItems,
    ...snapshot.deliverables.map((item) => ({ ...item, kind: "deliverable" as const })),
    ...snapshot.builds.map((item) => ({ ...item, kind: "build" as const })),
  ].map((item) => [itemKey(item), item])).values()];
  const options = query === null ? initialOptions : candidates.data?.items ?? [];
  const nextCandidateCursor = candidates.data?.nextCursor;
  const lookupFailed = query !== null && Boolean(candidates.error);
  const lookupBusy = query !== null && candidates.busy;
  const latest = release && snapshot.releases.find((item) => item.id === release.id);
  const newerRevision = Boolean(latest && latest.revision > revision);
  const noLongerDraft = Boolean(latest && latest.status !== "draft") || !stillDraft;
  const inputDisabled = mutation.busy || snapshotReadOnly || snapshot.readOnly;
  const writable = active && !snapshotBusy && !snapshotError && !snapshotReadOnly && !recheckDenied
    && !newerRevision && !noLongerDraft && baselineAllowsDraft(candidateBaseline) && !snapshot.readOnly
    && !lookupFailed && !lookupBusy && !candidates.data?.readOnly;
  const selected = chosen.map(({ kind: itemKind, id, review }) => ({
    kind: itemKind, id, ...(itemKind === "feature" && review ? { reviewId: review.reviewId } : {}),
  }));
  function searchCandidates() { setQuery(search.trim()); setCursor(undefined); setPreviousPages([]); setRefresh((value) => value + 1); }
  const input = { version: version.trim(), targetDate: date || null, notes, knownIssues, items: selected };
  const canSave = writable && Boolean(input.version) && selected.length > 0
    && selected.length <= 100 && stillDraft && !mutation.busy;
  return <section className="lifecycle-form lifecycle-delivery-form" aria-label="编辑版本清单">
    <header className="lifecycle-delivery-heading"><h3>{release ? "维护版本草稿" : "建立版本清单"}</h3>
      <span className="lifecycle-delivery-status" data-state="draft">草稿</span></header>
    <p className="lifecycle-delivery-hint">填写版本号并至少勾选一项范围后即可保存草稿。发布需另行登记。</p>
    {snapshotBusy && <p role="status">正在刷新版本记录，草稿已保留，暂不能保存。</p>}
    {snapshotError && <div role="alert"><p>{snapshotError}</p>
      {onRetrySnapshot && <button className="btn small" type="button" disabled={!active || snapshotBusy || mutation.busy} onClick={onRetrySnapshot}>重试读取版本</button>}</div>}
    {(snapshotReadOnly || snapshot.readOnly) && <p role="status">当前项目只读，草稿已保留，暂不能保存。</p>}
    {newerRevision && <p role="alert">版本已在其他位置更新，草稿已保留。请读取最新版本后再保存。</p>}
    <div className="lifecycle-delivery-fields">
    <label><span>版本号（必填）</span><input ref={versionField} aria-label="版本号" required className="input" value={version} disabled={inputDisabled} onChange={(event) => setVersion(event.target.value)} /></label>
    <div><span>目标日期</span><DatePicker ariaLabel="目标日期" value={date} disabled={inputDisabled} onChange={setDate} /></div>
    </div>
    <label>变更说明<textarea className="input" value={notes} disabled={inputDisabled} onChange={(event) => setNotes(event.target.value)} /></label>
    <label>已知问题<textarea className="input" value={knownIssues} disabled={inputDisabled} onChange={(event) => setKnownIssues(event.target.value)} /></label>
    <fieldset className="lifecycle-criterion" disabled={inputDisabled}><legend>版本范围（必选，至少一项）</legend>
      <p className="lifecycle-delivery-hint" role="status">已选择 {chosen.length} / 100 项；切换查找条件或翻页会保留选择。</p>
      {!!chosen.length && <section className="lifecycle-release-chosen" aria-label="已选择的版本范围"><ul className="lifecycle-records lifecycle-delivery-list">{chosen.map((item) =>
        <li key={itemKey(item)}><span className="lifecycle-delivery-record">{ITEM_LABELS[item.kind]} · {item.title}
          {item.kind === "feature" && <span className="lifecycle-delivery-hint">{item.review
            ? `已绑定 · ${item.review.artifact.artifactName} · 构建 ${item.review.artifact.buildId} · 关联 ID ${item.review.artifact.buildLinkId}`
            : "未绑定制品，可先保存草稿"}</span>}
          {item.kind === "build" && <span className="lifecycle-delivery-hint">关联 ID {item.id}</span>}</span>
          {item.kind === "feature" && <button className="btn small" type="button" aria-label={`核对验收制品：${item.title}`}
            onClick={() => setChecking(item)}>核对验收制品</button>}
          <button className="btn ghost small" type="button" aria-label={`移除${ITEM_LABELS[item.kind]}：${item.title}`}
            onClick={() => setChosen((previous) => previous.filter((row) => itemKey(row) !== itemKey(item)))}>移除</button></li>)}</ul></section>}
      <form role="search" aria-label="查找版本候选" className="lifecycle-actions lifecycle-release-search" onSubmit={(event) => { event.preventDefault(); searchCandidates(); }}>
        <Select ariaLabel="查找版本对象类型" value={kind}
        onChange={(value) => { setKind(value); setQuery(search.trim()); setCursor(undefined); setPreviousPages([]); }} options={[
          { value: "feature", label: "功能" }, { value: "bug", label: "Bug" },
          { value: "deliverable", label: "交付物" }, { value: "build", label: "构建" }, { value: "item", label: "事项" }]} />
        <SearchField ariaLabel="查找版本范围" value={search} onChange={setSearch} />
        <button className="btn small" type="submit">查找本项目对象</button></form>
      <p className="lifecycle-delivery-hint">{SEARCH_HINTS[kind]}。留空查找可逐页浏览本项目的{ITEM_LABELS[kind]}。</p>
      {candidateBaseline.state === "loading" && <p role="status">正在重新核对版本候选，暂不能保存草稿。</p>}
      {candidateBaseline.state === "error" && <div className="lifecycle-actions">
        <span role="alert">无法读取版本候选：{candidateBaseline.error}；草稿保留。</span>
        {onRetryBaseline && <button className="btn small" type="button" onClick={onRetryBaseline}>重试读取候选</button>}
      </div>}
      {candidateBaseline.state === "ready" && candidateBaseline.readOnly &&
        <p role="status">当前项目只读，暂不能保存草稿。</p>}
      {query === null && candidateBaseline.state === "ready" && candidateBaseline.partial &&
        <p role="status">初始预览只读取了 {candidateBaseline.items.length} 项工作项
          {candidateBaseline.hasNextPage ? "，有更多结果可查找" : ""}
          {candidateBaseline.incompleteSources ? "，部分来源读取失败" : ""}；不是完整的可选范围。</p>}
      {lookupBusy && <p role="status">正在查找版本候选…</p>}
      {candidates.error && <div className="lifecycle-actions">
        <span role="alert">{errorMessage(candidates.error)}；已选范围仍保留。</span>
        <button className="btn small" type="button" onClick={() => {
          if (cursor && candidates.error?.code === "VALIDATION_ERROR") searchCandidates();
          else setRefresh(value => value + 1);
        }}>重试查找候选</button>
      </div>}
      <ul className="lifecycle-records lifecycle-scope-picker lifecycle-delivery-list lifecycle-release-candidates">{options.map((item) => <li key={itemKey(item)}>
        <Checkbox label={`${ITEM_LABELS[item.kind]} · ${item.title}`} checked={chosen.some((row) => itemKey(row) === itemKey(item))}
          disabled={!writable || (chosen.length >= 100 && !chosen.some((row) => itemKey(row) === itemKey(item)))}
          onChange={(checked) => { setChosen((previous) => checked
            ? previous.some((row) => itemKey(row) === itemKey(item)) ? previous
              : [...previous, { kind: item.kind, id: item.id, title: item.title, detail: item.detail }]
            : previous.filter((row) => itemKey(row) !== itemKey(item))); }} />
        <span className="lifecycle-delivery-hint">{item.kind === "item" ? formatItemReleaseDetail(item.detail) : item.detail}{item.kind === "build" && ` · 关联 ID ${item.id}`}</span></li>)}</ul>
      {!options.length && query === null && candidateBaseline.state === "ready" && !candidateBaseline.partial &&
        <p>当前没有候选。先建立功能、记录 Bug 或登记开发事项、构建与交付物，再选择版本范围。</p>}
      {!options.length && query !== null && candidates.data && !lookupBusy && !lookupFailed &&
        <p>{candidates.data.partial ? "此页没有可核实候选，查询范围尚不完整。" :
          "没有符合条件的本项目候选，请调整查找条件。"}</p>}
      {query !== null && (candidates.data || previousPages.length > 0) && <div className="lifecycle-actions">
        {candidates.data && <span>当前第 {previousPages.length + 1} 页 · {candidates.data.total === null
          ? "总数暂不可用" : "共 " + candidates.data.total + " 项"}
          {candidates.data.partial ? " · 当前仅显示可核实的本页候选" : ""}</span>}
        {!!previousPages.length && <button className="btn small" type="button" disabled={lookupBusy} onClick={() => {
          setCursor(previousPages[previousPages.length - 1]); setPreviousPages((pages) => pages.slice(0, -1)); }}>上一页候选</button>}
        {nextCandidateCursor && !lookupFailed && <button className="btn small" type="button" disabled={lookupBusy} onClick={() => {
          setPreviousPages((pages) => [...pages, cursor]); setCursor(nextCandidateCursor); }}>下一页候选</button>}
      </div>}
    </fieldset>
    {active && checking && <ReleaseArtifactDialog root={root} feature={checking} onClose={() => setChecking(null)}
      onChoose={review => {
        setChosen(previous => previous.map(row => row === checking ? { ...row, review } : row));
        setChecking(null);
      }} />}
    {mutation.error && <p role="alert">{errorMessage(mutation.error)}；当前草稿已保留。</p>}
    {(mutation.error || newerRevision || recheckDenied) && release && <button className="btn" type="button"
      disabled={mutation.busy || !active || snapshotBusy || Boolean(snapshotError) || snapshotReadOnly || snapshot.readOnly} onClick={() => void mutation.run("refresh-draft",
      () => queryLifecycleReleases(root, { releaseId: release.id }), (value) => { const latest = value.releases.find((row) => row.id === release.id);
        setRecheckDenied(value.readOnly || !latest);
        if (latest && !value.readOnly) { setRevision(latest.revision); setStillDraft(latest.status === "draft"); } })}>读取最新版本并保留草稿</button>}
    {recheckDenied && <p role="alert">重新核对发现版本不可用或项目已经只读。当前草稿已保留，不能保存。</p>}
    {noLongerDraft && <p role="alert">版本已不再是草稿。当前输入已保留，可核对后返回查看已保存记录。</p>}
    <div className="lifecycle-actions"><button className="btn primary" type="button" disabled={!canSave}
      onClick={() => { if (!canSave) return; void mutation.run({ ...input, releaseId: release?.id, revision }, (operationId) => writeLifecycleRelease(root,
        release ? { kind: "edit", operationId, releaseId: release.id, expectedRevision: revision, ...input }
          : { kind: "create", operationId, ...input }), onChanged); }}>{mutation.busy ? "正在保存…" : "保存版本清单"}</button>
      <button className="btn" type="button" disabled={mutation.busy} onClick={onClose}>返回版本</button></div>
  </section>;
}

export function LifecyclePublishDialog({ root, release, kind, snapshotBusy = false, onClose, onChanged }: {
  root: string; release: LifecycleRelease; kind: "publish" | "withdraw"; snapshotBusy?: boolean; onClose: () => void; onChanged: () => void;
}) {
  const [current, setCurrent] = useState(release);
  const [delivery, setDelivery] = useState<CheckedDelivery | null>(null);
  const [target, setTarget] = useState("");
  const [method, setMethod] = useState("");
  const [evidence, setEvidence] = useState("");
  const mutation = useLifecycleMutation();
  const publish = kind === "publish";
  const needsApproval = publish && current.items.some(item => item.review);
  const incomplete = publish && missingArtifacts(current).length > 0;
  const wrongStatus = current.status !== (publish ? "draft" : "published");
  const valid = !snapshotBusy && target.trim() && method.trim() && evidence.trim() && !wrongStatus && !incomplete
    && !mutation.error && (!needsApproval || delivery);
  const title = kind === "publish" ? "登记发布" : "登记撤回";
  const action = { kind, releaseId: current.id, expectedRevision: current.revision, target, method, evidence,
    ...(needsApproval && delivery ? { approval: delivery.approval } : {}) };
  return <Dialog open title={title} size={needsApproval ? "lg" : "md"} onClose={() => !mutation.busy && onClose()}
    footer={<button className="btn primary" type="button" disabled={!valid || mutation.busy}
      onClick={() => void mutation.run(action, async (operationId) => {
        if (needsApproval) await delivery?.recheck();
        return writeLifecycleRelease(root, { ...action, operationId });
      }, onChanged)}>
      {mutation.busy ? "正在登记…" : `确认${title}`}</button>}>
    <div className="lifecycle-form"><p>版本 {current.version}。登记你已完成的发布或撤回事实，不执行远程部署。</p>
      {snapshotBusy && <p role="status">正在刷新版本记录，填写内容已保留，暂不能登记。</p>}
      {wrongStatus && <p role="alert">版本状态已变化，无法继续{title}。请返回版本详情核对。</p>}
      <InlineDisclosure title={`版本范围 · ${current.items.length} 项`}>
        {current.items.map(item => <p key={itemKey(item)}>{ITEM_LABELS[item.kind]} · {item.title}</p>)}
      </InlineDisclosure>
      <ReleaseArtifactSummary release={current} />
      <ItemReviewHints root={root} items={current.items} />
      {needsApproval && !incomplete && !wrongStatus && !mutation.error &&
        <ReleaseFileCheck key={current.revision} release={current} busy={mutation.busy} onApproval={setDelivery} />}
      <label>实际目标<input className="input" value={target} disabled={mutation.busy} onChange={(event) => setTarget(event.target.value)} /></label>
      <label>实际方式<input className="input" value={method} disabled={mutation.busy} onChange={(event) => setMethod(event.target.value)} /></label>
      <label>发布或撤回证据<textarea className="input" value={evidence} disabled={mutation.busy} onChange={(event) => setEvidence(event.target.value)} /></label>
      {mutation.error && <p role="alert" className="lifecycle-release-note">填写内容已保留。{errorMessage(mutation.error)}</p>}
      {mutation.error && <button className="btn" type="button" disabled={mutation.busy} onClick={() => {
        setDelivery(null);
        void mutation.run("refresh-release", async () => {
          const value = await queryLifecycleReleases(root, { releaseId: release.id });
          const latest = value.releases.find(row => row.id === release.id);
          if (!latest || value.readOnly) throw new Error("此版本不可用或项目已只读，请返回版本详情核对。");
          return latest;
        }, setCurrent);
      }}>读取最新版本后核对</button>}
    </div>
  </Dialog>;
}

export function LifecycleRetroDialog({ root, release, plans, writable, snapshotBusy = false, onClose, onChanged }: {
  root: string; release: LifecycleRelease; plans: readonly LifecyclePlan[]; writable: boolean; snapshotBusy?: boolean; onClose: () => void; onChanged: () => void;
}) {
  const scope = { root, releaseId: release.id };
  const { pending, store } = usePendingReleaseFeedback(scope);
  const writablePlans = plans.filter(plan => !plan.archived);
  const [planId, setPlanId] = useState(writablePlans.find(plan => plan.active)?.id ?? (writablePlans.length === 1 ? writablePlans[0].id : ""));
  const [problem, setProblem] = useState(""); const [cause, setCause] = useState(""); const [action, setAction] = useState("");
  const [issueKind, setIssueKind] = useState<"bug" | "improvement">("improvement");
  const [revision, setRevision] = useState(release.revision);
  const [localError, setLocalError] = useState<string | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [recordReadOnly, setRecordReadOnly] = useState(false);
  const [reading, setReading] = useState(false);
  const alive = useRef(false);
  const readLock = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const input = { kind: "feedback" as const, releaseId: release.id, expectedRevision: revision,
    planningProjectId: planId, problem, cause, action, issueKind };
  const shown = pending?.original ?? input;
  const busy = reading || pending?.phase === "writing" || pending?.phase === "checking";
  const writablePlan = (id: string) => writablePlans.some(plan => plan.id === id);
  const canWrite = writable && !snapshotBusy && !recordReadOnly && release.status !== "draft";
  const stale = needsRefresh || release.revision > revision;
  const canSubmit = !pending && canWrite && !busy && !stale && writablePlan(planId)
    && Boolean(problem.trim() && cause.trim() && action.trim());
  const canRetry = pending?.phase === "unknown" && canWrite && !busy && writablePlan(pending.original.planningProjectId);
  const locked = Boolean(pending) || busy || !canWrite;
  async function readLatest() {
    if (readLock.current) return;
    readLock.current = true; setReading(true); setNeedsRefresh(true); setLocalError(null);
    try {
      const value = await queryLifecycleReleases(root, { releaseId: release.id });
      const latest = value.releases.find(row => row.id === release.id);
      if (!latest) throw new Error("本次未读取到原版本，请重新核对。");
      if (!alive.current) return;
      setRevision(latest.revision); setRecordReadOnly(value.readOnly || latest.status === "draft");
      setNeedsRefresh(false);
    } catch (cause) { if (alive.current) setLocalError(errorMessage(cause)); }
    finally { readLock.current = false; if (alive.current) setReading(false); }
  }
  async function send(retry: boolean) {
    setLocalError(null);
    const result = retry ? await store.retry(scope) : await store.start(scope, input);
    if (!alive.current) return;
    if (result.state === "saved") {
      store.acknowledge(scope, result.original.operationId);
      onChanged();
    } else if (result.state === "failed" && !result.uncertain) {
      setLocalError(errorMessage(result.error));
      if (result.error.code === "CONFLICT") setNeedsRefresh(true);
    }
  }
  async function check() {
    const original = pending?.original;
    if (!original) return;
    const result = await store.check(scope);
    if (!alive.current) return;
    if (result === "revisionChanged") {
      // Exact retry conflict, newer CAS and repeated NotObserved proved the
      // old revision cannot commit. Restore the original draft for an explicit
      // NEW submit only after a separate successful authoritative read.
      setPlanId(original.planningProjectId); setProblem(original.problem); setCause(original.cause);
      setAction(original.action); setIssueKind(original.issueKind);
      await readLatest();
    }
  }
  function acknowledge() {
    if (pending?.phase !== "committed") return;
    store.acknowledge(scope, pending.original.operationId); onChanged();
  }
  const error = pending?.error ? errorMessage(pending.error) : localError;
  return <Dialog open title="复盘并回流需求" onClose={() => !busy && onClose()}
    footer={pending?.phase === "committed" ? <button className="btn primary" type="button" onClick={acknowledge}>返回版本</button>
      : pending ? <button className="btn primary" type="button" disabled={!canRetry} onClick={() => void send(true)}>重试同一次反馈</button>
      : <button className="btn primary" type="button" disabled={!canSubmit} onClick={() => void send(false)}>确认登记并建立反馈</button>}>
    <div className="lifecycle-form"><p>版本 {release.version} 的反馈会成为明确计划内的新需求或 Bug，并保留与版本的来源关系。</p>
      {snapshotBusy && <p role="status">正在刷新版本记录，复盘草稿已保留，暂不能提交。</p>}
      {!canWrite && !snapshotBusy && <p role="status">当前版本不可写。已有原请求仍可只读核对。</p>}
      {error && <p role="alert">{error}；复盘草稿已保留。</p>}
      {pending && <p role="status">{pending.phase === "committed"
        ? `已核对原提交的历史反馈标识：${pending.historicalReceipt?.issueId}。当前对象是否仍存在，请返回版本历史核对。`
        : pending.phase === "writing" ? "正在提交本次反馈…"
        : pending.phase === "checking" ? "正在核对原请求历史回执…"
        : pending.notObserved ? "尚未观察到提交回执，不代表未提交。原请求保持不变。"
        : "写入结果尚未确认。请核对本次回执，或在可写时精确重试。"} </p>}
      {pending?.phase === "unknown" && <button className="btn" type="button" disabled={busy}
        onClick={() => void check()}>核对本次反馈回执</button>}
      {!pending && (stale || localError) && <button className="btn" type="button" disabled={busy}
        onClick={() => void readLatest()}>读取最新版本并保留复盘草稿</button>}
      <label>反馈计划<Select ariaLabel="复盘反馈计划" value={shown.planningProjectId} disabled={locked} onChange={setPlanId}
        options={plans.filter(plan => !plan.archived || (Boolean(pending) && plan.id === shown.planningProjectId))
          .map(plan => ({ value: plan.id, label: plan.title }))}
        placeholder="明确选择反馈计划" /></label>
      {pending && !plans.some(plan => plan.id === shown.planningProjectId) && <p>原反馈计划：{shown.planningProjectId}（历史标识）</p>}
      <label>反馈类型<Select ariaLabel="复盘反馈类型" value={shown.issueKind} disabled={locked} onChange={setIssueKind}
        options={[{ value: "improvement", label: "改进需求" }, { value: "bug", label: "Bug" }]} /></label>
      <label>问题<textarea className="input" value={shown.problem} disabled={locked} onChange={(event) => setProblem(event.target.value)} /></label>
      <label>原因<textarea className="input" value={shown.cause} disabled={locked} onChange={(event) => setCause(event.target.value)} /></label>
      <label>改进行动<textarea className="input" value={shown.action} disabled={locked} onChange={(event) => setAction(event.target.value)} /></label>
    </div>
  </Dialog>;
}
