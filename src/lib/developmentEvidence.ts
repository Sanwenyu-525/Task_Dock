import { invokeCommand } from "./errors";

/** IDs identify source records, never filesystem paths. Build IDs are dws_task_links.id. */
export interface DevelopmentEvidenceRequest {
  workspaceProjectId: string;
  kind: string;
  id: string;
}

export interface DevelopmentEvidenceDetail extends DevelopmentEvidenceRequest {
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
