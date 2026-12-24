import { useState } from "react";
import Select from "../../../../components/ui/Select";
import EvidenceReference from "./EvidenceReference";
import { evidenceLabels, type EvidenceKind, type Lifecycle, type RecordEvidence } from "./api";
import type { ReleaseScope } from "./releaseScopeApi";

export default function EvidenceForm({ data, initialKind, releaseScope, busy, disabled, onSave }: {
  data: Lifecycle; initialKind: EvidenceKind; busy: boolean; disabled: boolean; onSave: (action: RecordEvidence) => void;
  releaseScope?: ReleaseScope;
}) {
  const [kind, setKind] = useState(initialKind);
  const [reference, setReference] = useState(releaseScope?.buildId ?? "");
  const release = kind === "release_plan";
  const boundScope = release ? releaseScope : undefined;
  const needsReference = ["build", "test", "release_plan", "release_receipt"].includes(kind);
  const kinds = (Object.keys(evidenceLabels) as EvidenceKind[]).filter((id) =>
    id === "feedback" || data.gate.requirements.some((g) => g.kind === id));
  return <form className="gl-form" onSubmit={(event) => {
    event.preventDefault();
    if (disabled || (needsReference && !reference)) return;
    const fields = new FormData(event.currentTarget);
    const field = (key: string) => String(fields.get(key) ?? "").trim();
    onSave({ type: "record_evidence", kind, referenceId: reference || undefined, title: field("title"),
      details: field("details"), source: field("source"), occurredAt: field("occurredAt") ? new Date(field("occurredAt")).toISOString() : undefined, ...(release ? {
        version: field("version"), channel: field("channel"), rollbackPlan: field("rollback"), artifactRef: field("artifactRef"),
      } : {}), ...((release || kind === "release_receipt") ? { artifactSha256: field("sha256") } : {}) });
  }}>
    <fieldset disabled={disabled} className="gl-fields">
      <div className="gl-field-pair">
        <div className="gl-field"><span>证据类型</span><Select ariaLabel="证据类型" block value={kind}
          options={kinds.map((value) => ({ value, label: evidenceLabels[value] }))}
          onChange={(id) => { setKind(id); setReference(id === "release_plan" ? releaseScope?.buildId ?? "" : ""); }} /></div>
        <label>标题<input className="ws-input" name="title" required autoFocus maxLength={240} /></label>
      </div>
      <label>来源<input className="ws-input" name="source" required maxLength={240} placeholder="例如评审会议、CI 运行地址或渠道回执编号" /></label>
      {boundScope ? <p className="gl-muted">候选构建来自「{boundScope.releaseVersion}」范围修订 {boundScope.revision}。</p> :
        <EvidenceReference key={kind} projectId={data.projectId} kind={kind} value={reference} onChange={setReference} />}
      {release && <><div className="gl-field-pair"><label>版本号<input className="ws-input" name="version" required
        defaultValue={boundScope?.releaseVersion} readOnly={Boolean(boundScope)} /></label>
        <label>发布渠道<input className="ws-input" name="channel" required /></label></div>
        <label>产物引用<input className="ws-input" name="artifactRef" required maxLength={1024} placeholder="构建产物路径或外部仓库地址" /></label>
        <label>回滚方案<textarea className="ws-input" name="rollback" required rows={2} /></label></>}
      {(release || kind === "release_receipt") && <label>{release ? "候选包 SHA-256" : "渠道包 SHA-256"}
        <input className="ws-input" name="sha256" required pattern="[0-9A-Fa-f]{64}" maxLength={64} placeholder="64 位十六进制摘要" /></label>}
      <label>证据说明<textarea className="ws-input" name="details" maxLength={3000} required rows={3} /></label>
      <label>实际发生时间（留空使用登记时间）<input className="ws-input" name="occurredAt" type="datetime-local" /></label>
    </fieldset>
    <div className="gl-form-footer"><button type="submit" className="ws-btn ws-btn-primary"
      disabled={disabled || (needsReference && !reference)}>{busy ? "保存中…" : "保存证据"}</button></div>
  </form>;
}
