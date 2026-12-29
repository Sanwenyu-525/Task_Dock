import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PackageOpen } from "lucide-react";
import type { EntityRef, LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { queryLifecycleReleases, type LifecycleRelease, type LifecycleReleases } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { EmptyState, InlineDisclosure, WorkspaceState } from "../../../../components/ui";
import { LifecyclePublishDialog, LifecycleReleaseEditor, LifecycleRetroDialog, type ReleaseOption } from "./LifecycleReleaseForms";
import { usePendingReleaseFeedback } from "./releaseFeedbackPending";
import { LifecycleSnapshotSource, type SnapshotSource } from "./LifecycleSnapshotSource";
import { useLifecycleResource } from "./useLifecycleResource";
import { LocalDelivery } from "./LocalDelivery";
import { RemoteDelivery } from "./RemoteDelivery";
import { ReleaseMonitor } from "./ReleaseMonitor";
import { LIFECYCLE_RELATION_LABELS } from "../../../../lib/developmentLifecycleTrace";
import { LIFECYCLE_NATIVE_STATUS_LABELS } from "./LifecycleViews";
import { formatIsoTimestampsInText, formatItemReleaseDetail, formatSnapshotRecordTitle } from "./lifecycleStatus";
import { DELIVERABLE_STATUS_LABELS } from "../../../projectManagement/labels";
import { baselineAllowsDraft, type ReleaseCandidateBaseline } from "./releaseCandidateBaseline";
import { ReleaseArtifactSummary } from "./ReleaseArtifactReview";
import "./lifecycleQualityRelease.css";

const STATUS = { draft: "草稿", published: "已登记发布", withdrawn: "已登记撤回" };
const KINDS: Record<string, string> = { feature: "功能快照", bug: "Bug 快照", deliverable: "交付物快照", build: "构建快照", item: "事项快照",
  issue: "来源需求", requirement: "来源需求", task: "关联任务", acceptance: "人工验收", review: "功能人工验收", item_review: "事项人工验收", evidence: "回归证据" };
const SNAPSHOT_TERMS: Record<string, string> = { ...LIFECYCLE_RELATION_LABELS, ...DELIVERABLE_STATUS_LABELS,
  ...LIFECYCLE_NATIVE_STATUS_LABELS, pass: "通过", fail: "失败", waived: "豁免" };
function snapshotDetail(value: string, kind: string) {
  const normalized = kind === "item" ? formatItemReleaseDetail(value) : value;
  const localized = kind === "item_review" || kind === "review" ? formatIsoTimestampsInText(normalized) : normalized;
  return localized.replace(/^([a-z_]+)(?=[ \t]*(?:[·:：|–—\n\r]|$))/, (word) =>
    (kind === "deliverable" ? DELIVERABLE_STATUS_LABELS[word] : null) ?? SNAPSHOT_TERMS[word] ?? word);
}

export default function LifecycleReleasesView({ root, candidateBaseline, plans, active, revision, readOnly, onSelect, onChanged, onRetryCandidates, targetReleaseId, newDraftRequest }: {
  root: string; candidateBaseline: ReleaseCandidateBaseline; plans: readonly LifecyclePlan[]; active: boolean; revision: number;
  readOnly: boolean; onSelect: (ref: EntityRef) => void; onChanged: () => void;
  onRetryCandidates?: () => void;
  targetReleaseId?: string;
  /** 从交付物等入口带来的新草稿预选：按 token 消费一次，不持久化。 */
  newDraftRequest?: { token: number; items: readonly ReleaseOption[] } | null;
}) {
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<string | null>(targetReleaseId ?? null);
  const [exactId, setExactId] = useState<string | undefined>(targetReleaseId);
  const [beforeId, setBeforeId] = useState<string | undefined>();
  const [previousPages, setPreviousPages] = useState<(string | undefined)[]>([]);
  useEffect(() => { setExactId(targetReleaseId); setSelected(targetReleaseId ?? null); }, [targetReleaseId]);
  const [edit, setEdit] = useState<LifecycleRelease | "new" | null>(null);
  /** 本次新草稿的预选范围：仅来自外部入口，打开其它新建入口时必须清空。 */
  const [draftSeed, setDraftSeed] = useState<readonly ReleaseOption[]>([]);
  function openNewDraft(items: readonly ReleaseOption[] = []) {
    setDraftSeed(items);
    setEdit("new");
  }
  useEffect(() => {
    if (!newDraftRequest) return;
    setDraftSeed(newDraftRequest.items);
    setEdit("new");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只按 token 消费，避免父层重渲染反复打开
  }, [newDraftRequest?.token]);
  const createButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const previousEdit = useRef(edit);
  useLayoutEffect(() => {
    if (previousEdit.current && !edit) {
      (previousEdit.current === "new" ? createButton : editButton).current?.focus();
    }
    previousEdit.current = edit;
  }, [edit]);
  const [dialog, setDialog] = useState<"publish" | "withdraw" | "feedback" | null>(null);
  const [feedbackScope, setFeedbackScope] = useState<{ root: string; releaseId: string } | null>(null);
  const closeFeedback = () => { setDialog(null); setFeedbackScope(null); };
  const [source, setSource] = useState<{ releaseId: string; target: SnapshotSource } | null>(null);
  // 访问过的一级业务组保留挂载。重新激活的首帧也必须等待本次真实读取，
  // 不能把隐藏前的数据当成当前可写快照（useLifecycleResource 的异步 effect 尚未执行）。
  const activeVisitRef = useRef({ active, visit: 0 });
  if (activeVisitRef.current.active !== active) activeVisitRef.current = { active, visit: activeVisitRef.current.visit + 1 };
  const visit = activeVisitRef.current.visit;
  const result = useLifecycleResource(JSON.stringify([root, exactId, beforeId]), async () => ({ visit,
    snapshot: await queryLifecycleReleases(root, exactId ? { releaseId: exactId } : { beforeId }) }), active, revision + refresh);
  const data = result.data?.snapshot ?? null;
  const snapshotBusy = result.busy || (active && result.data?.visit !== visit && !result.error);
  const editSnapshotRef = useRef<{ root: string; snapshot: LifecycleReleases } | null>(null);
  if (!edit) editSnapshotRef.current = null;
  else if (data) editSnapshotRef.current = { root, snapshot: data };
  const editorSnapshot = data ?? (editSnapshotRef.current?.root === root ? editSnapshotRef.current.snapshot : null);
  const current = data?.releases.find((release) => release.id === selected) ?? null;
  const { pending: pendingFeedback } = usePendingReleaseFeedback(current ? { root, releaseId: current.id } : null);
  const matchingFeedback = Boolean(current && feedbackScope?.root === root && feedbackScope?.releaseId === current.id);
  function sourceButton(target: SnapshotSource) {
    if (!current) return null;
    return <button className="btn ghost small" type="button" aria-label={`打开原记录：${target.title}`}
      onClick={() => setSource({ releaseId: current.id, target })}>打开原记录</button>;
  }
  const editable = active && !readOnly && data?.readOnly === false && !result.error;
  // 刷新时允许阅读同一范围的旧快照，但写操作不得从旧修订或旧发布状态发起。
  const canUseReleaseSnapshot = editable && !snapshotBusy;
  const canOpenDraft = canUseReleaseSnapshot && baselineAllowsDraft(candidateBaseline);
  const showingPreviousRelease = data !== null && (snapshotBusy || Boolean(result.error));
  function changed() { closeFeedback(); if (selected) setExactId(selected); setRefresh((value) => value + 1); onChanged(); }
  if (edit && editorSnapshot) {
    const missing = !snapshotBusy && !result.error && data && edit !== "new" && !data.releases.some((item) => item.id === edit.id);
    const snapshotError = result.error ? `版本记录刷新失败：${errorMessage(result.error)}；当前草稿已保留，暂不能保存。`
      : missing ? "本次读取未包含正在维护的版本，草稿已保留，请重新核对。" : undefined;
    // 隐藏/失败时保留内联编辑组件及其未提交数据；真正写入仍由当前快照、候选和权限校验。
    return <LifecycleReleaseEditor key={`${root}:${edit === "new" ? "new" : edit.id}`} root={root} release={edit === "new" ? null : edit}
      active={active} snapshot={editorSnapshot} snapshotBusy={snapshotBusy} snapshotError={snapshotError}
      snapshotReadOnly={readOnly || editorSnapshot.readOnly}
      onRetrySnapshot={snapshotError ? () => { if (missing) setExactId(edit.id); setRefresh((value) => value + 1); } : undefined}
      candidateBaseline={candidateBaseline} initialItems={edit === "new" ? draftSeed : undefined}
      onRetryBaseline={onRetryCandidates} onClose={() => { setEdit(null); setDraftSeed([]); }} onChanged={(id) => {
        setSelected(id); setExactId(id); setEdit(null); setDraftSeed([]); setRefresh((value) => value + 1); onChanged(); }} />;
  }
  return <section className="lifecycle-detail-body lifecycle-delivery-view" aria-label="版本清单与发布记录">
    <header className="lifecycle-delivery-heading lifecycle-release-heading">
      <div className="lifecycle-release-heading-copy">
        <h3>版本清单与发布记录</h3>
        <p className="lifecycle-delivery-hint">把本次交付的功能、Bug、开发事项、构建和交付物固化为可追溯快照。发布与撤回只登记已发生的事实，不执行部署；构建详情在「构建与验收」维护。</p>
      </div>
      <div className="lifecycle-actions">{editable && data && data.releases.length > 0 && <button className="btn primary" type="button" ref={createButton} disabled={!canOpenDraft} onClick={() => { if (canOpenDraft) openNewDraft(); }}>建立版本清单</button>}
      <button className="btn small" type="button" disabled={snapshotBusy} onClick={() => setRefresh((value) => value + 1)}>刷新版本</button></div></header>
    {(exactId || previousPages.length > 0 || data?.nextBeforeId) ? <div className="lifecycle-actions">
      {exactId && <button className="btn small" type="button" onClick={() => { setExactId(undefined); setSelected(null); setBeforeId(undefined); setPreviousPages([]); }}>返回版本列表</button>}
      {!exactId && previousPages.length > 0 && <button className="btn small" type="button" disabled={snapshotBusy} onClick={() => {
        setBeforeId(previousPages[previousPages.length - 1]); setPreviousPages((pages) => pages.slice(0, -1)); setSelected(null);
      }}>上一页版本</button>}
      {!exactId && data?.nextBeforeId && <button className="btn small" type="button" disabled={snapshotBusy} onClick={() => {
        setPreviousPages((pages) => [...pages, beforeId]); setBeforeId(data.nextBeforeId!); setSelected(null);
      }}>更早版本</button>}
    </div> : null}
    {data && snapshotBusy && <p className="lifecycle-release-refreshing" role="status">正在刷新版本记录…</p>}
    {snapshotBusy && !data && <WorkspaceState kind="loading" title="正在读取版本与发布记录" hint="同时核对该项目的构建与交付物。" />}
    {result.error && <WorkspaceState kind={data ? "stale-error" : "error"} density={data ? "inline" : "block"}
      title={data ? "刷新失败，正在显示上次读取结果" : "版本与发布记录读取失败"}
      hint={<>{errorMessage(result.error)}{data ? " 当前版本范围与发布事实可能已过期。" : ""}</>}
      action={<button className="btn small" type="button" onClick={() => setRefresh((value) => value + 1)}>重试</button>} />}
    {!readOnly && data?.readOnly === false && candidateBaseline.state === "loading" &&
      <p role="status">正在读取版本候选，暂不能建立或维护草稿。</p>}
    {!readOnly && data?.readOnly === false && candidateBaseline.state === "error" &&
      <WorkspaceState kind="error" density="inline" title="无法读取版本候选工作项" hint={candidateBaseline.error}
        action={onRetryCandidates ? <button className="btn small" type="button" onClick={onRetryCandidates}>重试读取候选</button> : undefined} />}
    {candidateBaseline.state === "ready" && candidateBaseline.partial && <p className="lifecycle-release-note" role="status">
      候选初始预览已读取 {candidateBaseline.items.length}
      {candidateBaseline.total === null ? " 项工作项（总数未知）" : " / " + candidateBaseline.total + " 项工作项"}
      {candidateBaseline.incompleteSources ? "，部分来源读取失败" : ""}；查找可分类型继续读取，不是完整的可选范围。
    </p>}
    {data?.truncated && <p className="lifecycle-release-note" role="status">当前只读取到部分版本或候选，列表与范围不是全项目统计；请保留历史来源核对。</p>}
    {data && !data.releases.length && <EmptyState size="md" icon={<PackageOpen size={22} aria-hidden="true" />}
      title={showingPreviousRelease ? "上次读取未发现版本清单" : "还没有版本清单"}
      hint={showingPreviousRelease ? "刷新成功后再确认项目是否已有版本清单。" : editable ? "版本清单把要交付的功能、Bug、开发事项、构建和交付物固化为可追溯快照。先整理本次范围，再建立第一份清单。" :
        "当前项目只读，仍可查看已有版本；需要建立清单时请先恢复项目写权限。"}
      action={editable ? <button className="btn" type="button" ref={createButton} disabled={!canOpenDraft} onClick={() => { if (canOpenDraft) openNewDraft(); }}>建立第一份版本清单</button> : undefined} />}
    <div className="lifecycle-release-layout">
    {data && data.releases.length > 0 && <section className="lifecycle-release-list-panel" aria-label="版本列表">
      <div className="lifecycle-release-list-head">
        <h4>版本</h4><span className="lifecycle-delivery-hint">共 {data.releases.length} 个{data.nextBeforeId ? "，还有更早版本可翻页" : ""}</span>
      </div>
      <ul className="lifecycle-records lifecycle-delivery-list lifecycle-release-list">{data.releases.map((release) => <li key={release.id} data-selected={release.id === selected}>
        <button className="lifecycle-release-row" type="button" aria-label={release.version} aria-pressed={release.id === selected}
          onClick={() => setSelected(release.id)}>
          <span className="lifecycle-release-row-top">
            <strong>{release.version}</strong>
            <span className="lifecycle-delivery-status" data-state={release.status}>{STATUS[release.status]}</span>
          </span>
          <span className="lifecycle-delivery-hint">范围 {release.items.length} 项{release.targetDate ? ` · 目标 ${release.targetDate}` : ""}</span>
        </button>
      </li>)}</ul>
    </section>}
    {current && <section className="lifecycle-detail-body lifecycle-release-detail" aria-label="版本详情">
      <header className="lifecycle-delivery-heading"><h4 aria-label={`${current.version} · ${STATUS[current.status]}`}>{current.version}</h4>
        <span className="lifecycle-delivery-status" data-state={current.status}>{STATUS[current.status]}</span></header>
      <dl className="lifecycle-delivery-facts" aria-label="当前版本范围">
        <div><dt>版本范围</dt><dd>{current.items.length} 项</dd></div>
        <div><dt>目标日期</dt><dd>{current.targetDate || "未安排"}</dd></div>
        <div><dt>发布与撤回</dt><dd>{current.events.length} 条记录</dd></div>
      </dl>
      <div className="lifecycle-actions">
        {editable && current.status === "draft" && <><button className="btn primary small" type="button" ref={editButton} disabled={!canOpenDraft} onClick={() => { if (canOpenDraft) setEdit(current); }}>维护版本草稿</button>
          <button className="btn" type="button" disabled={!canUseReleaseSnapshot} onClick={() => { if (canUseReleaseSnapshot) setDialog("publish"); }}>登记发布</button></>}
        {editable && current.status === "published" && !current.locallyManaged && <button className="btn small" type="button" disabled={!canUseReleaseSnapshot} onClick={() => { if (canUseReleaseSnapshot) setDialog("withdraw"); }}>登记撤回</button>}
        {active && (current.locallyManaged || (editable && current.status === "draft" && current.items.some(item => item.review))) &&
          <LocalDelivery key={JSON.stringify([root,current.id,current.revision])} root={root} release={current}
            writable={canUseReleaseSnapshot} onChanged={changed} />}
        {active && current.locallyManaged && <RemoteDelivery key={JSON.stringify(["remote",root,current.id,current.revision])}
          root={root} release={current} writable={canUseReleaseSnapshot} />}
        {active && current.status !== "draft" && <ReleaseMonitor key={JSON.stringify(["monitor",root,current.id])}
          root={root} release={current} plans={plans} writable={canUseReleaseSnapshot} onSelect={onSelect} onChanged={changed} />}
        {active && (pendingFeedback || (editable && current.status !== "draft")) && <button className="btn small" type="button"
          disabled={!pendingFeedback && !canUseReleaseSnapshot} onClick={() => {
            if (!pendingFeedback && !canUseReleaseSnapshot) return;
            setFeedbackScope({ root, releaseId: current.id }); setDialog("feedback");
          }}>{pendingFeedback?.phase === "committed" ? "查看反馈回执" : pendingFeedback ? "核对未确认复盘" : "复盘并回流需求"}</button>}
      </div>
      {current.status === "draft" && <ReleaseArtifactSummary release={current} />}
      <section className="lifecycle-delivery-section" aria-label="版本范围快照"><h5>版本范围快照</h5><ul className="lifecycle-records lifecycle-delivery-list">
        {current.items.map((item) => <li key={`${item.kind}:${item.id}`}><InlineDisclosure className="lifecycle-record-details"
          title={`${KINDS[item.kind] ?? "来源快照"} · ${item.title}`}><p className="lifecycle-prose">{snapshotDetail(item.detail, item.kind)}</p>
          <h6>保存时的追溯信息</h6>
          {item.trace?.length ? <ul>{item.trace.map((record) => <li key={`${record.kind}:${record.id}`}>
            <strong>{KINDS[record.kind] ?? "来源记录"}：{formatSnapshotRecordTitle(record.kind, record.title)}</strong><p className="lifecycle-prose">{snapshotDetail(record.detail, record.kind)}</p>
            {sourceButton(record)}
          </li>)}</ul> : <p>该快照未包含额外追溯条目。</p>}
        </InlineDisclosure>{sourceButton(item)}</li>)}</ul></section>
      <section className="lifecycle-delivery-section"><h5>变更说明</h5><p className="lifecycle-prose">{current.notes || "未填写"}</p></section>
      <section className="lifecycle-delivery-section"><h5>已知问题</h5><p className="lifecycle-prose">{current.knownIssues || "未登记已知问题，不代表没有问题。"}</p></section>
      <section className="lifecycle-delivery-section" aria-label="发布事件历史"><h5>发布与撤回事实</h5>
        {!current.events.length ? <p>尚无发布或撤回记录。</p> :
          <InlineDisclosure title="查看发布与撤回时的验收制品"><ReleaseArtifactSummary release={current} /></InlineDisclosure>}
        <ol className="lifecycle-records lifecycle-delivery-list lifecycle-release-history">{current.events.map((event, index) => <li key={index}>
          <strong>{event.kind === "publish" ? "登记发布" : "登记撤回"} · {formatLocalizedDateTime(event.at)}</strong>
          <p>目标：{event.target} · 方式：{event.method} · 确认人：{event.actor}</p><p className="lifecycle-prose">证据：{event.evidence}</p>
        </li>)}</ol>
      </section>
      <section className="lifecycle-delivery-section" aria-label="版本复盘历史"><h5>复盘与反馈来源</h5>
        {!current.retros.length && <p className="lifecycle-delivery-hint">尚无复盘记录。</p>}<ol className="lifecycle-records lifecycle-delivery-list lifecycle-release-history">
        {current.retros.map((retro, index) => <li key={index}><p>问题：{retro.problem}</p><p>原因：{retro.cause}</p><p>改进行动：{retro.action}</p>
          {retro.issueId && retro.planningProjectId ? <button className="btn ghost small" type="button" onClick={() => onSelect({
            workspaceProjectId: root, kind: "issue", id: retro.issueId!, planningProjectId: retro.planningProjectId,
          })}>打开回流反馈</button> : <p>来源反馈已删除，复盘记录仍保留。</p>}</li>)}</ol></section>
    </section>}
    {data && data.releases.length > 0 && !current && <div className="lifecycle-release-select-note">
      <PackageOpen size={22} aria-hidden="true" />
      <strong>选择版本</strong>
      <span className="lifecycle-delivery-hint">在版本列表中选择一项，查看交付范围、发布记录与复盘。</span>
    </div>}
    </div>
    {current && active && dialog === "feedback" && matchingFeedback && (editable || pendingFeedback) &&
      <LifecycleRetroDialog key={JSON.stringify([root, current.id])} root={root} release={current} plans={plans}
        writable={canUseReleaseSnapshot} snapshotBusy={snapshotBusy} onClose={closeFeedback} onChanged={changed} />}
    {current && editable && dialog && dialog !== "feedback" &&
      <LifecyclePublishDialog key={`${root}:${current.id}:${current.revision}`} root={root} release={current} kind={dialog}
        snapshotBusy={snapshotBusy} onClose={() => setDialog(null)} onChanged={changed} />}
    {active && source && current?.id === source.releaseId && <LifecycleSnapshotSource key={`${root}:${source.target.kind}:${source.target.id}`}
      root={root} source={source.target} onClose={() => setSource(null)} />}
  </section>;
}
