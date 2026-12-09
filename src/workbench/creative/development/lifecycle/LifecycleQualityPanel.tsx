import { useEffect, useRef, useState } from "react";
import { ArrowLeft, FileSearch, History as HistoryIcon, ListChecks, RefreshCw } from "lucide-react";
import { Select, StatusBadge, WorkspaceState } from "../../../../components/ui";
import { acceptLifecycleFeature, queryLifecycleQuality, type LifecycleCriterionResult, type LifecycleQuality } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import { dwsGitRiskProbe } from "../ipc";
import LifecycleEvidenceDetail, { type LifecycleEvidenceRef } from "./LifecycleEvidenceDetail";
import "./lifecycleQualityRelease.css";

const VERDICTS = { pass: "通过", fail: "失败", blocked: "阻塞", waived: "豁免" };
const VERDICT_TONE = { pass: "success", fail: "danger", blocked: "warning", waived: "neutral" } as const;
const QUALITY_STATES = {
  unrecorded: { label: "未登记人工验收", tone: "neutral", lead: "还没有人工验收记录。请先核对验收标准与可读证据，再逐条登记结论。" },
  current: { label: "对应当前读取快照", tone: "info", lead: "已有记录对应保存时的读取快照。代码或验收标准变化后需要复验，历史记录不会被当前数据覆盖。" },
  stale: { label: "范围有变化，待复验", tone: "warning", lead: "读取范围已经变化：已有记录对应旧快照，需要重新核对标准与证据后再登记。" },
} as const;
type ReviewState = keyof typeof QUALITY_STATES;
type DraftResult = Omit<LifecycleCriterionResult, "verdict"> & { verdict: "" | LifecycleCriterionResult["verdict"] };
const criteriaRows = (criteria: string): DraftResult[] => criteria.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)
  .map((criterion) => ({ criterion, verdict: "", evidenceKind: "", evidenceId: "", note: "" }));
function alignCriteria(criteria: string, previous: DraftResult[]) {
  const occurrences = new Map<string, number>();
  return criteriaRows(criteria).map((row) => {
    const occurrence = occurrences.get(row.criterion) ?? 0;
    occurrences.set(row.criterion, occurrence + 1);
    return previous.filter((entry) => entry.criterion === row.criterion)[occurrence] ?? row;
  });
}

export default function LifecycleQualityPanel({ workspaceProjectId, featureId, readOnly, onClose, onFeature, onEvidence, onChanged }: {
  workspaceProjectId: string; featureId: string; readOnly: boolean; onClose: () => void;
  onFeature: () => void; onEvidence: () => void; onChanged: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(false);
  const [evidence, setEvidence] = useState<LifecycleEvidenceRef | null>(null);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const probe = useLifecycleMutation();
  const quality = useLifecycleResource(JSON.stringify([workspaceProjectId, featureId]), async () => {
    const result = await queryLifecycleQuality(workspaceProjectId, featureId);
    if (result.featureId !== featureId) throw new Error("质量记录与当前功能不一致");
    return result;
  }, true, refresh);
  const data = quality.data;
  const reviewState: ReviewState = data?.history.some((record) => record.current) ? "current" : data?.history.length ? "stale" : "unrecorded";
  const state = QUALITY_STATES[reviewState];
  const criteria = (data?.criteria ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const availableEvidence = data ? data.evidence.filter((entry) => entry.available).length : 0;
  const lastReviewAt = data?.history.reduce<string | null>((latest, record) => (!latest || record.at > latest ? record.at : latest), null) ?? null;
  const writable = !readOnly && Boolean(data) && !data?.readOnly;
  const canAccept = writable && Boolean(data?.criteria.trim()) && !editing;
  return <section className="lifecycle-detail-body lifecycle-delivery-view lq-detail" aria-label="功能质量与验收">
    <div className="lq-detail-nav">
      <button className="btn ghost small" type="button" onClick={onClose}>
        <ArrowLeft size={14} aria-hidden="true" />返回验收待办</button>
      <span className="lq-detail-scope">研发管理 · 工作项 · 质量</span>
    </div>
    <header className="lq-detail-head">
      <div className="lq-detail-title">
        <h3>{data?.title ?? "功能质量与验收"}</h3>
        <div className="lq-detail-badges">
          {data ? <StatusBadge tone={state.tone} size="sm">{state.label}</StatusBadge> : null}
          {readOnly || data?.readOnly ? <StatusBadge tone="neutral" size="sm">只读</StatusBadge> : null}
        </div>
        <p className="lq-lead">{state.lead}</p>
      </div>
      <div className="lq-detail-actions">
        <button className="btn small" type="button" onClick={onFeature}>打开功能与标准</button>
        <button className="btn small" type="button" disabled={quality.busy || editing} onClick={() => setRefresh((value) => value + 1)}>
          <RefreshCw size={14} aria-hidden="true" />刷新证据</button>
        {writable && <button className="btn small" type="button" disabled={probe.busy || quality.busy}
          onClick={() => void probe.run(workspaceProjectId, () => dwsGitRiskProbe(workspaceProjectId), ({ risk }) => {
            const latest = risk.history[0];
            setProbeNotice(risk.persisted ? `代码快照已更新${latest?.dirtyCount !== null && latest?.dirtyCount !== undefined ? `，工作树变更 ${latest.dirtyCount} 项` : ""}。请按新的读取范围核对；当前表单草稿保留。`
              : "探测完成，但探测记录未写入；当前验收范围未自动更新。");
            setRefresh((value) => value + 1); onChanged();
          })}>{probe.busy ? "正在探测代码…" : "更新代码快照"}</button>}
        <button className="btn ghost small" type="button" onClick={onEvidence}>查看项目全部交接</button>
      </div>
    </header>
    {quality.busy && !data && <WorkspaceState kind="loading" title="正在读取功能、任务与证据的覆盖范围" />}
    {quality.busy && data && <WorkspaceState kind="refreshing" density="inline" title="正在刷新验收范围" hint="数值仍是上次读取结果，草稿不受影响。" />}
    {quality.error && <WorkspaceState kind={data ? "stale-error" : "error"} density={data ? "inline" : "block"}
      title={data ? "刷新失败，正在显示上次读取的验收范围" : "功能质量与验收读取失败"}
      hint={errorMessage(quality.error)}
      action={<button className="btn small" type="button" onClick={() => setRefresh((value) => value + 1)}>重试</button>} />}
    {probe.error && <p className="lq-banner is-error" role="alert"><span>代码探测失败：{errorMessage(probe.error)}</span></p>}
    {probeNotice && <p className="lq-banner" role="status"><span>{probeNotice}</span></p>}
    {data && <>
      <dl className="lq-facts" aria-label="当前验收状态">
        <div><dt>可读证据</dt><dd className="lq-fact-value">{availableEvidence} / {data.evidence.length} 项</dd></div>
        <div><dt>最近人工验收</dt><dd className="lq-fact-value">{lastReviewAt ? formatLocalizedDateTime(lastReviewAt) : "尚未登记"}</dd></div>
        <div className="lq-fact-snapshot"><dt>代码快照</dt><dd>{data.codeSnapshot || "未记录"}</dd></div>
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
        <header className="lq-section-head"><h4>代码快照与证据覆盖</h4>
          <p className="lq-section-note">{availableEvidence} / {data.evidence.length} 项可读取 · 证据正文在独立面板中查看</p></header>
        {data.truncated && <p className="lq-banner" role="status"><span>证据已截断，仅展示当前读取范围，不能据此认定全功能已通过。</span></p>}
        {data.unavailableSources.length > 0 && <p className="lq-banner" role="status"><span>部分来源读取失败：{data.unavailableSources.join("、")}。其余记录仍可查看。</span></p>}
        {!data.evidence.length
          ? <div className="lq-section-empty"><p>尚无可读取证据。可从关联任务、功能交接与人工验收入口补充，也可如实登记失败或阻塞。</p></div>
          : <ul className="lq-evidence">{data.evidence.map((entry) => <li key={`${entry.kind}:${entry.id}`}>
            <div className="lq-evidence-main">
              <details><summary>{entry.title} · {entry.available ? "可读取" : "引用失效或不可读取"}</summary>
                <p className="lifecycle-prose">{entry.detail}</p></details>
              <span className="lq-evidence-meta"><time dateTime={entry.at}>{formatLocalizedDateTime(entry.at)}</time></span>
            </div>
            <button className="btn ghost small" type="button" onClick={() => setEvidence(entry)}>
              <FileSearch size={13} aria-hidden="true" />查看证据正文与结果</button></li>)}</ul>}
      </section>

      {editing && writable && <AcceptanceForm quality={data} workspaceProjectId={workspaceProjectId}
        onClose={() => setEditing(false)} onChanged={() => { setEditing(false); setRefresh((value) => value + 1); onChanged(); }} />}
      {!editing && <section className="lq-section" aria-label="人工验收操作">
        <header className="lq-section-head"><h4>人工验收</h4>
          <p className="lq-section-note">通过必须绑定可读证据；失败、阻塞、豁免需要说明理由</p></header>
        <div className="lq-section-empty">
          <p>{data.criteria.trim()
            ? (writable ? "核对上方标准与证据后，逐条记录本次结论；登记会追加一条不可覆盖的记录。" : "当前功能只读，不能登记新的验收结论。")
            : "补充验收标准后才能登记人工结论。"}</p>
          {canAccept && <button className="btn primary small" type="button" onClick={() => setEditing(true)}>登记人工验收</button>}
        </div>
      </section>}

      <section className="lq-section" aria-label="人工验收历史">
        <header className="lq-section-head"><h4><HistoryIcon size={15} aria-hidden="true" />人工验收历史</h4>
          <p className="lq-section-note">{data.history.length ? `${data.history.length} 条，按保存顺序保留` : "尚无记录"}</p></header>
        {!data.history.length
          ? <div className="lq-section-empty"><p>还没有人工验收记录。首次登记会记录验收者、代码快照与每条标准的结论。</p></div>
          : <ul className="lq-history">{data.history.map((record) => <li key={record.id}><details>
            <summary><time dateTime={record.at}>{formatLocalizedDateTime(record.at)}</time>
              <StatusBadge tone={record.current ? "info" : "warning"} size="sm">{record.current ? "对应当前读取快照" : "历史快照，当前范围需重新核对"}</StatusBadge></summary>
            <p className="lq-history-meta">验收者：{record.actor} · 代码快照：{record.codeSnapshot ?? "未记录"}</p>
            <button className="btn ghost small" type="button" onClick={() => setEvidence({ kind: "review", id: record.id,
              title: `${data.title} · 人工验收` })}>查看本次人工验收原结果</button>
            <ul className="lq-history-results">{record.results.map((result, index) => <li key={index}>
              <StatusBadge tone={VERDICT_TONE[result.verdict]} size="sm">{VERDICTS[result.verdict]}</StatusBadge>
              <span className="lq-history-criterion">{result.criterion}{result.note ? ` · ${result.note}` : ""}</span>
              {result.evidenceId && <button className="btn ghost small" type="button"
                onClick={() => setEvidence({ kind: result.evidenceKind, id: result.evidenceId, title: result.evidenceTitle })}>
                {result.evidenceTitle ?? data.evidence.find((entry) => entry.id === result.evidenceId && entry.kind === result.evidenceKind)?.title ?? "历史证据引用"}
              </button>}</li>)}</ul>
          </details></li>)}</ul>}
      </section>
    </>}
    {evidence && <LifecycleEvidenceDetail workspaceProjectId={workspaceProjectId} evidence={evidence}
      sourceLabel="功能质量与验收" onClose={() => setEvidence(null)} />}
  </section>;
}

function AcceptanceForm({ quality, workspaceProjectId, onClose, onChanged }: {
  quality: LifecycleQuality; workspaceProjectId: string; onClose: () => void; onChanged: () => void;
}) {
  const [base, setBase] = useState(quality);
  const [results, setResults] = useState(() => criteriaRows(quality.criteria));
  const [snapshot, setSnapshot] = useState(quality.codeSnapshot ?? "");
  const [newCriteria, setNewCriteria] = useState<LifecycleQuality | null>(null);
  const [previous, setPrevious] = useState<DraftResult[]>([]);
  const [inspectedEvidence, setInspectedEvidence] = useState<LifecycleEvidenceRef | null>(null);
  const mutation = useLifecycleMutation();
  // 表单从页首按钮触发，但渲染在证据分组之后：进入登记时把表单带到视口，避免「点了没反应」。
  const formRef = useRef<HTMLElement | null>(null);
  useEffect(() => { try { formRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }); } catch { /* 非浏览器环境忽略 */ } }, []);
  const snapshotChanged = quality.scopeVersion !== base.scopeVersion || quality.criteriaVersion !== base.criteriaVersion || quality.revision !== base.revision;
  const valid = snapshot.trim() && !snapshotChanged && !newCriteria && !base.readOnly && results.length > 0 && results.every((row) => row.verdict
    && (row.verdict === "pass" ? base.evidence.some((entry) => entry.available && entry.kind === row.evidenceKind && entry.id === row.evidenceId)
      : row.note.trim()) && (!row.evidenceId || base.evidence.some((entry) => entry.available && entry.kind === row.evidenceKind && entry.id === row.evidenceId)));
  function update(index: number, patch: Partial<DraftResult>) {
    setResults((rows) => rows.map((row, position) => position === index ? { ...row, ...patch } : row));
  }
  const payload = { expectedRevision: base.revision, criteriaVersion: base.criteriaVersion, scopeVersion: base.scopeVersion,
    codeSnapshot: snapshot.trim(), results: results as LifecycleCriterionResult[] };
  return <section className="lq-form lifecycle-delivery-form" aria-label="人工验收登记" ref={formRef}>
    <header className="lq-section-head"><h4><ListChecks size={15} aria-hidden="true" />登记人工验收</h4>
      <p className="lq-section-note">逐条核对并确认；通过必须绑定可读证据，其他结论需要填写说明</p></header>
    <label className="lq-field lq-field-wide">适用代码或构建快照<input className="input" value={snapshot} disabled={mutation.busy}
      placeholder="明确填写提交号或构建快照" onChange={(event) => setSnapshot(event.target.value)} /></label>
    <ol className="lq-criterion-list">{results.map((row, index) => <li key={`${index}:${row.criterion}`}>
      <fieldset className="lq-criterion" disabled={mutation.busy}>
        <legend>{row.criterion}</legend>
        <span className="lq-criterion-index" aria-hidden="true">{index + 1}</span>
        <div className="lq-criterion-grid">
          <label>人工结论<Select ariaLabel={`第 ${index + 1} 项人工结论`} value={row.verdict} placeholder="明确选择结论"
            onChange={(verdict) => update(index, { verdict })} options={Object.entries(VERDICTS).map(([value, label]) => ({
              value: value as LifecycleCriterionResult["verdict"], label, disabled: value === "pass" && !base.evidence.some((entry) => entry.available),
            }))} /></label>
          <label>关联证据<Select ariaLabel={`第 ${index + 1} 项证据`} value={row.evidenceId ? JSON.stringify([row.evidenceKind, row.evidenceId]) : "none"}
            onChange={(value) => { const pair: string[] = value === "none" ? ["", ""] : JSON.parse(value); update(index, { evidenceKind: pair[0], evidenceId: pair[1] }); }}
            options={[{ value: "none", label: "未选择证据（通过必须选择）" }, ...base.evidence.map((entry) => ({
              value: JSON.stringify([entry.kind, entry.id]), label: entry.title, disabled: !entry.available,
            }))]} /></label>
        </div>
        {row.evidenceId && <button className="btn ghost small" type="button" aria-label={`查看第 ${index + 1} 项所选证据`}
          onClick={() => setInspectedEvidence({ kind: row.evidenceKind, id: row.evidenceId,
            title: base.evidence.find((entry) => entry.kind === row.evidenceKind && entry.id === row.evidenceId)?.title })}>查看所选证据正文</button>}
        <label className="lq-field lq-field-wide">说明或豁免理由<textarea className="input" value={row.note} onChange={(event) => update(index, { note: event.target.value })} /></label>
      </fieldset></li>)}</ol>
    {previous.length > 0 && <details><summary>保留的旧标准草稿</summary><pre className="lifecycle-prose">{previous.map((row) => `${row.criterion}\n${row.note}`).join("\n\n")}</pre></details>}
    {mutation.error && <p className="lq-banner is-error" role="alert"><span>{errorMessage(mutation.error)}，当前输入已保留。</span></p>}
    {snapshotChanged && <p className="lq-banner is-warning" role="status"><span>读取范围已变化。草稿仍保留，请读取最新范围后再次核对。</span></p>}
    {(mutation.error || snapshotChanged) && <button className="btn" type="button" disabled={mutation.busy} onClick={() => void mutation.run("refresh-quality",
      () => queryLifecycleQuality(workspaceProjectId, base.featureId), (latest) => {
        if (latest.criteriaVersion !== base.criteriaVersion) setNewCriteria(latest);
        else setBase(latest);
      })}>读取最新范围后重新核对</button>}
    {newCriteria && <div><p>验收标准已变化。原草稿仍保留，请按最新标准重新核对。</p><button className="btn" type="button"
      onClick={() => { setPrevious(results); setResults(alignCriteria(newCriteria.criteria, results));
        setBase(newCriteria); setNewCriteria(null); }}>采用最新标准并保留同名项输入</button></div>}
    <div className="lq-form-actions"><button className="btn primary" type="button" disabled={!valid || mutation.busy}
      onClick={() => void mutation.run(payload, (operationId) => acceptLifecycleFeature(workspaceProjectId, base.featureId,
        { ...payload, operationId }), onChanged)}>{mutation.busy ? "正在登记…" : "确认登记人工验收"}</button>
      <button className="btn" type="button" disabled={mutation.busy} onClick={onClose}>取消登记</button></div>
    {inspectedEvidence && <LifecycleEvidenceDetail workspaceProjectId={workspaceProjectId} evidence={inspectedEvidence}
      sourceLabel="人工验收登记" onClose={() => setInspectedEvidence(null)} />}
  </section>;
}
