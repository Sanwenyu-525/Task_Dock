import type { ReviewWorkflowActionResult, ReviewWorkflowEntry, ReviewWorkflowEvidence, ReviewWorkflowKind, ReviewWorkflowSnapshot } from "./reviewWorkflowIpc";

export const workflowBefore: ReviewWorkflowEvidence = {
  chapterId: "ch1", chapterTitle: "B 第一章", chapterRevision: 10, contentSha256: "body-a", revisionId: "before-1", revisionNo: 1,
};
export const workflowAfter: ReviewWorkflowEvidence = { ...workflowBefore, chapterRevision: 11, contentSha256: "body-b", revisionId: "after-2", revisionNo: 2 };

export function workflowEntry(kind: ReviewWorkflowKind, overrides: Partial<ReviewWorkflowEntry> = {}): ReviewWorkflowEntry {
  const outcome = kind === "manual_review_passed" ? "passed" : kind === "manual_review_failed" ? "failed" : null;
  return {
    id: `history-${kind}`, kind, fromStatus: kind === "revision_started" ? "open" : kind === "reopened" ? "fixed" : "in_progress",
    toStatus: kind === "manual_review_passed" ? "fixed" : kind === "reopened" ? "open" : "in_progress",
    reason: outcome === "passed" ? "已逐段核对，前后颜色一致" : outcome === "failed" ? "时间仍有矛盾，需要继续修改" : "统一这一章的灯光与时间",
    changedAt: "2026-12-08T12:00:00Z", beforeAvailable: kind !== "reopened", afterAvailable: Boolean(outcome), afterMatchesCurrent: Boolean(outcome),
    context: { version: 1, cycleNo: 1, assigneeLabel: "作者甲", actorKind: "local", actorLabel: "桌面本地操作者",
      before: kind === "reopened" ? null : workflowBefore, after: outcome ? workflowAfter : null, outcome },
    ...overrides,
  };
}
export function workflowResult(kind: ReviewWorkflowKind, issueRevision: number): ReviewWorkflowActionResult {
  const entry = workflowEntry(kind);
  return { issueId: "issue-1", issueRevision, historyId: entry.id, cycleNo: entry.context.cycleNo,
    kind, fromStatus: entry.fromStatus, toStatus: entry.toStatus, context: entry.context };
}
export function workflowSnapshot(overrides: Partial<ReviewWorkflowSnapshot> = {}): ReviewWorkflowSnapshot {
  return { projectId: "p1", issueId: "issue-1", issueRevision: 1, issueStatus: "open", currentCycleNo: 0, activeCycleNo: null,
    verificationState: "unreviewed", assigneeLabel: null,
    currentEvidence: { ...workflowBefore, revisionId: null, revisionNo: null, willCreateSnapshot: true }, entries: [], ...overrides };
}
