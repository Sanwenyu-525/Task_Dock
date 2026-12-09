import { creativeInvoke } from "../ipc";
import type { NovelSceneLink, NovelScenePlan, NovelScenePlanningSnapshot, SceneLinkDraft, ScenePlanDraft } from "./timelineScene";
export interface SavedScene extends NovelScenePlan { revision: number; links: NovelSceneLink[]; }
export interface SceneDeleteImpact {
  projectId: string; target: SavedScene; previewHash: string;
  impact: { scenesDeleted: number; sceneLinksRemoved: number; chaptersDeleted: number; presentationsDetached: number; arcNodesDetached: number; relationStagesDetached: number; threadHistoryDetached: number; reviewIssuesDetached: number; reviewRoundsTouched: number; findingsDetached: number; weakThreadLinksPreserved: number; weakFindingsPreserved: number; weakEvidencePreserved: number; weakRunsPreserved: number; objectResearchPreserved?: number };
}
export function novelScenePlanningSnapshot(projectId: string) {
  return creativeInvoke<NovelScenePlanningSnapshot>("novel_scene_planning_snapshot", { projectId });
}
export function novelSceneDeleteImpact(projectId: string, sceneDeleteId: string) {
  return creativeInvoke<SceneDeleteImpact>("novel_scene_planning_snapshot", { projectId, sceneDeleteId });
}
export function novelSceneSave(projectId: string, draft: ScenePlanDraft, id?: string | null, expectedRevision?: number, links?: SceneLinkDraft[], appendToChapter?: true) {
  return creativeInvoke<SavedScene>("novel_scene_save", {
    projectId, id: id ?? null, draft: appendToChapter ? { ...draft, appendToChapter } : draft,
    expectedRevision, ...(links !== undefined ? { links } : {}),
  });
}
export function novelSceneDelete(projectId: string, id: string, expectedRevision?: number, previewHash?: string) {
  return creativeInvoke<{ ok: true }>("novel_scene_delete", { projectId, id, expectedRevision, previewHash });
}
export function novelSceneReorder(projectId: string, chapterId: string, orderedIds: string[], expectedRevision?: number) {
  return creativeInvoke<NovelScenePlan[]>("novel_scene_reorder", { projectId, chapterId, orderedIds, expectedRevision });
}
export function novelSceneLinksSet(projectId: string, sceneId: string, links: SceneLinkDraft[], expectedRevision?: number) {
  return creativeInvoke<NovelSceneLink[]>("novel_scene_links_set", { projectId, sceneId, links, expectedRevision });
}
