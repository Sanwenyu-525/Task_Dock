import { useLayoutEffect, useRef, useState } from "react";
import { ListChecks } from "lucide-react";
import { InlineDisclosure, Select } from "../../../../components/ui";
import { acceptLifecycleFeature, queryLifecycleQuality, type LifecycleCriterionResult, type LifecycleQuality } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation } from "./useLifecycleResource";
import LifecycleEvidenceDetail, { type LifecycleEvidenceRef } from "./LifecycleEvidenceDetail";
import { ReviewAssertion, ReviewRunField, runKey } from "./ReviewArtifact";

export const VERDICTS = { pass: "通过", fail: "失败", blocked: "阻塞", waived: "豁免" };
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

function clearDecision({ criterion, note }: DraftResult): DraftResult {
  return { criterion, note, verdict: "", evidenceKind: "", evidenceId: "" };
}

const acceptanceVersion = (quality: LifecycleQuality) => JSON.stringify([quality.scopeVersion, quality.criteriaVersion, quality.revision,
  Boolean(quality.requiresArtifact), quality.artifactRuns?.map((entry) => [runKey(entry), entry.unavailableReason])]);

export default function AcceptanceForm({ quality, workspaceProjectId, readOnly, registrationPending, onClose, onChanged }: {
  quality: LifecycleQuality; workspaceProjectId: string; readOnly: boolean; registrationPending: boolean; onClose: () => void; onChanged: () => void;
}) {
  const snapshotField = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const target = form.current?.querySelector<HTMLButtonElement>('.lq-run-field [role="combobox"]:not(:disabled)') ?? snapshotField.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "center" });
  }, []);
  const [base, setBase] = useState(quality);
  const [checkedOuterVersion, setCheckedOuterVersion] = useState(() => acceptanceVersion(quality));
  const [results, setResults] = useState(() => criteriaRows(quality.criteria));
  const [snapshot, setSnapshot] = useState(quality.requiresArtifact ? "" : quality.codeSnapshot ?? "");
  const [execution, setExecution] = useState("");
  const [notice, setNotice] = useState("");
  const run = base.artifactRuns?.find((entry) => !entry.unavailableReason && runKey(entry) === execution);
  const [newCriteria, setNewCriteria] = useState<LifecycleQuality | null>(null);
  const [previous, setPrevious] = useState<DraftResult[]>([]);
  const [inspectedEvidence, setInspectedEvidence] = useState<LifecycleEvidenceRef | null>(null);
  const mutation = useLifecycleMutation();
  // 读最新范围不是写操作。同一次提交的精确重试必须保留原 operationId。
  const recheck = useLifecycleMutation();
  const [checkedError, setCheckedError] = useState<typeof mutation.error>(null);
  const writeError = mutation.error === checkedError ? null : mutation.error;
  const readError = recheck.error;
  const busy = mutation.busy || recheck.busy;
  const operationInFlight = useRef(false);
  const needsRecheck = writeError?.code === "CONFLICT" || writeError?.code === "PERMISSION_DENIED" || Boolean(readError);
  async function withOperation(action: () => Promise<void>) {
    if (operationInFlight.current) return;
    operationInFlight.current = true;
    try { await action(); }
    finally { operationInFlight.current = false; }
  }
  const outerVersion = acceptanceVersion(quality);
  // The explicit reread may be newer than the parent snapshot. Only a later outer change invalidates that reread.
  const snapshotChanged = outerVersion !== checkedOuterVersion && outerVersion !== acceptanceVersion(base);
  const codeSnapshot = run ? run.commit : snapshot.trim();
  const manual = !base.requiresArtifact || execution === "none" || !base.artifactRuns?.some(entry => !entry.unavailableReason);
  const canPass = (row: DraftResult) => base.requiresArtifact
    ? run?.verdict === "pass" && run.assertions.some((entry) => entry.name === row.assertionName && entry.status === "passed")
    : base.evidence.some((entry) => entry.available && entry.kind === row.evidenceKind && entry.id === row.evidenceId);
  const valid = codeSnapshot && !snapshotChanged && !newCriteria && !readOnly && !base.readOnly && !needsRecheck && results.length > 0
    && results.every((row) => row.verdict && (row.verdict === "pass" ? canPass(row) : row.note.trim())
      && (!row.evidenceId || (base.requiresArtifact
        ? run?.assertions.some((entry) => entry.name === row.assertionName)
        : canPass(row))));
  function selectExecution(key: string) {
    if (busy || operationInFlight.current || key === execution) return;
    if (results.some((row) => row.verdict || row.evidenceId) || snapshot) {
      setNotice("测试执行已变更。已保留说明，请重新选择证据和人工结论。");
    }
    setExecution(key);
    setSnapshot("");
    setResults((rows) => rows.map(clearDecision));
  }
  function invalidateDecisions(latest: LifecycleQuality) {
    // 同一范围保留已核对结论；真正的 scope/修订/标准/制品变化不沿用旧结论或证据。
    if (acceptanceVersion(latest) !== acceptanceVersion(base)) {
      setResults((rows) => rows.map(clearDecision));
      setExecution("");
      if (latest.requiresArtifact || base.requiresArtifact) setSnapshot("");
      setNotice("验收范围已变化。已保留说明，请重新选择证据和人工结论。");
    }
  }
  useLayoutEffect(() => {
    if (snapshotChanged) invalidateDecisions(quality);
  }, [snapshotChanged, outerVersion]);
  function reread(latest: LifecycleQuality) {
    invalidateDecisions(latest);
    if (latest.criteriaVersion !== base.criteriaVersion) setNewCriteria(latest);
    else { setBase(latest); setNewCriteria(null); }
  }
  function update(index: number, patch: Partial<DraftResult>) {
    if (busy || operationInFlight.current) return;
    setResults((rows) => rows.map((row, position) => position === index ? { ...row, ...patch } : row));
  }
  function readLatest() {
    if (busy || operationInFlight.current) return;
    void withOperation(() => recheck.run("refresh-quality", async () => {
      const latest = await queryLifecycleQuality(workspaceProjectId, base.featureId);
      if (latest.featureId !== base.featureId) throw new Error("质量记录与当前功能不一致");
      return latest;
    }, latest => {
      setCheckedError(mutation.error);
      setCheckedOuterVersion(outerVersion);
      reread(latest);
    }));
  }
  const payload = { expectedRevision: base.revision, criteriaVersion: base.criteriaVersion, scopeVersion: base.scopeVersion,
    codeSnapshot, ...(run && { artifact: { buildLinkId: run.buildLinkId, runId: run.runId, digest: run.digest } }),
    results: results as LifecycleCriterionResult[] };
  return <section ref={form} className="lq-form lifecycle-delivery-form" aria-label="人工验收登记">
    <header className="lq-section-head"><h4><ListChecks size={15} aria-hidden="true" />登记人工验收</h4>
      <p className="lq-section-note">功能修订 {base.revision} · {base.requiresArtifact
        ? "报告与所选断言均通过时，可人工确认通过。其他结论需说明理由。"
        : "逐条核对并确认；通过必须绑定可读证据，其他结论需要填写说明"}</p></header>
    {base.requiresArtifact && <ReviewRunField quality={base} run={run} manual={manual} disabled={busy || Boolean(newCriteria)} onChange={selectExecution} />}
    {notice && !valid && <p className="lq-banner" role="status">{notice}</p>}
    {manual && <label className="lq-field lq-field-wide">适用代码或构建快照<input ref={snapshotField} className="input" value={snapshot} disabled={busy}
      placeholder="明确填写提交号或构建快照" onChange={(event) => { if (!operationInFlight.current && !busy) setSnapshot(event.target.value); }} /></label>}
    <ol className="lq-criterion-list">{results.map((row, index) => <li key={`${index}:${row.criterion}`}>
      <fieldset className="lq-criterion" disabled={busy}>
        <legend><span aria-hidden="true">{index + 1}. </span>{row.criterion}</legend>
        <div className="lq-criterion-grid">
          {run && <ReviewAssertion run={run} index={index} name={row.assertionName} disabled={busy}
            onChange={(name) => {
              if (operationInFlight.current || busy || name === row.assertionName) return;
              setResults((rows) => rows.map((item, position) => position !== index ? item : {
                ...clearDecision(item), ...(name && { assertionName: name, evidenceKind: "artifact_test", evidenceId: run.runId }),
              }));
            }} />}
          <label>人工结论<Select block ariaLabel={`第 ${index + 1} 项人工结论`} value={row.verdict} disabled={busy} placeholder="明确选择结论"
            onChange={(verdict) => update(index, { verdict })} options={Object.entries(VERDICTS).map(([value, label]) => ({
              value: value as LifecycleCriterionResult["verdict"], label, disabled: value === "pass" && (base.requiresArtifact ? !canPass(row) : !base.evidence.some((entry) => entry.available)),
            }))} /></label>
          {!base.requiresArtifact && <label>关联证据<Select block ariaLabel={`第 ${index + 1} 项证据`} disabled={busy} value={row.evidenceId ? JSON.stringify([row.evidenceKind, row.evidenceId]) : "none"}
            onChange={(value) => { const pair: string[] = value === "none" ? ["", ""] : JSON.parse(value); update(index, { evidenceKind: pair[0], evidenceId: pair[1] }); }}
            options={[{ value: "none", label: "未选择证据（通过必须选择）" }, ...base.evidence.map((entry) => ({
              value: JSON.stringify([entry.kind, entry.id]), label: entry.title, disabled: !entry.available,
            }))]} /></label>}
        </div>
        {!base.requiresArtifact && row.evidenceId && <button className="btn ghost small" type="button" aria-label={`查看第 ${index + 1} 项所选证据`}
          onClick={() => setInspectedEvidence({ kind: row.evidenceKind, id: row.evidenceId,
            title: base.evidence.find((entry) => entry.kind === row.evidenceKind && entry.id === row.evidenceId)?.title })}>查看所选证据正文</button>}
        <label className="lq-field lq-field-wide">说明或豁免理由<textarea className="input" rows={1} value={row.note} onChange={(event) => update(index, { note: event.target.value })} /></label>
      </fieldset></li>)}</ol>
    {previous.length > 0 && <InlineDisclosure title="保留的旧标准草稿"><pre className="lifecycle-prose">{previous.map((row) => `${row.criterion}\n${row.note}`).join("\n\n")}</pre></InlineDisclosure>}
    {(readError || writeError) && <p className="lq-banner is-error" role="alert"><span>{errorMessage(readError || writeError)}，当前输入已保留。</span></p>}
    {snapshotChanged && <p className="lq-banner is-warning" role="status"><span>读取范围已变化。草稿仍保留，请读取最新范围后再次核对。</span></p>}
    {(writeError || readError || snapshotChanged || recheck.busy || (!readOnly && (base.readOnly || newCriteria?.readOnly))) && <button className="btn" type="button" disabled={busy} onClick={readLatest}>
      {recheck.busy ? "正在读取最新范围…" : "读取最新范围后重新核对"}</button>}
    {newCriteria && <div><p>验收标准已变化。原草稿仍保留，请按最新标准重新核对。</p><button className="btn" type="button" disabled={busy}
      onClick={() => { if (busy || operationInFlight.current) return; setPrevious(results); setResults(alignCriteria(newCriteria.criteria, results.map(clearDecision)));
        setBase(newCriteria); setNewCriteria(null); }}>采用最新标准并保留同名项输入</button></div>}
    {(readOnly || base.readOnly || newCriteria?.readOnly) && <p className="lq-banner is-warning" role="status"><span>最新验收范围已只读，当前输入已保留，不能登记人工验收。</span></p>}
    {registrationPending && <p className="lq-banner is-warning" role="status"><span>验收范围尚未确认，当前输入已保留。</span></p>}
    <div className="lq-form-actions"><button className="btn primary" type="button" disabled={registrationPending || !valid || busy}
      onClick={() => {
        if (registrationPending || !valid || busy || operationInFlight.current) return;
        void withOperation(() => mutation.run(payload, (operationId) => acceptLifecycleFeature(workspaceProjectId, base.featureId,
          { ...payload, operationId }), onChanged));
      }}>{mutation.busy ? "正在登记…" : "确认登记人工验收"}</button>
      <button className="btn" type="button" disabled={busy} onClick={() => { if (!operationInFlight.current) onClose(); }}>取消登记</button></div>
    {inspectedEvidence && <LifecycleEvidenceDetail workspaceProjectId={workspaceProjectId} evidence={inspectedEvidence}
      sourceLabel="人工验收登记" onClose={() => setInspectedEvidence(null)} />}
  </section>;
}
