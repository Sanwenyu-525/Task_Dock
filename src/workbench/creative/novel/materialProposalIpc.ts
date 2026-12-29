import { creativeInvoke } from "../ipc";

export type ProposalKind = "event" | "person_state" | "foreshadow";
export type ProposalDecision = "accepted_proposal" | "dismissed";
export interface AnalysisSource {
  projectId: string; chapterId: string; revisionId: string; revisionNo: number; contentSha256: string;
}
export type CatalogTarget = { kind: ProposalKind; id: string; label: string; status: string; revision: number; updatedAt: string };
export interface AnalysisPackage {
  schemaVersion: 1; packageId: string; source: AnalysisSource; body: string;
  targets: CatalogTarget[]; catalogComplete: boolean; providerStatus: "ai_unavailable";
}
export type TargetBinding = { mode: "unbound" } | { mode: "existing"; targetId: string; expectedRevision: number; expectedUpdatedAt: string };
export interface ReturnedProposal {
  kind: ProposalKind; target: TargetBinding; title: string; explanation: string;
  byteStart: number; byteEnd: number; quote: string;
}
export interface AnalysisReturn {
  schemaVersion: 1; packageId: string; source: AnalysisSource; proposals: ReturnedProposal[];
}
export interface ValidatedProposal {
  id: string; proposal: ReturnedProposal; provenance: "external_import_unverified";
}
export interface MaterialProposalImport {
  seq: number; id: string; source: AnalysisSource; packageId: string; payloadSha256: string;
  receivedAt: string; candidates: ValidatedProposal[]; stale: boolean;
}
export interface MaterialProposalReview {
  id: string; importId: string; projectId: string; chapterId: string; candidateId: string;
  decision: ProposalDecision; reason: string; createdAt: string;
}
export interface MaterialProposalHistoryItem {
  imported: MaterialProposalImport; reviews: MaterialProposalReview[];
}
export interface MaterialProposalHistory {
  items: MaterialProposalHistoryItem[]; nextBeforeSeq: number | null;
}
export interface ImportInput {
  projectId: string; chapterId: string; revisionId: string; operationId: string; rawJson: string;
}
export interface ReviewInput {
  projectId: string; chapterId: string; importId: string; candidateId: string;
  operationId: string; decision: ProposalDecision; reason: string;
}
export function materialProposalPackage(projectId: string, chapterId: string, revisionId: string) {
  return creativeInvoke<AnalysisPackage>("novel_material_proposal_package", { projectId, chapterId, revisionId });
}
export function materialProposalImport(input: ImportInput) {
  return creativeInvoke<MaterialProposalImport>("novel_material_proposal_import", { ...input });
}
export function materialProposalReview(input: ReviewInput) {
  return creativeInvoke<MaterialProposalReview>("novel_material_proposal_review", { ...input });
}
export function materialProposalHistory(projectId: string, chapterId: string, beforeSeq: number | null = null) {
  return creativeInvoke<MaterialProposalHistory>("novel_material_proposal_history", { projectId, chapterId, beforeSeq });
}
