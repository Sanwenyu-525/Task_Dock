import { creativeInvoke } from "../ipc";

export interface EntityDeleteConfirmation {
  expectedRevision: number;
  previewHash: string;
}
export interface EntityDeletePreview {
  projectId: string;
  target: { id: string; projectId: string; name: string; revision: number };
  impact: Record<string, number>;
  previewHash: string;
}
export function novelEntityDeleteImpact(projectId: string, entityType: "character" | "worldview", id: string) {
  return creativeInvoke<EntityDeletePreview>(entityType === "character" ? "novel_character_get" : "novel_worldview_get", { projectId, id, deletePreview: true });
}
/** 删除确认必须绑定当前项目、对象和完整预览；缺版本的历史响应不能用于写入。 */
export function validEntityDeletePreview(value: EntityDeletePreview, projectId: string, id: string): boolean {
  return value?.projectId === projectId && value.target?.projectId === projectId && value.target.id === id
    && Number.isSafeInteger(value.target.revision) && value.target.revision >= 0
    && typeof value.previewHash === "string" && value.previewHash.length > 0
    && value.impact != null && typeof value.impact === "object" && !Array.isArray(value.impact)
    && ["charactersDeleted", "worldviewsDeleted", "relationsDeleted", "arcsDeleted", "arcNodesDeleted",
      "relationStagesDeleted", "entityRefsDeleted", "timelineLinksRemoved", "sceneLinksRemoved", "scenePovDetached",
      "sceneLocationsDetached", "eventLocationsDetached", "factionMembersDetached", "weakThreadLinksPreserved", "weakContinuityEvidencePreserved",
      "chaptersDeleted", "manuscriptsDeleted"]
      .every((key) => Number.isSafeInteger(value.impact[key]) && value.impact[key] >= 0)
    && value.impact.chaptersDeleted === 0 && value.impact.manuscriptsDeleted === 0
    && Object.values(value.impact).every((n) => Number.isSafeInteger(n) && n >= 0);
}
