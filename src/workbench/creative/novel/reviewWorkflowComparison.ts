import type { ReviewWorkflowEvidence, ReviewWorkflowSnapshot } from "./reviewWorkflowIpc";
import type { NovelReviewIssue } from "./revisionsReview";

export type ReviewComparison =
  | { kind: "binding"; before: Pick<ReviewWorkflowEvidence, "chapterId" | "revisionId" | "revisionNo">; after: null }
  | { kind: "active" | "approved"; before: ReviewWorkflowEvidence; after: null }
  | { kind: "history"; before: ReviewWorkflowEvidence; after: ReviewWorkflowEvidence };

function matchesIssue(snapshot: ReviewWorkflowSnapshot, issue: NovelReviewIssue, chapterId: string) {
  return snapshot.projectId === issue.projectId && snapshot.issueId === issue.id &&
    snapshot.issueRevision === issue.revision && snapshot.issueStatus === issue.status &&
    snapshot.currentEvidence?.chapterId === chapterId && (!issue.chapterId || issue.chapterId === chapterId);
}

/** 未通过后仍沿用本轮开始时的快照，不取上一次复核稿或问题原绑定版。 */
export function activeRevisionBaseline(
  snapshot: ReviewWorkflowSnapshot | null,
  issue: NovelReviewIssue,
  chapterId: string | null | undefined,
): ReviewWorkflowEvidence | null {
  if (!snapshot || !chapterId || !matchesIssue(snapshot, issue, chapterId) || issue.status !== "in_progress" ||
      snapshot.activeCycleNo === null || snapshot.activeCycleNo !== snapshot.currentCycleNo) return null;
  const start = snapshot.entries.find(entry =>
    entry.kind === "revision_started" && entry.context.cycleNo === snapshot.activeCycleNo);
  const before = start?.context.before;
  return start?.beforeAvailable && before?.chapterId === chapterId && before.revisionId.trim() && before.revisionNo > 0
    ? before : null;
}

/** 问题字段变化或历史快照缺失也会令复核过期，只有同章正文确实变化才提供对比。 */
export function changedSinceApproval(
  snapshot: ReviewWorkflowSnapshot | null,
  issue: NovelReviewIssue,
  chapterId: string | null | undefined,
): ReviewWorkflowEvidence | null {
  if (!snapshot?.currentEvidence || !chapterId || !matchesIssue(snapshot, issue, chapterId) ||
      issue.status !== "fixed" || snapshot.verificationState !== "stale") return null;
  const latest = snapshot.entries.at(-1);
  if (latest?.kind !== "manual_review_passed" || latest.context.cycleNo !== snapshot.currentCycleNo ||
      !latest.afterAvailable || latest.afterMatchesCurrent) return null;
  const approved = latest.context.after;
  return approved?.chapterId === chapterId && approved.revisionId.trim() && approved.revisionNo > 0 &&
    approved.contentSha256 !== snapshot.currentEvidence.contentSha256 ? approved : null;
}
