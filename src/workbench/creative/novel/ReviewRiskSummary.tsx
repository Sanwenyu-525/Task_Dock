import { AlertTriangle } from "lucide-react";
import { useMemo, useState } from "react";
import { reviewRiskTargets } from "./reviewRiskTargets";
import {
  reviewRiskNotes,
  type NovelReviewIssue,
  type NovelReviewRound,
  type NovelReviewSnapshot,
} from "./revisionsReview";

interface ReviewRiskSummaryProps {
  snapshot: NovelReviewSnapshot;
  projectId: string;
  selectedIssueId: string | null;
  blocked: boolean;
  onLocate: (issue: NovelReviewIssue, round: NovelReviewRound) => void;
}

export function ReviewRiskSummary({
  snapshot, projectId, selectedIssueId, blocked, onLocate,
}: ReviewRiskSummaryProps) {
  const { stale, high, highOpenCount } = useMemo(
    () => reviewRiskTargets(snapshot, projectId), [projectId, snapshot],
  );
  const [highTarget, setHighTarget] = useState<{ projectId: string; issueId: string } | null>(null);
  const risks = reviewRiskNotes(snapshot.summary, high.length === snapshot.summary.high ? highOpenCount : undefined);
  if (!risks.length) return null;
  // 自动选中的问题不进入高风险导航，保留从优先级最高的一条开始查看的入口。
  const highIndex = highTarget?.projectId === projectId && highTarget.issueId === selectedIssueId
    ? high.findIndex(({ issue }) => issue.id === selectedIssueId) : -1;
  const viewingHigh = highIndex >= 0;
  const targets = viewingHigh ? high : stale;
  const label = viewingHigh ? "高风险问题" : "失效定位";
  const index = viewingHigh ? highIndex : stale.findIndex(({ issue }) => issue.id === selectedIssueId);
  const paging = index >= 0 && targets.length > 1;

  function locate(position: number, useHigh = viewingHigh) {
    const target = (useHigh ? high : stale)[position];
    if (blocked || !target) return;
    setHighTarget(useHigh ? { projectId, issueId: target.issue.id } : null);
    onLocate(target.issue, target.round);
  }

  return (
    <div className="novel-review-risks" role="status">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>{risks.join(" · ")}</span>
      {(stale.length > 0 || high.length > 0) && (
        <div className="novel-review-risk-nav" role="group" aria-label={index >= 0 ? label : "审校问题定位"}>
          {stale.length > 0 && (viewingHigh || !paging) && (
            <button type="button" className="novel-btn-ghost" disabled={blocked} onClick={() => locate(0, false)}>
              查看失效定位
            </button>
          )}
          {high.length > 0 && (!viewingHigh || !paging) && (
            <button type="button" className="novel-btn-ghost" disabled={blocked} onClick={() => locate(0, true)}>
              查看高风险问题
            </button>
          )}
          {index >= 0 && <span>{label} {index + 1} / {targets.length} · 第 {targets[index].round.roundNo} 轮</span>}
          {paging && (
            <>
              <button
                type="button"
                className="novel-btn-ghost"
                aria-label={`上一条${label}`}
                disabled={blocked || index === 0}
                onClick={() => locate(index - 1)}
              >
                上一条
              </button>
              <button
                type="button"
                className="novel-btn-ghost"
                aria-label={`下一条${label}`}
                disabled={blocked || index === targets.length - 1}
                onClick={() => locate(index + 1)}
              >
                下一条
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
