import type { KnowledgeDocumentDetail, KnowledgeSourceCheck, KnowledgeSourceStatus } from "../../../lib/bridge";
import { StatusBadge } from "../../ui";
import { formatCapabilityTime } from "../formatTime";
import { modeLabel, sourceLabel, type Translator } from "./shared";

export function sourceStatusLabel(t: Translator, status: KnowledgeSourceStatus) {
  return t(`cap.kb.sourceHealth.${status}` as "cap.kb.sourceHealth.current");
}

/** 普通状态不占据列表或正文的注意力；来源与索引徽标各自独立。 */
export function SourceAlert({ t, check }: { t: Translator; check?: KnowledgeSourceCheck | null }) {
  if (!check || !["changed", "missing", "inaccessible", "unsupported"].includes(check.status)) return null;
  return <span className="kb-source-alert">{sourceStatusLabel(t, check.status)}</span>;
}

function reasonLabel(t: Translator, check: KnowledgeSourceCheck | null) {
  if (!check) return t("cap.kb.sourceHealth.unknownHint");
  const keys = {
    current: "cap.kb.sourceHealth.reason.current",
    changed: "cap.kb.sourceHealth.reason.changed",
    standalone: "cap.kb.sourceHealth.reason.standalone",
    source_missing: "cap.kb.sourceHealth.reason.source_missing",
    source_unreadable: "cap.kb.sourceHealth.reason.source_unreadable",
    source_invalid: "cap.kb.sourceHealth.reason.source_invalid",
    source_too_large: "cap.kb.sourceHealth.reason.source_too_large",
    source_unsupported: "cap.kb.sourceHealth.reason.source_unsupported",
  } as const;
  const key = keys[check.reasonCode as keyof typeof keys];
  return key ? t(key) : check.reason || sourceStatusLabel(t, check.status);
}

export interface SourceDiagnosticsProps {
  t: Translator;
  doc: KnowledgeDocumentDetail;
  check: KnowledgeSourceCheck | null;
  checking: boolean;
  error: string | null;
  disabled: boolean;
  onCheck: () => void;
  onViewChanges: () => void;
}

export default function SourceDiagnostics({ t, doc, check, checking, error, disabled, onCheck, onViewChanges }: SourceDiagnosticsProps) {
  const status = check?.status ?? "unknown";
  return (
    <div className="cap-card kb-source-diagnostics" aria-busy={checking}>
      <h3 className="cap-card-title">{t("cap.kb.sourceHealth.title")}</h3>
      <div className="kb-source-summary" role="status">
        <StatusBadge tone={status === "changed" || status === "missing" || status === "inaccessible" || status === "unsupported" ? "warning" : "neutral"} size="sm">
          {checking ? t("cap.kb.sourceHealth.checking") : sourceStatusLabel(t, status)}
        </StatusBadge>
        <p className="cap-muted">{reasonLabel(t, check)}</p>
      </div>
      {doc.sourceKind === "file" || doc.sourceKind === "folder" ? (
        <p className="cap-muted">{t(doc.sourceMode === "imported" ? "cap.kb.sourceHealth.managedHint" : "cap.kb.sourceHealth.referenceHint")}</p>
      ) : null}
      <dl className="cap-kv">
        <dt>{t("cap.kb.sourceHealth.kind")}</dt><dd>{sourceLabel(t, doc.sourceKind)}</dd>
        <dt>{t("cap.kb.sourceHealth.mode")}</dt><dd>{modeLabel(t, doc.sourceMode)}</dd>
        <dt>{t("cap.doc.sourceTitle")}</dt><dd data-tip={doc.sourcePath ?? undefined}>{doc.sourcePath ?? t("cap.doc.inline")}</dd>
        <dt>{t("cap.kb.sourceHealth.checkedAt")}</dt><dd>{check ? formatCapabilityTime(check.checkedAt) : "—"}</dd>
        <dt>{t("cap.doc.indexedAt")}</dt><dd>{formatCapabilityTime(doc.indexedAt)}</dd>
        <dt>{t("cap.kb.sourceHealth.indexedHash")}</dt><dd className="kb-hash">{doc.contentHash || "—"}</dd>
        <dt>{t("cap.kb.sourceHealth.sourceHash")}</dt><dd className="kb-hash">{check?.sourceHash || "—"}</dd>
      </dl>
      {check ? <p className="cap-muted">{t("cap.kb.sourceHealth.asOf")}</p> : null}
      {error ? <p className="cap-danger" role="alert">{error}</p> : null}
      <div className="cap-inline kb-source-actions">
        {status === "changed" ? (
          <button type="button" className="btn sm primary" disabled={disabled || checking} onClick={onViewChanges}>{t("cap.kb.sourceHealth.viewChanges")}</button>
        ) : null}
        {status !== "standalone" ? (
          <button type="button" className="btn sm" disabled={disabled || checking} onClick={onCheck}>
            {checking ? t("cap.kb.sourceHealth.checking") : t(error || status === "inaccessible" ? "cap.kb.sourceHealth.retry" : "cap.kb.sourceHealth.check")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
