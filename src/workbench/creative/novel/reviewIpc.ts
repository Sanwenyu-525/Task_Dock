import { creativeInvoke } from "../ipc";
import type { NovelReviewIssue, NovelReviewIssueDraft, NovelReviewRound, NovelReviewRoundDraft, NovelReviewSnapshot } from "./revisionsReview";

export function novelReviewSnapshot(projectId: string) {
  return creativeInvoke<NovelReviewSnapshot>("novel_review_snapshot", { projectId });
}
export function novelReviewRoundSave(projectId: string, draft: NovelReviewRoundDraft, id?: string | null, expectedRevision?: number) {
  return creativeInvoke<NovelReviewRound>("novel_review_round_save", { projectId, id: id ?? null, draft, expectedRevision });
}
export function novelReviewRoundDelete(projectId: string, id: string, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_review_round_delete", { projectId, id, expectedRevision });
}
export function novelReviewIssueSave(projectId: string, draft: NovelReviewIssueDraft, id?: string | null, expectedRevision?: number) {
  return creativeInvoke<NovelReviewIssue>("novel_review_issue_save", { projectId, id: id ?? null, draft, expectedRevision });
}
export function novelReviewIssueDelete(projectId: string, id: string, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_review_issue_delete", { projectId, id, expectedRevision });
}
