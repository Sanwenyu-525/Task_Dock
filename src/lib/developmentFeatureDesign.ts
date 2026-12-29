import type { VisualKind } from "./collab";
import { invokeCommand } from "./errors";

export type FeatureDesignKind = Extract<VisualKind, "prototype" | "flowchart" | "architecture" | "dataflow">;

export interface FeatureDesignScope {
  workspaceProjectId: string;
  planningProjectId: string;
  featureId: string;
}

export interface FeatureDesignDocument {
  id: string;
  planningProjectId: string;
  planningProjectName: string;
  title: string;
  description: string;
  kind: VisualKind;
  status: string;
  version: number;
  revision: number;
  readOnly: boolean;
  linkId: string | null;
}

export interface FeatureDesignPage {
  reviewState?: DesignReviewPage["state"];
  items: FeatureDesignDocument[];
  total: number;
  page: number;
  pageSize: number;
  truncated: boolean;
}

export interface FeatureDesignQuery extends FeatureDesignScope {
  mode: "linked" | "candidates";
  documentId?: string;
  query?: string;
  page?: number;
  pageSize?: number;
}

export interface FeatureDesignWrite extends FeatureDesignScope {
  expectedFeatureRevision: number;
  operationId: string;
  action:
    | { kind: "create"; documentKind: FeatureDesignKind; title: string; description?: string }
    | { kind: "link"; documentId: string; documentPlanningProjectId: string; expectedDocumentRevision: number };
}

export interface FeatureDesignReceipt extends FeatureDesignScope {
  relation: "illustrates";
  linkId: string;
  document: FeatureDesignDocument;
  replayed: boolean;
}

export const queryFeatureDesigns = (request: FeatureDesignQuery) =>
  invokeCommand<FeatureDesignPage>("development_lifecycle_feature_designs", { request });

export const writeFeatureDesign = (request: FeatureDesignWrite) =>
  invokeCommand<FeatureDesignReceipt>("development_lifecycle_feature_design_write", { request });

export interface ReviewMaterial {
  documentId: string; linkId: string; planId: string; title: string; kind: string;
  status: string; version: number; revision: number;
}
interface ReviewSubject { title: string; description: string; criteria: string }
export interface DesignReviewRecord {
  featureId: string; planningProjectId: string; sequence: number; actor: string; at: string;
  state: "pending" | "approved" | "changes_requested"; scopeVersion: string;
  solution: string; note: string; documents: ReviewMaterial[]; subject: ReviewSubject;
}
export interface DesignReviewPage {
  state: DesignReviewRecord["state"] | "optional" | "unsubmitted" | "stale";
  scopeVersion: string; sequence: number; documents: ReviewMaterial[]; subject: ReviewSubject;
  readOnly: boolean; history: DesignReviewRecord[]; truncated: boolean;
}
export const queryDesignReview = (scope: FeatureDesignScope) =>
  invokeCommand<DesignReviewPage>("development_design_review", { scope });
export const writeDesignReview = (request: {
  scope: FeatureDesignScope; operationId: string; expectedSequence: number; scopeVersion: string;
  action: "submit" | "approve" | "reject"; solution: string; note: string;
}) => invokeCommand<DesignReviewRecord>("development_design_review_write", { request });
