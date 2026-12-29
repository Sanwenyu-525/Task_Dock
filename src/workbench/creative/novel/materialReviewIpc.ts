import { creativeInvoke } from "../ipc";

export type MaterialReviewDecision = "reviewed" | "dismissed";

export interface MaterialReviewInput {
  operationId: string;
  projectId: string;
  chapterId: string;
  revisionId: string;
  expectedContentSha256: string;
  candidateId: string;
  expectedTargetRevision: number;
  decision: MaterialReviewDecision;
  reason: string;
}

export interface MaterialEvidenceReview {
  seq: number;
  id: string;
  projectId: string;
  chapterId: string;
  revisionId: string;
  revisionNo: number;
  contentSha256: string;
  candidateId: string;
  targetType: "character" | "worldview";
  targetId: string;
  targetName: string;
  targetRevision: number;
  targetUpdatedAt: string;
  quote: string;
  byteStart: number;
  byteEnd: number;
  evidenceStatus: "candidate" | "unknown" | "stale";
  decision: MaterialReviewDecision;
  reason: string;
  createdAt: string;
}

export interface MaterialReviewHistoryPage {
  reviews: MaterialEvidenceReview[];
  nextCursor: number | null;
}

export function novelMaterialReviewRecord(input: MaterialReviewInput) {
  return creativeInvoke<MaterialEvidenceReview>("novel_material_review_record", { input });
}
export function novelMaterialReviewHistory(projectId: string, chapterId: string, beforeSeq: number | null = null) {
  return creativeInvoke<MaterialReviewHistoryPage>("novel_material_review_history", { projectId, chapterId, beforeSeq });
}

