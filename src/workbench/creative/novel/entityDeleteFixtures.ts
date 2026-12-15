import type { EntityDeletePreview } from "./entityIpc";

/** 删除契约测试使用完整服务端影响字段，避免部分 mock 放过不完整预览。 */
export function entityDeletePreview(projectId = "p1", id = "ca", name = "林雷", kind: "character" | "worldview" = "character", revision = 1): EntityDeletePreview {
  return { projectId, target: { id, projectId, name, revision }, previewHash: "preview-original", impact: {
    charactersDeleted: kind === "character" ? 1 : 0, worldviewsDeleted: kind === "worldview" ? 1 : 0,
    relationsDeleted: 0, arcsDeleted: 0, arcNodesDeleted: 0, relationStagesDeleted: 0, entityRefsDeleted: 0,
    timelineLinksRemoved: 0, sceneLinksRemoved: 0, scenePovDetached: 0, sceneLocationsDetached: 0,
    eventLocationsDetached: 0, factionMembersDetached: 0, weakThreadLinksPreserved: 0, weakContinuityEvidencePreserved: 0,
    chaptersDeleted: 0, manuscriptsDeleted: 0,
  } };
}
