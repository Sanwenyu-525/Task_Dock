import { formatLocalizedDateTime } from "../../../i18n/format";
import type { NovelReviewHistoryEntry, NovelReviewIssue } from "./revisionsReview";

export function BetaReadIssueDecision({ issue, history }: {
  issue: NovelReviewIssue;
  history: NovelReviewHistoryEntry[];
}) {
  // 同一时刻的记录由后端按 rowid 升序排列，只核对该问题的最后一条。
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry.projectId !== issue.projectId || entry.issueId !== issue.id) continue;
    if (!entry.fromStatus.trim() || entry.toStatus !== issue.status || !entry.reason.trim()) return null;
    return <div>
      <p className="novel-meta">最近处理 · {formatLocalizedDateTime(entry.changedAt)}</p>
      <p className="novel-beta-read-body">{entry.reason}</p>
    </div>;
  }
  return null;
}
