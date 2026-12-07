import { invokeCommand } from "../../../../lib/errors";

export interface ReleaseScopeItem {
  objectId: string;
  objectName: string;
  required: boolean;
  objectRevision: number;
  designVersionId: string | null;
  designContentHash: string | null;
  decisionId: string | null;
  runIds: string[];
}

export interface ReleaseScope {
  id: string;
  projectId: string;
  iteration: number;
  revision: number;
  releaseVersion: string;
  buildId: string;
  buildFingerprint: string;
  items: ReleaseScopeItem[];
  createdAt: string;
  createdBy: string;
}

export interface ReleaseScopeGate {
  scopeId: string;
  scopeRevision: number;
  ready: boolean;
  reasons: string[];
  items: { objectId: string; required: boolean; valid: boolean; reasons: string[] }[];
  scope: ReleaseScope;
}

export function listReleaseScopes(projectId: string) {
  return invokeCommand<ReleaseScope[]>("game_release_scope_list", { projectId });
}

export function getReleaseScope(projectId: string, scopeId: string, revision?: number) {
  return invokeCommand<ReleaseScope>("game_release_scope_get", { projectId, scopeId, revision });
}

export function checkReleaseScope(projectId: string, scopeId: string, revision: number) {
  return invokeCommand<ReleaseScopeGate>("game_release_scope_check", { projectId, scopeId, revision });
}

export function saveReleaseScope(input: {
  projectId: string;
  scopeId?: string;
  expectedRevision?: number;
  expectedIteration: number;
  releaseVersion: string;
  buildId: string;
  items: { objectId: string; required: boolean; decisionId?: string }[];
}) {
  return invokeCommand<ReleaseScope>("game_release_scope_save", { input });
}
