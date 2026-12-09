//! 只读测试运行历史：保留执行来源、用例快照版本和弱引用失效提示。
import { CheckCircle2, XCircle } from "lucide-react";
import {
  testResultLabel,
  type GameContentTestRun,
  type GameTestResult,
} from "../types";
import { itemStatusLabel } from "../common";
import { gameTestTrustLabel } from "../testFactApi";
import ArtifactEvidence from "../ArtifactEvidence";

export function runTone(
  result: GameTestResult,
): "available" | "unknown" | "missing" {
  if (result === "passed") return "available";
  if (result === "failed" || result === "blocked") return "missing";
  return "unknown";
}

export default function ContentTestRunHistory({
  caseTitle,
  runs,
  readonly = true,
  onChanged,
  onExecute,
}: {
  caseTitle: string;
  runs: GameContentTestRun[];
  readonly?: boolean;
  onChanged?: () => void;
  onExecute?: () => void;
}) {
  return (
    <ul className="gc-quality-run-history" aria-label={`${caseTitle} 运行历史`}>
      {runs.map((run) => (
        <li key={run.id}>
          <div className="gc-quality-run-head">
            <span
              className={`gc-quality-result gc-quality-result-${runTone(run.result)}`}
            >
              {run.result === "failed" ? (
                <XCircle size={12} />
              ) : (
                <CheckCircle2 size={12} />
              )}
              {run.artifactCheck || run.trust === "controlled" ? "原执行：" : ""}{testResultLabel(run.result)}
            </span>
            <span>{run.executedAt || "未填时间"}</span>
            <span>revision {run.caseRevision}</span>
            {!run.buildExists ? (
              <span className="gc-quality-warn">构建已失效</span>
            ) : null}
            {run.evidenceAssetStatus === "missing" ? (
              <span className="gc-quality-warn">证据文件不可读</span>
            ) : null}
          </div>
          <p className="gc-quality-copy">
            <b>实际：</b>
            {run.actualResult || "未填写"}
          </p>
          <p className="gc-quality-meta">
            构建 {run.buildTarget || run.buildId}
            {" · "}
            {
              gameTestTrustLabel[
                run.trust ??
                  (run.source === "manual" ? "manual" : "legacy_unverified")
              ]
            }
            {run.executedBy ? ` · ${run.executedBy}` : ""}
            {run.environment ? ` · ${run.environment}` : ""}
          </p>
          {run.externalSource && (
            <p className="gc-quality-meta">
              原始记录 {run.externalSource} · {run.externalRecordId}
            </p>
          )}
          {run.evidenceAssetName ? (
            <p className="gc-quality-meta">
              证据 {run.evidenceAssetName}
              {run.evidenceTimecode ? ` @ ${run.evidenceTimecode}` : ""}
            </p>
          ) : null}
          {run.itemExists ? (
            <p className="gc-quality-meta">
              关联事项 {run.itemTitle}
              {run.itemStatus ? ` · ${itemStatusLabel(run.itemStatus)}` : ""}
            </p>
          ) : run.itemId ? (
            <p className="gc-quality-warn">关联事项已失效</p>
          ) : null}
          {run.note ? (
            <p className="gc-quality-copy gc-muted">{run.note}</p>
          ) : null}
          {(run.artifactCheck || run.trust === "controlled") && <ArtifactEvidence key={run.id}
            projectId={run.projectId} runId={run.id} check={run.artifactCheck} readonly={readonly}
            onChanged={onChanged} onExecute={onExecute} />}
        </li>
      ))}
    </ul>
  );
}
