import { creativeInvoke } from "../ipc";
import type { NovelPlotline, PlotlineDraft } from "./storyPlanning";
import type { PlanningReferenceCounts, PlanningReferenceGroups } from "./planningReferenceImpact";

export interface PlotlineDeleteImpact {
  projectId: string;
  target: NovelPlotline & { revision: number };
  previewHash: string;
  currentReferences?: PlanningReferenceGroups;
  impact: PlanningReferenceCounts & { nodeLinksRemoved: number; weakThreadLinksPreserved: number; nodesDeleted: number; chaptersDeleted: number };
}
export function novelPlotlineSave(projectId: string, draft: PlotlineDraft, id?: string | null, expectedRevision?: number) {
  return creativeInvoke<NovelPlotline>("novel_plotline_save", { projectId, id: id ?? null, draft, expectedRevision });
}
export function novelPlotlineDeleteImpact(projectId: string, id: string) {
  return creativeInvoke<PlotlineDeleteImpact>("novel_story_planning_snapshot", { projectId, plotlineDeleteId: id });
}
export function novelPlotlineDelete(projectId: string, id: string, expectedRevision?: number, previewHash?: string) {
  return creativeInvoke<{ ok: true }>("novel_plotline_delete", { projectId, id, expectedRevision, previewHash });
}
export function novelPlotlineReorder(projectId: string, orderedIds: string[], expectedRevision?: number) {
  return creativeInvoke<NovelPlotline[]>("novel_plotline_reorder", { projectId, orderedIds, expectedRevision });
}
