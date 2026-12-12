import type { ReviewWorkflowEvidence, ReviewWorkflowSnapshot } from "./reviewWorkflowIpc";
import type { NovelReviewIssue } from "./revisionsReview";

/** 未通过后仍沿用本轮开始时的快照，不取上一次复核稿或问题原绑定版。 */
export function activeRevisionBaseline(
  snapshot: ReviewWorkflowSnapshot | null,
  issue: NovelReviewIssue,
  chapterId: string | null | undefined,
): ReviewWorkflowEvidence | null {
  if (!snapshot || !chapterId || snapshot.projectId !== issue.projectId || snapshot.issueId !== issue.id ||
      snapshot.issueRevision !== issue.revision || snapshot.issueStatus !== "in_progress" || issue.status !== "in_progress" ||
      snapshot.activeCycleNo === null || snapshot.activeCycleNo !== snapshot.currentCycleNo ||
      snapshot.currentEvidence?.chapterId !== chapterId || (issue.chapterId && issue.chapterId !== chapterId)) return null;
  const start = snapshot.entries.find(entry =>
    entry.kind === "revision_started" && entry.context.cycleNo === snapshot.activeCycleNo);
  const before = start?.context.before;
  return start?.beforeAvailable && before?.chapterId === chapterId && before.revisionId.trim() && before.revisionNo > 0
    ? before : null;
}
