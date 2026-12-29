import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, FileSearch, History as HistoryIcon, RefreshCw } from "lucide-react";
import { InlineDisclosure, StatusBadge, WorkspaceState } from "../../../../components/ui";
import { queryLifecycleQuality } from "../../../../lib/developmentLifecycleDelivery";
import { writeLifecycleItem } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import { dwsGitRiskProbe } from "../ipc";
import LifecycleEvidenceDetail, { type LifecycleEvidenceRef } from "./LifecycleEvidenceDetail";
import "./lifecycleQualityRelease.css";
import AcceptanceForm, { VERDICTS } from "./ReviewAcceptanceForm";
import { assertionStatus, ReviewArtifact } from "./ReviewArtifact";

const VERDICT_TONE = { pass: "success", fail: "danger", blocked: "warning", waived: "neutral" } as const;
const QUALITY_STATES = {
  unrecorded: { label: "未登记人工验收", tone: "neutral", lead: "还没有人工验收记录。请先核对验收标准与可读证据，再逐条登记结论。" },
  current: { label: "对应当前读取快照", tone: "info", lead: "当前修订已有验收记录，覆盖不等于通过。制品结论仅适用于所选制品。" },
  stale: { label: "范围有变化，待复验", tone: "warning", lead: "读取范围已经变化：已有记录对应旧快照，需要重新核对标准与证据后再登记。" },
} as const;
type ReviewState = keyof typeof QUALITY_STATES;
export default function LifecycleQualityPanel({ workspaceProjectId, featureId, readOnly, onClose, onFeature, onEvidence, onChanged, onNavigationLockChange }: {
  workspaceProjectId: string; featureId: string; readOnly: boolean; onClose: () => void;
  onFeature: () => void; onEvidence: () => void; onChanged: () => void; onNavigationLockChange?: (locked: boolean) => void;
}) {
  const [{ revision: refresh, requiredProbeRevision }, setRefresh] = useState({ revision: 0, requiredProbeRevision: 0 });
  function refreshScope(afterProbe = false) {
    setRefresh((previous) => ({
      revision: previous.revision + 1,
      requiredProbeRevision: afterProbe ? previous.revision + 1 : previous.requiredProbeRevision,
    }));
  }
  const [editing, setEditing] = useState(false);
  const register = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) register.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const [evidence, setEvidence] = useState<LifecycleEvidenceRef | null>(null);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const probe = useLifecycleMutation();
  const completion = useLifecycleMutation();
  // 新增侧栏入口只在详情无草稿、无写入/证据操作时可切换；保留原返回按钮行为。
  useLayoutEffect(() => {
    onNavigationLockChange?.(editing || probe.busy || completion.busy || Boolean(evidence));
  }, [editing, probe.busy, completion.busy, evidence, onNavigationLockChange]);
  const quality = useLifecycleResource(JSON.stringify([workspaceProjectId, featureId]), async () => {
    const result = await queryLifecycleQuality(workspaceProjectId, featureId);
    if (result.featureId !== featureId) throw new Error("质量记录与当前功能不一致");
    return { result, refresh };
  }, true, refresh);
  const data = quality.data?.result;
  // The resource hook retains its old data until the effect for a new revision runs.
  // Keep registration disabled across that gap and if the post-probe refresh fails.
  const registrationPending = completion.busy || probe.busy || quality.busy || (quality.data?.refresh ?? -1) < requiredProbeRevision;
  const lastReview = data?.history[0];
  const reviewState: ReviewState = lastReview?.current ? "current" : lastReview ? "stale" : "unrecorded";
  const state = QUALITY_STATES[reviewState];
  const criteria = (data?.criteria ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const availableEvidence = data ? data.evidence.filter((entry) => entry.available).length : 0;
  const lastReviewAt = data?.history.reduce<string | null>((latest, record) => (!latest || record.at > latest ? record.at : latest), null) ?? null;
  const writable = !readOnly && Boolean(data) && !data?.readOnly;
  const canAccept = writable && Boolean(data?.criteria.trim()) && !editing && !completion.busy;
  const passed = lastReview?.current && criteria.length > 0 && lastReview.results.length === criteria.length
    && lastReview.results.every((row, index) => row.verdict === "pass" && row.criterion === criteria[index]);
  const canFinish = writable && data?.completed === false && !!data.planId && data.pendingBugs === 0
    && passed && !editing && !quality.error && !registrationPending && quality.data?.refresh === refresh;
  function finish() {
    if (!canFinish || !data?.planId || !lastReview) return;
    const ref = { workspaceProjectId, kind: "feature" as const, id: featureId, planningProjectId: data.planId };
    void completion.run([ref, data.revision, lastReview.id], async () => {
      const latest = await queryLifecycleQuality(workspaceProjectId, featureId);
      if (latest.featureId !== featureId || latest.planId !== ref.planningProjectId || latest.revision !== data.revision
        || latest.completed || latest.readOnly || latest.pendingBugs !== 0 || !latest.history[0]?.current
        || latest.history[0].id !== lastReview.id || latest.scopeVersion !== data.scopeVersion)
        throw new Error("验收依据已变化，请刷新证据并重新核对。");
      await writeLifecycleItem(ref, data.revision, { kind: "feature", patch: { status: "completed" } });
    }, () => { refreshScope(); onChanged(); });
  }
  return <section className="lifecycle-detail-body lifecycle-delivery-view lq-detail" aria-label="功能质量与验收">
    <div className="lq-detail-nav">
      <button className="btn ghost small" type="button" disabled={completion.busy} onClick={onClose}>
        <ArrowLeft size={14} aria-hidden="true" />返回验收待办</button>
      <span className="lq-detail-scope">研发管理 · 质量与验收</span>
    </div>
    <header className="lq-detail-head">
      <div className="lq-detail-title">
        <h3>{data?.title ?? "功能质量与验收"}</h3>
        <div className="lq-detail-badges">
          {data && <strong>功能修订 {data.revision}</strong>}
          {data ? <StatusBadge tone={state.tone} size="sm">{state.label}</StatusBadge> : null}
          {readOnly || data?.readOnly ? <StatusBadge tone="neutral" size="sm">只读</StatusBadge> : null}
        </div>
        {data && <p className="lq-lead">{passed
          ? "最新验收已逐项通过。功能完成状态与验收结论分别记录。"
          : state.lead}</p>}
        {lastReview?.current && <p className="lq-run-summary">{lastReview.artifact
          ? `仅限 ${lastReview.artifact.artifactName} · 构建 ${lastReview.artifact.buildId}`
          : "仅人工记录，未绑定制品"}</p>}
        {lastReview && !lastReview.current && <p className="lq-banner is-warning">修订 {lastReview.featureRevision} 待复验 · {lastReview.staleReason || "验收范围已变化"}</p>}
      </div>
      <div className="lq-detail-actions">
        <button className="btn small" type="button" disabled={completion.busy} onClick={onFeature}>打开功能与标准</button>
        {canFinish || completion.busy ? <button type="button" className="btn primary small" disabled={!canFinish}
          onClick={finish}>{completion.busy ? "正在核对验收…" : "标记功能完成"}</button> : null}
        <button className="btn small" type="button" disabled={quality.busy || (editing && writable)} onClick={() => refreshScope()}>
          <RefreshCw size={14} aria-hidden="true" />刷新证据</button>
        {writable && <button className="btn small" type="button" disabled={probe.busy || quality.busy || completion.busy}
          onClick={() => void probe.run(workspaceProjectId, () => dwsGitRiskProbe(workspaceProjectId), ({ risk }) => {
            const latest = risk.history[0];
            setProbeNotice(risk.persisted ? `代码快照已更新${latest?.dirtyCount !== null && latest?.dirtyCount !== undefined ? `，工作树变更 ${latest.dirtyCount} 项` : ""}。请按新的读取范围核对；当前表单草稿保留。`
              : "探测完成，但探测记录未写入；当前验收范围未自动更新。");
            refreshScope(true); onChanged();
          })}>{probe.busy ? "正在探测代码…" : "更新代码快照"}</button>}
        <button className="btn ghost small" type="button" onClick={onEvidence}>查看项目全部交接</button>
      </div>
    </header>
    {!!data?.pendingBugs && <p role="alert">还有 {data.pendingBugs} 个影响此功能的 Bug 未验证。请从功能详情打开关联 Bug，完成修复与复测后再登记全部通过。</p>}
    {data?.completed && !quality.busy && !quality.error && <p role="status">功能状态已完成{!passed ? "，验收依据需要复核" : "，当前验收全部通过"}。</p>}
    {completion.error && !data?.completed && <p role="alert">{errorMessage(completion.error)}</p>}
    {quality.busy && !data && <WorkspaceState kind="loading" title="正在读取功能、任务与证据的覆盖范围" />}
    {quality.busy && data && <WorkspaceState kind="refreshing" density="inline" title="正在刷新验收范围" hint="数值仍是上次读取结果，草稿不受影响。" />}
    {quality.error && <WorkspaceState kind={data ? "stale-error" : "error"} density={data ? "inline" : "block"}
      title={data ? "刷新失败，正在显示上次读取的验收范围" : "功能质量与验收读取失败"}
      hint={errorMessage(quality.error)}
      action={<button className="btn small" type="button" onClick={() => refreshScope()}>重试</button>} />}
    {probe.error && <p className="lq-banner is-error" role="alert"><span>代码探测失败：{errorMessage(probe.error)}</span></p>}
    {probeNotice && <p className="lq-banner" role="status"><span>{probeNotice}</span></p>}
    {data && <>
      <dl className="lq-facts" aria-label="当前验收状态">
        <div><dt>{data.requiresArtifact ? "可选测试执行" : "可读证据"}</dt><dd className="lq-fact-value">{data.requiresArtifact
          ? `${data.artifactRuns?.filter((run) => !run.unavailableReason).length ?? 0} 次${data.runsTruncated ? "（部分）" : ""}`
          : `${availableEvidence} / ${data.evidence.length} 项`}</dd></div>
        <div><dt>最近人工验收</dt><dd className="lq-fact-value">{lastReviewAt ? formatLocalizedDateTime(lastReviewAt) : "尚未登记"}</dd></div>
        <div className="lq-fact-snapshot"><dt>{data.requiresArtifact ? "项目快照（非制品提交）"
          : !data.codeSnapshot && lastReview?.current && lastReview.codeSnapshot ? "人工验收快照" : "代码快照"}</dt>
          <dd>{data.codeSnapshot || (!data.requiresArtifact && lastReview?.current && lastReview.codeSnapshot) || "未记录"}</dd></div>
      </dl>
      {readOnly || data.readOnly ? <WorkspaceState kind="archived" density="inline" title="当前功能只读"
        hint="可查看验收标准、证据与历史；登记人工验收与更新代码快照已停用。" /> : null}

      {!editing && <section className="lq-section" aria-label="验收标准">
        <header className="lq-section-head"><h4>验收标准</h4>
          <p className="lq-section-note">{criteria.length ? `${criteria.length} 条，需逐条给出结论` : "尚未填写，登记前需要在功能编辑器中补充"}</p></header>
        {criteria.length
          ? <ol className="lq-criteria">{criteria.map((criterion, index) => <li key={`${index}:${criterion}`}>{criterion}</li>)}</ol>
          : <div className="lq-section-empty"><p>这个功能还没有验收标准，无法逐条登记人工结论。</p>
            <button className="btn small" type="button" onClick={onFeature}>在功能与标准中补充</button></div>}
      </section>}

      <section className="lq-section" aria-label="可追溯证据">
        <header className="lq-section-head"><h4>{data.requiresArtifact ? "其他参考证据" : "代码快照与证据覆盖"}</h4>
          <p className="lq-section-note">{availableEvidence} / {data.evidence.length} 项可读取 · 证据正文在独立面板中查看</p></header>
        {data.truncated && <p className="lq-banner" role="status"><span>证据已截断，仅展示当前读取范围，不能据此认定全功能已通过。</span></p>}
        {data.unavailableSources.length > 0 && <p className="lq-banner" role="status"><span>部分来源读取失败：{data.unavailableSources.join("、")}。其余记录仍可查看。</span></p>}
        {!data.evidence.length
          ? <div className="lq-section-empty"><p>{data.requiresArtifact ? "暂无其他参考证据。制品报告在登记时选择。" : "尚无可读取证据。可从关联任务、功能交接与人工验收入口补充，也可如实登记失败或阻塞。"}</p></div>
          : <ul className="lq-evidence">{data.evidence.map((entry) => <li key={`${entry.kind}:${entry.id}`}>
            <div className="lq-evidence-main">
              <InlineDisclosure title={`${entry.title} · ${entry.available ? "可读取" : "引用失效或不可读取"}`}>
                <p className="lifecycle-prose">{entry.detail}</p></InlineDisclosure>
              <span className="lq-evidence-meta"><time dateTime={entry.at}>{formatLocalizedDateTime(entry.at)}</time></span>
            </div>
            <button className="btn ghost small" type="button" onClick={() => setEvidence(entry)}>
              <FileSearch size={13} aria-hidden="true" />查看证据正文与结果</button></li>)}</ul>}
      </section>

      {editing && <AcceptanceForm quality={data} workspaceProjectId={workspaceProjectId} readOnly={!writable} registrationPending={registrationPending}
        onClose={() => setEditing(false)} onChanged={() => { setEditing(false); refreshScope(); onChanged(); }} />}
      {!editing && <section className="lq-section" aria-label="人工验收操作">
        <header className="lq-section-head"><h4>人工验收</h4>
          <p className="lq-section-note">{data.requiresArtifact ? "通过需逐条绑定所选制品的通过断言" : "通过必须绑定可读证据；失败、阻塞、豁免需要说明理由"}</p></header>
        <div className="lq-section-empty">
          <p>{data.criteria.trim()
            ? (writable ? data.requiresArtifact ? "选择一次测试执行，核对报告与每条标准后登记。其他参考证据不能用于判定通过。" : "核对上方标准与证据后，逐条记录本次结论；登记会追加一条不可覆盖的记录。" : "当前功能只读，不能登记新的验收结论。")
            : "补充验收标准后才能登记人工结论。"}</p>
          {canAccept && <button ref={register} className="btn primary small" type="button" onClick={() => setEditing(true)}>登记人工验收</button>}
        </div>
      </section>}

      <section className="lq-section" aria-label="人工验收历史">
        <header className="lq-section-head"><h4><HistoryIcon size={15} aria-hidden="true" />人工验收历史</h4>
          <p className="lq-section-note">{data.history.length ? `${data.history.length} 条，按保存顺序保留` : "尚无记录"}</p></header>
        {!data.history.length
          ? <div className="lq-section-empty"><p>还没有人工验收记录。首次登记会记录验收者、代码快照与每条标准的结论。</p></div>
          : <ul className="lq-history">{data.history.map((record) => <li key={record.id}><InlineDisclosure title={<span className="lq-history-title">
              <time dateTime={record.at}>{formatLocalizedDateTime(record.at)}</time>
              <strong>修订 {record.featureRevision}</strong>
              <span>{record.artifact ? `仅限 ${record.artifact.artifactName} · 构建 ${record.artifact.buildId}` : "仅人工记录"}</span>
              <StatusBadge tone={record.current ? "info" : "warning"} size="sm">{record.current ? "对应当前读取快照" : "历史快照，当前范围需重新核对"}</StatusBadge>
              {record.staleReason && <strong className="lq-stale">待复验 · {record.staleReason}</strong>}</span>}>
            <p className="lq-history-meta">验收者：{record.actor}{!record.artifact && ` · 代码快照：${record.codeSnapshot ?? "未记录"}`}</p>
            {record.artifact && <ReviewArtifact run={record.artifact} />}
            <button className="btn ghost small" type="button" onClick={() => setEvidence({ kind: "review", id: record.id,
              title: `${data.title} · 人工验收` })}>查看本次人工验收原结果</button>
            <ul className="lq-history-results">{record.results.map((result, index) => <li key={index}>
              <StatusBadge tone={VERDICT_TONE[result.verdict]} size="sm">{VERDICTS[result.verdict]}</StatusBadge>
              <span className="lq-history-criterion">{result.criterion}{result.note ? ` · ${result.note}` : ""}</span>
              {result.assertionName && <span className="lq-run-assertion">测试断言 · {result.assertionName} · {assertionStatus(result.assertionStatus)}</span>}
              {result.evidenceId && result.evidenceKind !== "artifact_test" && <button className="btn ghost small" type="button"
                onClick={() => setEvidence({ kind: result.evidenceKind, id: result.evidenceId, title: result.evidenceTitle })}>
                {result.evidenceTitle ?? data.evidence.find((entry) => entry.id === result.evidenceId && entry.kind === result.evidenceKind)?.title ?? "历史证据引用"}
              </button>}</li>)}</ul>
          </InlineDisclosure></li>)}</ul>}
      </section>
    </>}
    {evidence && <LifecycleEvidenceDetail workspaceProjectId={workspaceProjectId} evidence={evidence}
      sourceLabel="功能质量与验收" onClose={() => setEvidence(null)} />}
  </section>;
}
