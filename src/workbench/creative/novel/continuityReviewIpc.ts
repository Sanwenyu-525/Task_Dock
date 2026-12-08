import { creativeInvoke } from "../ipc";
import type { NovelContinuityFinding } from "./continuity";
import type { NovelReviewRound } from "./revisionsReview";

export type ContinuityReviewBaseline = {
  chapterId: string;
  contentSha256: string;
  revisionId: string | null;
  willCreateSnapshot: boolean;
};

export type ContinuityReviewSource = {
  id: string;
  projectId: string;
  findingId: string;
  issueId: string;
  reviewRoundId: string;
  findingRevision: number;
  createdBy: string;
  createdAt: string;
  findingAvailable: boolean;
  issueAvailable: boolean;
  reviewRoundAvailable: boolean;
  snapshot: {
    version: 1;
    finding: NovelContinuityFinding;
    chapterBaseline: Omit<ContinuityReviewBaseline, "willCreateSnapshot"> | null;
  };
};

export type ContinuityReviewPreview = {
  projectId: string;
  finding: Pick<NovelContinuityFinding, "id" | "title" | "status" | "source"> & { revision: number };
  reviewRound: Pick<NovelReviewRound, "id" | "name" | "status" | "scopeKind"> & { revision: number };
  canConvert: boolean;
  blockedReason: string;
  previewHash: string;
  existing: ContinuityReviewSource | null;
  chapterBaseline: ContinuityReviewBaseline | null;
};

export type ContinuityReviewConvertInput = {
  findingId: string;
  reviewRoundId: string;
  expectedFindingRevision: number;
  expectedRoundRevision: number;
  previewHash: string;
  confirm: true;
};

export type ContinuityReviewConversion = { issueId: string; created: boolean; linkId: string };

export function novelContinuityReviewPreview(projectId: string, findingId: string, reviewRoundId: string) {
  return creativeInvoke<ContinuityReviewPreview>("novel_continuity_review_preview", { projectId, findingId, reviewRoundId });
}

export function novelContinuityReviewConvert(projectId: string, input: ContinuityReviewConvertInput) {
  return creativeInvoke<ContinuityReviewConversion>("novel_continuity_review_convert", { projectId, input });
}

export function novelContinuityReviewSource(projectId: string, target: { findingId: string; issueId?: never } | { issueId: string; findingId?: never }) {
  return creativeInvoke<ContinuityReviewSource | null>("novel_continuity_review_source", {
    projectId, issueId: target.issueId ?? null, findingId: target.findingId ?? null,
  });
}
