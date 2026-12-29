import type { ContinuityReviewSource } from "./continuityReviewIpc";

/** 历史凭证的嵌套快照必须同源；缺失/错源不能冒充“未转换”。 */
export function matchesContinuityReviewSource(source: ContinuityReviewSource, projectId: string, target: { findingId: string } | { issueId: string }) {
  return Boolean(source.id && source.projectId === projectId && source.findingId && source.issueId && source.reviewRoundId &&
    ("findingId" in target ? source.findingId === target.findingId : source.issueId === target.issueId) &&
    source.snapshot?.version === 1 && source.snapshot.finding?.id === source.findingId &&
    source.snapshot.finding?.projectId === projectId &&
    typeof source.findingAvailable === "boolean" && typeof source.issueAvailable === "boolean" &&
    typeof source.reviewRoundAvailable === "boolean");
}

export const CONTINUITY_REVIEW_SOURCE_KINDS = ["novel.review_issue", "novel.review_round", "novel.continuity_finding", "novel.continuity"] as const;
