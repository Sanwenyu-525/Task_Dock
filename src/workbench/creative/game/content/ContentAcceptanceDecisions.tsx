//! 验收决定只追加；展示保存时快照及当前失效原因，不重新计算门禁。
import { Rocket } from "lucide-react";
import {
  buildStatusLabel,
  gameAcceptanceConclusionLabel,
  gameAcceptanceGateStatusLabel,
  gameContentDesignStatusLabel,
  type GameAcceptanceDecision,
} from "../types";

export default function ContentAcceptanceDecisions({
  decisions,
  canWrite,
  busy,
  onRelease,
}: {
  decisions: GameAcceptanceDecision[];
  canWrite: boolean;
  busy: boolean;
  onRelease: (decisionId: string) => void;
}) {
  return (
    <>
      {decisions.length ? (
        <ul className="gc-acceptance-decisions">
          {decisions.map((decision) => (
            <li
              key={decision.id}
              className={`gc-acceptance-decision gc-acceptance-decision-${decision.conclusion}`}
            >
              <div className="gc-acceptance-case-head">
                <b>{gameAcceptanceConclusionLabel(decision.conclusion)}</b>
                <span className="gc-acceptance-chip">
                  历史门禁 {gameAcceptanceGateStatusLabel(decision.gateStatus)}
                </span>
              </div>
              <p className="gc-acceptance-meta">
                {decision.scope || "对象级验收"} · {decision.decidedBy} ·{" "}
                {decision.decidedAt}
              </p>
              <p className="gc-acceptance-reason">{decision.rationale}</p>
              {decision.reasons.length > 0 ? (
                <ul className="gc-acceptance-reasons">
                  {decision.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              ) : null}
              <p className="gc-acceptance-meta">
                保存时快照：强制 {decision.gateSummary.mandatoryTotal} / 通过{" "}
                {decision.gateSummary.pass}
                {" / "}失败 {decision.gateSummary.fail}
                {" / "}豁免 {decision.gateSummary.waived}
                {" / "}P0 {decision.gateSummary.p0Open}
                {decision.snapshotValid ? "" : " · 快照解析失败"}
                {decision.currentValid === false ? " · 需重新核验" : ""}
              </p>
              <p className="gc-acceptance-meta">
                设计{" "}
                {decision.designVersionNo === null
                  ? "已失效"
                  : `v${decision.designVersionNo}`}
                {decision.designVersionStatus
                  ? ` · ${gameContentDesignStatusLabel(decision.designVersionStatus)}`
                  : ""}
                {" · "}构建{" "}
                {decision.buildExists
                  ? (decision.buildTarget ?? decision.buildId.slice(0, 8))
                  : "已删除"}
                {decision.buildStatus
                  ? ` · ${buildStatusLabel(decision.buildStatus)}`
                  : ""}
              </p>
              {canWrite && decision.conclusion === "approved" ? (
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  onClick={() => onRelease(decision.id)}
                  disabled={busy || decision.currentValid === false}
                  aria-label={`追加发布引用：${decision.id}`}
                >
                  <Rocket size={12} /> 追加发布引用
                </button>
              ) : null}
              {decision.releaseCount > 0 ? (
                <p className="gc-acceptance-meta">
                  已绑定 {decision.releaseCount} 条发布引用
                </p>
              ) : null}
              {decision.invalidReasons?.length ? (
                <p className="gc-quality-warn">
                  {decision.invalidReasons.join("、")}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="gc-muted">暂无验收决定。</p>
      )}
    </>
  );
}
