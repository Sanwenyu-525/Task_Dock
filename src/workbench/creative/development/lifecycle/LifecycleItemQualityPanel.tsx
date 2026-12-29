import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, History as HistoryIcon, ListChecks, Plus, RefreshCw, Trash2 } from "lucide-react";
import { InlineDisclosure, Select, StatusBadge, WorkspaceState } from "../../../../components/ui";
import { acceptLifecycleItem, queryLifecycleItemQuality, type LifecycleItemCriterionResult, type LifecycleItemQuality } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import { VERDICTS } from "./ReviewAcceptanceForm";
import "./lifecycleQualityRelease.css";

const VERDICT_TONE = { pass: "success", fail: "danger", blocked: "warning", waived: "neutral" } as const;
const QUALITY_STATES = {
  unrecorded: { label: "未登记人工验收", tone: "neutral", lead: "还没有人工验收记录。登记时列出验收条目并逐条给出结论。" },
  current: { label: "对应当前事项快照", tone: "info", lead: "当前事项修订已有验收记录，记录覆盖不等于通过。" },
  stale: { label: "事项有变化，待复验", tone: "warning", lead: "事项内容或修订已经变化：已有记录对应旧快照，需要重新核对后再登记。" },
} as const;
type ReviewState = keyof typeof QUALITY_STATES;

type DraftRow = { criterion: string; verdict: "" | LifecycleItemCriterionResult["verdict"]; note: string };
const draftRows = (previous?: LifecycleItemCriterionResult[]): DraftRow[] =>
  previous?.length
    ? previous.map((row) => ({ criterion: row.criterion, verdict: "", note: "" }))
    : [{ criterion: "", verdict: "", note: "" }];
const clearDecisions = (rows: DraftRow[]): DraftRow[] => rows.map((row) => ({ ...row, verdict: "" }));

function ItemAcceptanceForm({ quality, base, readOnly, onAdoptLatest, workspaceProjectId, onClose, onChanged }: {
  quality: LifecycleItemQuality; base: LifecycleItemQuality; readOnly: boolean;
  onAdoptLatest: (latest: LifecycleItemQuality) => void;
  workspaceProjectId: string; onClose: () => void; onChanged: () => void;
}) {
  const form = useRef<HTMLElement>(null);
  const [rows, setRows] = useState<DraftRow[]>(() => draftRows(base.history[0]?.results));
  const [snapshot, setSnapshot] = useState(base.codeSnapshot ?? "");
  const [notice, setNotice] = useState("");
  const mutation = useLifecycleMutation();
  // 显式读取不是一次写操作。同范围超时重试必须保留原写入幂等键。
  const recheck = useLifecycleMutation();
  const [checkedError, setCheckedError] = useState<typeof mutation.error>(null);
  const writeError = mutation.error === checkedError ? null : mutation.error;
  const busy = mutation.busy || recheck.busy;
  const readError = recheck.error;
  const needsRecheck = writeError?.code === "CONFLICT" || writeError?.code === "PERMISSION_DENIED" || Boolean(readError);
  const stale = quality.revision !== base.revision || quality.scopeVersion !== base.scopeVersion;
  const locked = readOnly || base.readOnly || quality.readOnly;
  const trimmed = rows.map((row) => ({ ...row, criterion: row.criterion.trim(), note: row.note.trim() }));
  const uniqueCriteria = new Set(trimmed.map((row) => row.criterion).filter(Boolean)).size === trimmed.filter((row) => row.criterion).length;
  const valid = Boolean(snapshot.trim()) && !locked && !stale && !needsRecheck && trimmed.length > 0 && trimmed.length <= 100
    && trimmed.every((row) => row.criterion && row.criterion.length <= 500 && row.verdict
      && (row.verdict === "pass" || row.note.length > 0)) && uniqueCriteria;
  useLayoutEffect(() => { form.current?.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus({ preventScroll: true }); }, []);
  function update(index: number, patch: Partial<DraftRow>) {
    setRows((current) => current.map((row, position) => position === index ? { ...row, ...patch } : row));
  }
  function readLatest() {
    if (busy) return;
    setNotice("");
    void recheck.run("refresh-item-quality", () => queryLifecycleItemQuality(workspaceProjectId, base.itemId), (latest) => {
      if (latest.itemId !== base.itemId) throw new Error("质量记录与当前事项不一致");
      if (latest.revision !== base.revision || latest.scopeVersion !== base.scopeVersion) {
        setRows((current) => clearDecisions(current));
        setNotice("事项范围已变化。已保留验收条目与说明，请重新核对结论。");
      } else if (!readOnly && !latest.readOnly) {
        setNotice("事项范围没有变化，可以继续登记。");
      }
      setCheckedError(mutation.error);
      onAdoptLatest(latest);
    });
  }
  const payload = { expectedRevision: base.revision, expectedScopeVersion: base.scopeVersion, codeSnapshot: snapshot.trim(),
    results: trimmed.map((row) => ({ criterion: row.criterion, verdict: row.verdict as LifecycleItemCriterionResult["verdict"], note: row.note })) };
  return <section ref={form} className="lq-form lifecycle-delivery-form" aria-label="事项人工验收登记">
    <header className="lq-section-head"><h4><ListChecks size={15} aria-hidden="true" />登记人工验收</h4>
      <p className="lq-section-note">事项修订 {formatLocalizedDateTime(base.revision)} · 验收条目由本次登记人列出并逐条给出结论；通过可不填说明，其他结论必须填写理由。</p></header>
    <label className="lq-field lq-field-wide">适用代码或构建快照<input className="input" value={snapshot} disabled={busy}
      placeholder="明确填写提交号或构建快照" onChange={(event) => setSnapshot(event.target.value)} /></label>
    {notice && <p className="lq-banner" role="status">{notice}</p>}
    <ol className="lq-criterion-list">{rows.map((row, index) => <li key={index}>
      <fieldset className="lq-criterion" disabled={busy}>
        <legend><span aria-hidden="true">{index + 1}. </span>验收条目</legend>
        <label className="lq-field lq-field-wide">验收条目<input className="input" aria-label={`第 ${index + 1} 项验收条目`} value={row.criterion}
          placeholder="写明可核对的验收要求" onChange={(event) => update(index, { criterion: event.target.value })} /></label>
        <div className="lq-criterion-grid">
          <label>人工结论<Select block ariaLabel={`第 ${index + 1} 项人工结论`} value={row.verdict} placeholder="明确选择结论"
            onChange={(verdict) => update(index, { verdict: verdict as DraftRow["verdict"] })}
            options={Object.entries(VERDICTS).map(([value, label]) => ({ value, label }))} /></label>
        </div>
        <label className="lq-field lq-field-wide">说明或豁免理由<textarea className="input" rows={1} value={row.note}
          onChange={(event) => update(index, { note: event.target.value })} /></label>
        {rows.length > 1 && <button className="btn ghost small" type="button" aria-label={`移除第 ${index + 1} 项验收条目`}
          onClick={() => setRows((current) => current.filter((_, position) => position !== index))}><Trash2 size={13} aria-hidden="true" />移除条目</button>}
      </fieldset></li>)}</ol>
    <button className="btn small" type="button" disabled={busy || rows.length >= 100}
      onClick={() => setRows((current) => [...current, { criterion: "", verdict: "", note: "" }])}><Plus size={13} aria-hidden="true" />添加验收条目</button>
    {(readError || writeError) && <p className="lq-banner is-error" role="alert"><span>{errorMessage(readError || writeError)}，当前输入已保留。</span></p>}
    {stale && <p className="lq-banner is-warning" role="status"><span>事项内容或修订已变化。草稿仍保留，请读取最新范围后再次核对。</span></p>}
    {(writeError || readError || stale || recheck.busy) && <button className="btn" type="button" disabled={busy} onClick={readLatest}>
      {recheck.busy ? "正在读取最新范围…" : "读取最新范围后重新核对"}</button>}
    {locked && <p className="lq-banner is-warning" role="status"><span>当前事项只读，不能登记人工验收。</span></p>}
    <div className="lq-form-actions"><button className="btn primary" type="button" disabled={!valid || busy}
      onClick={() => { if (!valid || busy) return;
        void mutation.run(payload, (operationId) => acceptLifecycleItem(workspaceProjectId, base.itemId, { ...payload, operationId }), onChanged); }}>
      {mutation.busy ? "正在登记…" : "确认登记人工验收"}</button>
      <button className="btn" type="button" disabled={busy} onClick={onClose}>取消登记</button></div>
  </section>;
}

export default function LifecycleItemQualityPanel({ workspaceProjectId, itemId, readOnly, onClose, onChanged, onNavigationLockChange }: {
  workspaceProjectId: string; itemId: string; readOnly: boolean; onClose: () => void; onChanged: () => void;
  onNavigationLockChange?: (locked: boolean) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(false);
  useLayoutEffect(() => {
    onNavigationLockChange?.(editing);
  }, [editing, onNavigationLockChange]);
  const [base, setBase] = useState<LifecycleItemQuality | null>(null);
  const scope = JSON.stringify([workspaceProjectId, itemId]);
  const [adopted, setAdopted] = useState<{ scope: string; previous: LifecycleItemQuality | null; latest: LifecycleItemQuality } | null>(null);
  const resource = useLifecycleResource(scope, async () => {
    const result = await queryLifecycleItemQuality(workspaceProjectId, itemId);
    if (result.itemId !== itemId) throw new Error("质量记录与当前事项不一致");
    return result;
  }, true, refresh);
  // 一次显式重核同时更新详情与表单基线。后续实际资源读取若有更新则优先使用它，
  // 不能用显式重核结果覆盖后来确认的不同快照。
  const data = adopted?.scope === scope && adopted.previous === resource.data ? adopted.latest : resource.data;
  const lastReview = data?.history[0];
  const reviewState: ReviewState = lastReview?.current ? "current" : lastReview ? "stale" : "unrecorded";
  const state = QUALITY_STATES[reviewState];
  const writable = !readOnly && Boolean(data) && !data?.readOnly;
  const lastReviewAt = data?.history.reduce<string | null>((latest, record) => (!latest || record.at > latest ? record.at : latest), null) ?? null;
  return <section className="lifecycle-detail-body lifecycle-delivery-view lq-detail" aria-label="事项质量与验收">
    <div className="lq-detail-nav">
      <button className="btn ghost small" type="button" onClick={onClose}><ArrowLeft size={14} aria-hidden="true" />返回验收待办</button>
      <span className="lq-detail-scope">研发管理 · 质量与验收 · 开发事项</span>
    </div>
    <header className="lq-detail-head">
      <div className="lq-detail-title">
        <h3>{data?.title ?? "事项质量与验收"}</h3>
        <div className="lq-detail-badges">
          {data && <StatusBadge tone="neutral" size="sm">{data.statusLabel}</StatusBadge>}
          {data && <strong title={data.revision}>事项修订 {formatLocalizedDateTime(data.revision)}</strong>}
          {data ? <StatusBadge tone={state.tone} size="sm">{state.label}</StatusBadge> : null}
          {readOnly || data?.readOnly ? <StatusBadge tone="neutral" size="sm">只读</StatusBadge> : null}
        </div>
        {data && <p className="lq-lead">{state.lead}</p>}
        {lastReview && !lastReview.current && <p className="lq-banner is-warning">更新 {formatLocalizedDateTime(lastReview.itemRevision)} 待复验 · {lastReview.staleReason || "事项内容或修订已变化"}</p>}
      </div>
      <div className="lq-detail-actions">
        <button className="btn small" type="button" disabled={resource.busy || editing} onClick={() => setRefresh((value) => value + 1)}>
          <RefreshCw size={14} aria-hidden="true" />刷新</button>
      </div>
    </header>
    {resource.busy && !data && <WorkspaceState kind="loading" title="正在读取事项与人工验收记录" />}
    {resource.busy && data && <WorkspaceState kind="refreshing" density="inline" title="正在刷新事项验收范围" hint="数值仍是上次读取结果，草稿不受影响。" />}
    {resource.error && <WorkspaceState kind={data ? "stale-error" : "error"} density={data ? "inline" : "block"} action={<button className="btn small" type="button" onClick={() => setRefresh((value) => value + 1)}>重试</button>}
      title={data ? "刷新失败，正在显示上次读取结果" : "事项质量与验收读取失败"}
      hint={errorMessage(resource.error)} />}
    {data && <>
      <dl className="lq-facts" aria-label="当前验收状态">
        <div><dt>验收条目</dt><dd className="lq-fact-value">{lastReview ? `${lastReview.results.length} 条${data.truncated ? "（历史仅读取最近 100 条）" : ""}` : "尚未登记"}</dd></div>
        <div><dt>最近人工验收</dt><dd className="lq-fact-value">{lastReviewAt ? formatLocalizedDateTime(lastReviewAt) : "尚未登记"}</dd></div>
        <div className="lq-fact-snapshot"><dt>代码或构建快照</dt><dd>{data.codeSnapshot || "未记录"}</dd></div>
      </dl>
      {readOnly || data.readOnly ? <WorkspaceState kind="archived" density="inline" title="当前事项只读"
        hint="可查看验收条目与历史；登记人工验收已停用。" /> : null}
      <section className="lq-section" aria-label="上次验收条目">
        <header className="lq-section-head"><h4>验收条目</h4>
          <p className="lq-section-note">{lastReview ? `最近一次登记 ${lastReview.results.length} 条；新登记可复用条目并重新给出结论` : "首次登记时列出验收条目，每条给出结论"}</p></header>
        {lastReview ? <ol className="lq-criteria">{lastReview.results.map((row, index) => <li key={index}>{row.criterion}</li>)}</ol>
          : <div className="lq-section-empty"><p>还没有验收条目。点击「登记人工验收」列出条目并逐条给出结论。</p></div>}
      </section>
      <section className="lq-section" aria-label="事项人工验收操作">
        <header className="lq-section-head"><h4>人工验收</h4>
          <p className="lq-section-note">通过可不填说明，失败、阻塞、豁免必须填写理由；登记会追加一条不可覆盖的记录</p></header>
        <div className="lq-section-empty"><p>{writable
          ? "核对事项内容与关联需求/Bug 后，逐条记录本次结论。事项验收不替代功能或制品的逐条验收。"
          : "当前事项只读，不能登记新的验收结论。"}</p>
          {writable && !editing && <button className="btn primary small" type="button" onClick={() => { setBase(data); setEditing(true); }}>登记人工验收</button>}</div>
      </section>
      {editing && base && <ItemAcceptanceForm quality={data} base={base} readOnly={readOnly} workspaceProjectId={workspaceProjectId}
        onAdoptLatest={(latest) => { setAdopted({ scope, previous: resource.data, latest }); setBase(latest); onChanged(); }}
        onClose={() => setEditing(false)} onChanged={() => { setEditing(false); setRefresh((value) => value + 1); onChanged(); }} />}
      <section className="lq-section" aria-label="事项人工验收历史">
        <header className="lq-section-head"><h4><HistoryIcon size={15} aria-hidden="true" />人工验收历史</h4>
          <p className="lq-section-note">{data.history.length ? `${data.history.length} 条，按保存顺序保留` : "尚无记录"}</p></header>
        {!data.history.length ? <div className="lq-section-empty"><p>还没有人工验收记录。首次登记会记录验收者、代码或构建快照与每条验收条目的结论。</p></div>
          : <ul className="lq-history">{data.history.map((record) => <li key={record.id}><InlineDisclosure title={<span className="lq-history-title">
              <time dateTime={record.at}>{formatLocalizedDateTime(record.at)}</time>
              <strong title={record.itemRevision}>更新 {formatLocalizedDateTime(record.itemRevision)}</strong>
              <span>代码或构建快照 · {record.codeSnapshot}</span>
              <StatusBadge tone={record.current ? "info" : "warning"} size="sm">{record.current ? "对应当前事项快照" : "历史快照，当前范围需重新核对"}</StatusBadge>
              {record.staleReason && <strong className="lq-stale">待复验 · {record.staleReason}</strong>}</span>}>
            <p className="lq-history-meta">验收者：{record.actor} · 标准版本：{record.criteriaVersion.slice(0, 12)}</p>
            <ul className="lq-history-results">{record.results.map((result, index) => <li key={index}>
              <StatusBadge tone={VERDICT_TONE[result.verdict]} size="sm">{VERDICTS[result.verdict]}</StatusBadge>
              <span className="lq-history-criterion">{result.criterion}{result.note ? ` · ${result.note}` : ""}</span></li>)}</ul>
          </InlineDisclosure></li>)}</ul>}
      </section>
    </>}
  </section>;
}
