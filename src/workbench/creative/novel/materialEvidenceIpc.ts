import { creativeInvoke } from "../ipc";

export interface MaterialEvidenceCandidate {
  id: string;
  targetType: "character" | "worldview";
  targetId: string;
  targetName: string;
  targetRevision: number;
  targetUpdatedAt: string;
  quote: string;
  byteStart: number;
  byteEnd: number;
  status: "candidate" | "unknown" | "stale";
  reason: string;
}

export interface MaterialEvidencePreview {
  projectId: string;
  chapterId: string;
  revisionId: string;
  revisionNo: number;
  contentSha256: string;
  status: "candidate" | "unknown" | "stale";
  providerStatus: "ai_unavailable";
  coverageComplete: boolean;
  candidates: MaterialEvidenceCandidate[];
}

export function novelMaterialEvidencePreview(projectId: string, revisionId: string) {
  return creativeInvoke<MaterialEvidencePreview>("novel_material_evidence_preview", { projectId, revisionId });
}

