import { creativeInvoke } from "../ipc";
import type { ContinuityScope, ContinuityStatus, NovelContinuityRunResult, NovelContinuitySnapshot } from "./continuity";
export function novelContinuitySnapshot(projectId: string) {
  return creativeInvoke<NovelContinuitySnapshot>("novel_continuity_snapshot", { projectId });
}
export function novelContinuityRun(projectId: string, scopeKind: ContinuityScope, scopeId: string | null, ruleIds: string[], expectedRevision?: number) {
  return creativeInvoke<NovelContinuityRunResult>("novel_continuity_run", { projectId, scopeKind, scopeId, ruleIds, expectedRevision });
}
export function novelContinuityFindingUpdate(projectId: string, findingId: string, status: ContinuityStatus, reason: string, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_continuity_finding_update", { projectId, findingId, status, reason, expectedRevision });
}
export function novelContinuityFindingDelete(projectId: string, findingId: string, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_continuity_finding_delete", { projectId, findingId, expectedRevision });
}
