import { CONTINUITY_STATUS_TONES, continuitySeverityLabel, continuitySourceLabel, continuityStatusLabel,
  locationLabel, type ContinuitySeverity, type NovelContinuityFinding } from "./continuity";

const SEVERITY_TONE: Record<ContinuitySeverity, string> = { high: "is-danger", medium: "is-warn", low: "is-muted" };

export function FindingRow({
  finding,
  selected,
  onSelect,
}: {
  finding: NovelContinuityFinding;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={`novel-continuity-row is-sev-${finding.severity}${selected ? " is-selected" : ""}`}
      aria-label={`连续性问题 ${finding.title}`}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
    >
      <span className={`novel-severity ${SEVERITY_TONE[finding.severity]}`}>
        {continuitySeverityLabel(finding.severity)}
      </span>
      <span className="novel-continuity-row-main">
        <strong>{finding.title}</strong>
        <span className="novel-continuity-row-meta">
          {continuitySourceLabel(finding.source)} · {finding.ruleTitle} ·{" "}
          {locationLabel(finding)}
        </span>
      </span>
      <span className={`novel-badge ${CONTINUITY_STATUS_TONES[finding.status] ?? ""}`}>
        {continuityStatusLabel(finding.status)}
      </span>
    </button>
  );
}
