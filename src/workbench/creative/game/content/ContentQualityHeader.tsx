import { CheckCircle2, History, XCircle } from "lucide-react";
import { ArtifactStatus } from "../ArtifactEvidence";
import { testResultLabel, type GameContentTestCase, type GameContentTestRun } from "../types";
import { runTone } from "./ContentTestRunHistory";

export default function ContentQualityHeader({ testCase, latest }: { testCase: GameContentTestCase; latest?: GameContentTestRun }) {
  const design = !testCase.designVersionId ? "未绑定设计版本" : testCase.designVersionNo === null ? "设计版本已失效"
    : `设计 v${testCase.designVersionNo}${testCase.designVersionStatus === "approved" ? " · 已批准" : " · 非批准"}`;
  const hasArtifact = Boolean(latest?.artifactCheck) || latest?.trust === "controlled";
  return <div className="gc-quality-case-head">
    <strong>{testCase.title}</strong>
    <span className={`gc-quality-chip gc-quality-chip-${testCase.mandatory ? "required" : "optional"}`}>{testCase.mandatory ? "强制" : "可选"}</span>
    <span className="gc-quality-chip">{design}</span>
    {latest ? <>
      <span className={`gc-quality-result gc-quality-result-${hasArtifact && latest.artifactCheck?.status !== "available" ? "unknown" : runTone(latest.result)}`}>
        {hasArtifact ? <History size={12} /> : latest.result === "failed" ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
        {hasArtifact ? "原执行：" : ""}{testResultLabel(latest.result)}
      </span>
      {hasArtifact && <ArtifactStatus check={latest.artifactCheck} />}
    </> : <span className="gc-quality-result gc-quality-result-unknown">未运行</span>}
  </div>;
}
