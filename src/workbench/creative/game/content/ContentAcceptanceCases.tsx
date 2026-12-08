import { artifactStatusLabels } from "../artifactCheck";
import { gameAcceptanceGateStatusLabel, type GameAcceptanceGateCase } from "../types";

export default function ContentAcceptanceCases({ cases }: { cases: GameAcceptanceGateCase[] }) {
  return <ul className="gc-acceptance-cases">{cases.map((row) => <li key={row.caseId} className={`gc-acceptance-case gc-acceptance-case-${row.status === "not_tested" ? "unknown" : row.status}`}>
    <div className="gc-acceptance-case-head"><b>{row.title}</b><span className="gc-acceptance-chip">{gameAcceptanceGateStatusLabel(row.status)}</span></div>
    <p className="gc-acceptance-meta">用例 revision {row.caseRevision}
      {row.runResult ? ` · 原运行 ${row.runResult}` : " · 无运行"}
      {` · 证据：${artifactStatusLabels[row.evidenceStatus] ?? "待复核"}`}
    </p>
    <p className="gc-acceptance-reason">{row.reason}</p>
    {row.waiverExpiresAt && <p className="gc-acceptance-waiver">豁免至 {row.waiverExpiresAt}</p>}
  </li>)}</ul>;
}
