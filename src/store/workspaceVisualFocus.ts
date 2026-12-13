export interface VisualSourceFeature {
  workspaceProjectId: string;
  planningProjectId: string;
  featureId: string;
}

export interface WorkspaceVisualTarget {
  workspaceProjectId: string;
  documentId: string;
  sourceFeature?: VisualSourceFeature;
}
