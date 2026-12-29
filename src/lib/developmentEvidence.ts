import { invokeCommand } from "./errors";
import type { AssetContent, ScreenshotEvidenceReceipt } from "./collab";

/** IDs identify source records, never filesystem paths. Build IDs are dws_task_links.id. */
export interface DevelopmentEvidenceRequest {
  workspaceProjectId: string;
  kind: string;
  id: string;
}

export interface BuildCommitVerification {
  state: "verified" | "dirty" | "incomplete" | "conflict" | "unavailable";
  reason: string;
  declaredCommit: string | null;
  snapshotId: string | null;
  snapshotCommit: string | null;
  gitCommit: { sha: string; subject: string; committedAt: string } | null;
  observedAt: string;
}

export interface DevelopmentEvidenceDetail extends DevelopmentEvidenceRequest {
  buildCommitVerification?: BuildCommitVerification | null;
  title: string;
  available: boolean;
  unavailableReason: string | null;
  text: string | null;
  mime: string | null;
  previewDataUrl: string | null;
  record: Record<string, unknown> | null;
}

export const readDevelopmentEvidence = (request: DevelopmentEvidenceRequest) =>
  invokeCommand<DevelopmentEvidenceDetail>("development_lifecycle_evidence", { request });

export interface ScreenshotComparisonSelection {
  fixTaskId: string;
  fixLinkId: string;
  fixOperationId: string;
  originalDocumentRevision: number;
  originalVersion: number;
  originalVersionId: string;
  originalSnapshotSha256: string;
  originalAssetId: string;
  originalAssetSha256: string;
  evidenceId: string;
  evidenceSha256: string;
  evidenceSizeBytes: number;
  evidenceMime: string;
}
export interface ScreenshotComparisonRequest {
  workspaceProjectId: string;
  documentId: string;
  originalLinkId: string;
  offset?: number;
  limit?: number;
  selection?: ScreenshotComparisonSelection;
}
export interface ScreenshotComparisonCandidate {
  id: string;
  title: string;
  sha256: string;
  sizeBytes: number;
  mime: string;
  createdAt: string;
  createdBy: string;
  source: string;
  eligible: boolean;
  unavailableReason: string | null;
}
export interface ScreenshotComparisonRead {
  workspaceProjectId: string;
  documentId: string;
  originalLinkId: string;
  original: ScreenshotEvidenceReceipt;
  fix: { taskId: string; linkId: string; operationId: string };
  status: "candidates" | "verified_pair" | "unavailable";
  candidates: ScreenshotComparisonCandidate[];
  nextOffset: number | null;
  truncated: boolean;
  canAttachManual?: boolean;
  selection: ScreenshotComparisonSelection | null;
  before: AssetContent | null;
  after: AssetContent | null;
  identicalBytes: boolean | null;
  reason: string | null;
}

export const readScreenshotComparison = (request: ScreenshotComparisonRequest) =>
  invokeCommand<ScreenshotComparisonRead>("development_lifecycle_screenshot_comparison", { request });

export interface ManualRepairScreenshotRequest {
  original: ScreenshotEvidenceReceipt;
  fix: ScreenshotComparisonRead["fix"];
  fileName: string;
  base64: string;
}
export interface ManualRepairScreenshotResult {
  original: ScreenshotEvidenceReceipt;
  fix: ScreenshotComparisonRead["fix"];
  candidate: ScreenshotComparisonCandidate;
  reused: boolean;
}
export const attachRepairScreenshot = (request: ManualRepairScreenshotRequest) =>
  invokeCommand<ManualRepairScreenshotResult>("development_lifecycle_attach_repair_screenshot", { request });
