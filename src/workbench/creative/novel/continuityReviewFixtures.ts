import { finding } from "./continuityCliFixtures";
import { round } from "./reviewCliFixtures";
import type { ContinuityReviewPreview, ContinuityReviewSource } from "./continuityReviewIpc";
import type { NovelChapterSummary } from "./types";

export const reviewFinding = finding({
  revision: 7, title: "灯光与时间矛盾", scopeChapterId: "ch1", scopeChapterTitle: "B 第一章",
  evidence: [{ ...finding().evidence[0], refType: "chapter", refId: "ch1", label: "原章证据", excerpt: "灯一直是暖黄色，下一刻却变成冷白。" }],
});
export const reviewRound = { ...round, revision: 4 };
export const reviewChapter: NovelChapterSummary = {
  id: "ch1", projectId: "p1", volumeId: null, title: "B 第一章", wordCount: 20, sortOrder: 0, createdAt: "", updatedAt: "",
};
export const reviewSource: ContinuityReviewSource = {
  id: "link-1", projectId: "p1", findingId: "f1", issueId: "issue-1", reviewRoundId: "round-1", findingRevision: 7,
  createdBy: "user", createdAt: "2026-12-08T10:00:00Z", findingAvailable: true, issueAvailable: true, reviewRoundAvailable: true,
  snapshot: { version: 1, finding: reviewFinding, chapterBaseline: { chapterId: "ch1", contentSha256: "chapter-sha", revisionId: "revision-1" } },
};
export const reviewPreview: ContinuityReviewPreview = {
  projectId: "p1", finding: { id: "f1", revision: 7, title: reviewFinding.title, status: "new", source: "deterministic" },
  reviewRound: { id: "round-1", revision: 4, name: round.name, status: "active", scopeKind: "chapter" },
  chapterBaseline: { chapterId: "ch1", contentSha256: "chapter-sha", revisionId: null, willCreateSnapshot: true },
  canConvert: true, blockedReason: "", previewHash: "preview-hash", existing: null,
};
