import type { VisualKind } from "./collab";
import { invokeCommand } from "./errors";

export type FeatureDesignKind = Extract<VisualKind, "prototype" | "flowchart" | "architecture" | "dataflow">;

interface FeatureDesignScope {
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
