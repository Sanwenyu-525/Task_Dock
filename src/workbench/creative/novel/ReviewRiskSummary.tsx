import { AlertTriangle } from "lucide-react";
import { useMemo } from "react";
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
  const stale = useMemo(() => {
    const byRound = new Map<string, NovelReviewIssue[]>();
    for (const issue of snapshot.issues) {
      if (issue.projectId !== projectId || issue.locationState !== "stale") continue;
      const group = byRound.get(issue.roundId);
      if (group) group.push(issue);
      else byRound.set(issue.roundId, [issue]);
    }
    return snapshot.rounds
      .filter((round) => round.projectId === projectId)
      .flatMap((round) => (byRound.get(round.id) ?? []).map((issue) => ({ issue, round })));
  }, [projectId, snapshot]);
  const risks = reviewRiskNotes(snapshot.summary);
  if (!risks.length) return null;
  const index = stale.findIndex(({ issue }) => issue.id === selectedIssueId);

  function locate(position: number) {
    const target = stale[position];
    if (!blocked && target) onLocate(target.issue, target.round);
  }

  return (
    <div className="novel-review-risks" role="status">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>{risks.join(" · ")}</span>
      {stale.length > 0 && (
        <div className="novel-review-issue-meta" role="group" aria-label="失效定位">
          {index >= 0 && <span>失效定位 {index + 1} / {stale.length} · 第 {stale[index].round.roundNo} 轮</span>}
          {index < 0 || stale.length === 1 ? (
            <button type="button" className="novel-btn-ghost" disabled={blocked} onClick={() => locate(0)}>
              查看失效定位
            </button>
          ) : (
            <>
              <button
                type="button"
                className="novel-btn-ghost"
                aria-label="上一条失效定位"
                disabled={blocked || index === 0}
                onClick={() => locate(index - 1)}
              >
                上一条
              </button>
              <button
                type="button"
                className="novel-btn-ghost"
                aria-label="下一条失效定位"
                disabled={blocked || index === stale.length - 1}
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
