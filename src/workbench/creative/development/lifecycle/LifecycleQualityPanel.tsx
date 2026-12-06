import { useState } from "react";
import { Select } from "../../../../components/ui";
import { acceptLifecycleFeature, queryLifecycleQuality, type LifecycleCriterionResult, type LifecycleQuality } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";
import { dwsGitRiskProbe } from "../ipc";
import LifecycleEvidenceDetail, { type LifecycleEvidenceRef } from "./LifecycleEvidenceDetail";
import "./lifecycleQualityRelease.css";

const VERDICTS = { pass: "通过", fail: "失败", blocked: "阻塞", waived: "豁免" };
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
  const reviewState = data?.history.some((record) => record.current) ? "current" : data?.history.length ? "stale" : "unrecorded";
  return <section className="lifecycle-detail-body lifecycle-delivery-view" aria-label="功能质量与验收">
    <header className="lifecycle-delivery-heading"><h3>{data?.title ?? "功能质量与验收"}</h3>
      <button className="btn ghost small" type="button" onClick={onClose}>返回验收待办</button></header>
    {data && <dl className="lifecycle-delivery-facts" aria-label="当前验收状态">
      <div><dt>人工验收</dt><dd><span className="lifecycle-delivery-status" data-state={reviewState}>
        {reviewState === "current" ? "对应当前读取快照已有记录" : reviewState === "stale" ? "范围有变化，待复验" : "未登记人工验收"}</span></dd></div>
      <div><dt>可读证据</dt><dd>{data.evidence.filter((entry) => entry.available).length} / {data.evidence.length} 项</dd></div>
      <div className="lifecycle-delivery-snapshot"><dt>代码快照</dt><dd>{data.codeSnapshot || "未记录"}</dd></div>
    </dl>}
    <div className="lifecycle-actions">
      {!readOnly && data && !data.readOnly && data.criteria.trim() && !editing && <button className="btn primary" type="button"
        onClick={() => setEditing(true)}>登记人工验收</button>}
      <button className="btn small" type="button" onClick={onFeature}>打开功能与标准</button>
      <button className="btn small" type="button" disabled={quality.busy || editing} onClick={() => setRefresh((value) => value + 1)}>刷新证据</button>
      {!readOnly && data && !data.readOnly && <button className="btn small" type="button" disabled={probe.busy || quality.busy}
        onClick={() => void probe.run(workspaceProjectId, () => dwsGitRiskProbe(workspaceProjectId), ({ risk }) => {
          const latest = risk.history[0];
          setProbeNotice(risk.persisted ? `代码快照已更新${latest?.dirtyCount !== null && latest?.dirtyCount !== undefined ? `，工作树变更 ${latest.dirtyCount} 项` : ""}。请按新的读取范围核对；当前表单草稿保留。`
            : "探测完成，但探测记录未写入；当前验收范围未自动更新。");
          setRefresh((value) => value + 1); onChanged();
        })}>{probe.busy ? "正在探测代码…" : "更新代码快照"}</button>}
      <button className="btn ghost small" type="button" onClick={onEvidence}>查看项目全部交接</button></div>
    {quality.busy && <p role="status">正在读取功能、任务和证据的实际覆盖范围…</p>}
    {quality.error && <p role="alert">{errorMessage(quality.error)}</p>}
    {probe.error && <p role="alert">代码探测失败：{errorMessage(probe.error)}</p>}
    {probeNotice && <p role="status">{probeNotice}</p>}
    {data && <>
      <p className="lifecycle-delivery-hint">人工验收独立留痕，不会自动完成任务、需求或功能。已有记录仅对应保存时的快照。</p>
      <section className="lifecycle-delivery-section"><h4>验收标准</h4><p className="lifecycle-prose">{data.criteria || "尚未填写验收标准，请在功能编辑器中补充。"}</p></section>
      <section className="lifecycle-delivery-section" aria-label="可追溯证据"><h4>证据与覆盖范围</h4>
        {!data.evidence.length && <p>尚无可读取证据。可从关联任务、功能交接与人工验收入口补充，也可如实登记失败或阻塞。</p>}
        {data.truncated && <p role="status">证据已截断，仅展示当前读取范围，不能据此认定全功能已通过。</p>}
        {data.unavailableSources.length > 0 && <p role="status">部分来源读取失败：{data.unavailableSources.join("、")}。其余记录仍可查看。</p>}
        <ul className="lifecycle-records lifecycle-delivery-list">{data.evidence.map((entry) => <li key={`${entry.kind}:${entry.id}`}>
          <details><summary>{entry.title} · {entry.available ? "可读取" : "引用失效或不可读取"}</summary>
            <p className="lifecycle-prose">{entry.detail}</p><time dateTime={entry.at}>{formatLocalizedDateTime(entry.at)}</time>
          </details><button className="btn ghost small" type="button" onClick={() => setEvidence(entry)}>查看证据正文与结果</button></li>)}</ul>
      </section>
      {editing && !readOnly && !data.readOnly && <AcceptanceForm quality={data} workspaceProjectId={workspaceProjectId}
        onClose={() => setEditing(false)} onChanged={() => { setEditing(false); setRefresh((value) => value + 1); onChanged(); }} />}
      <section className="lifecycle-delivery-section" aria-label="人工验收历史"><h4>人工验收历史</h4>
        {!data.history.length && <p>还没有人工验收记录。</p>}
        <ul className="lifecycle-records lifecycle-delivery-list">{data.history.map((record) => <li key={record.id}><details>
          <summary>{formatLocalizedDateTime(record.at)} · {record.current ? "对应当前读取快照" : "历史快照，当前范围需重新核对"}</summary>
          <p>验收者：{record.actor} · 代码快照：{record.codeSnapshot ?? "未记录"}</p>
          <button className="btn ghost small" type="button" onClick={() => setEvidence({ kind: "review", id: record.id,
            title: `${data.title} · 人工验收` })}>查看本次人工验收原结果</button>
          <ul>{record.results.map((result, index) => <li key={index}>{result.criterion}：{VERDICTS[result.verdict]}
            {result.note ? ` · ${result.note}` : ""}{result.evidenceId && <> · <button className="btn ghost small" type="button"
              onClick={() => setEvidence({ kind: result.evidenceKind, id: result.evidenceId, title: result.evidenceTitle })}>
              {result.evidenceTitle ?? data.evidence.find((entry) => entry.id === result.evidenceId && entry.kind === result.evidenceKind)?.title ?? "历史证据引用"}
            </button></>}</li>)}</ul>
        </details></li>)}</ul>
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
  const snapshotChanged = quality.scopeVersion !== base.scopeVersion || quality.criteriaVersion !== base.criteriaVersion || quality.revision !== base.revision;
  const valid = snapshot.trim() && !snapshotChanged && !newCriteria && !base.readOnly && results.length > 0 && results.every((row) => row.verdict
    && (row.verdict === "pass" ? base.evidence.some((entry) => entry.available && entry.kind === row.evidenceKind && entry.id === row.evidenceId)
      : row.note.trim()) && (!row.evidenceId || base.evidence.some((entry) => entry.available && entry.kind === row.evidenceKind && entry.id === row.evidenceId)));
  function update(index: number, patch: Partial<DraftResult>) {
    setResults((rows) => rows.map((row, position) => position === index ? { ...row, ...patch } : row));
  }
  const payload = { expectedRevision: base.revision, criteriaVersion: base.criteriaVersion, scopeVersion: base.scopeVersion,
    codeSnapshot: snapshot.trim(), results: results as LifecycleCriterionResult[] };
  return <section className="lifecycle-form lifecycle-delivery-form" aria-label="人工验收登记">
    <h4>逐条核对并确认</h4>
    <label>适用代码或构建快照<input className="input" value={snapshot} disabled={mutation.busy}
      placeholder="明确填写提交号或构建快照" onChange={(event) => setSnapshot(event.target.value)} /></label>
    {results.map((row, index) => <fieldset className="lifecycle-criterion" key={`${index}:${row.criterion}`} disabled={mutation.busy}>
      <legend>{row.criterion}</legend>
      <label>人工结论<Select ariaLabel={`第 ${index + 1} 项人工结论`} value={row.verdict} placeholder="明确选择结论"
        onChange={(verdict) => update(index, { verdict })} options={Object.entries(VERDICTS).map(([value, label]) => ({
          value: value as LifecycleCriterionResult["verdict"], label, disabled: value === "pass" && !base.evidence.some((entry) => entry.available),
        }))} /></label>
      <label>关联证据<Select ariaLabel={`第 ${index + 1} 项证据`} value={row.evidenceId ? JSON.stringify([row.evidenceKind, row.evidenceId]) : "none"}
        onChange={(value) => { const pair: string[] = value === "none" ? ["", ""] : JSON.parse(value); update(index, { evidenceKind: pair[0], evidenceId: pair[1] }); }}
        options={[{ value: "none", label: "未选择证据（通过必须选择）" }, ...base.evidence.map((entry) => ({
          value: JSON.stringify([entry.kind, entry.id]), label: entry.title, disabled: !entry.available,
        }))]} /></label>
      {row.evidenceId && <button className="btn ghost small" type="button" aria-label={`查看第 ${index + 1} 项所选证据`}
        onClick={() => setInspectedEvidence({ kind: row.evidenceKind, id: row.evidenceId,
          title: base.evidence.find((entry) => entry.kind === row.evidenceKind && entry.id === row.evidenceId)?.title })}>查看所选证据正文</button>}
      <label>说明或豁免理由<textarea className="input" value={row.note} onChange={(event) => update(index, { note: event.target.value })} /></label>
    </fieldset>)}
    {previous.length > 0 && <details><summary>保留的旧标准草稿</summary><pre className="lifecycle-prose">{previous.map((row) => `${row.criterion}\n${row.note}`).join("\n\n")}</pre></details>}
    {mutation.error && <p role="alert">{errorMessage(mutation.error)}，当前输入已保留。</p>}
    {snapshotChanged && <p role="status">读取范围已变化。草稿仍保留，请读取最新范围后再次核对。</p>}
    {(mutation.error || snapshotChanged) && <button className="btn" type="button" disabled={mutation.busy} onClick={() => void mutation.run("refresh-quality",
      () => queryLifecycleQuality(workspaceProjectId, base.featureId), (latest) => {
        if (latest.criteriaVersion !== base.criteriaVersion) setNewCriteria(latest);
        else setBase(latest);
      })}>读取最新范围后重新核对</button>}
    {newCriteria && <div><p>验收标准已变化。原草稿仍保留，请按最新标准重新核对。</p><button className="btn" type="button"
      onClick={() => { setPrevious(results); setResults(alignCriteria(newCriteria.criteria, results));
        setBase(newCriteria); setNewCriteria(null); }}>采用最新标准并保留同名项输入</button></div>}
    <div className="lifecycle-actions"><button className="btn primary" type="button" disabled={!valid || mutation.busy}
      onClick={() => void mutation.run(payload, (operationId) => acceptLifecycleFeature(workspaceProjectId, base.featureId,
        { ...payload, operationId }), onChanged)}>{mutation.busy ? "正在登记…" : "确认登记人工验收"}</button>
      <button className="btn" type="button" disabled={mutation.busy} onClick={onClose}>取消登记</button></div>
    {inspectedEvidence && <LifecycleEvidenceDetail workspaceProjectId={workspaceProjectId} evidence={inspectedEvidence}
      sourceLabel="人工验收登记" onClose={() => setInspectedEvidence(null)} />}
  </section>;
}
