import { creativeInvoke } from "../ipc";
import type { ContinuityScope, ContinuityStatus, NovelContinuityObservationPage, NovelContinuityRunResult, NovelContinuitySnapshot } from "./continuity";
export function novelContinuitySnapshot(projectId: string) {
  return creativeInvoke<NovelContinuitySnapshot>("novel_continuity_snapshot", { projectId });
}

export function novelContinuityObservationsList({ projectId, findingId, limit = 20, offset = 0 }: {
  projectId: string; findingId: string; limit?: number; offset?: number;
}) {
  return creativeInvoke<NovelContinuityObservationPage>("novel_continuity_observations_list", { projectId, findingId, limit, offset });
}

export type ContinuityFindingDeletePreview = {
  projectId: string;
  target: { id: string; revision: number; title: string };
  canDelete: boolean;
  previewHash: string;
  impact: { evidenceDeleted: number; historyEntriesDeleted: number };
};

export function novelContinuityFindingDeletePreview(projectId: string, findingId: string) {
  return creativeInvoke<ContinuityFindingDeletePreview>("novel_continuity_snapshot", { projectId, deleteFindingId: findingId });
}
export function novelContinuityRun(projectId: string, scopeKind: ContinuityScope, scopeId: string | null, ruleIds: string[], expectedRevision?: number) {
  return creativeInvoke<NovelContinuityRunResult>("novel_continuity_run", { projectId, scopeKind, scopeId, ruleIds, expectedRevision });
}
export function novelContinuityFindingUpdate(projectId: string, findingId: string, status: ContinuityStatus, reason: string, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_continuity_finding_update", { projectId, findingId, status, reason, expectedRevision });
}
export function novelContinuityFindingDelete(projectId: string, findingId: string, expectedRevision: number, previewHash: string) {
  return creativeInvoke<{ ok: true }>("novel_continuity_finding_delete", { projectId, findingId, expectedRevision, previewHash });
}
