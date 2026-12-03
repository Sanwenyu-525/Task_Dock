import type { TimelineDeleteImpact, TimelineResourceGroup } from "./timelineIpc";
const operations = { "timeline-event": "novel.timeline_event", "timeline-relation": "novel.timeline_relation", "event-presentation": "novel.event_presentation" };
export function requireTimelinePreview(preview: TimelineDeleteImpact, projectId: string, group: TimelineResourceGroup, id: string, revision: number) {
  if (!preview || preview.projectId !== projectId || preview.kind !== operations[group] || preview.target?.id !== id || preview.target.revision !== revision || !Number.isSafeInteger(revision) || typeof preview.previewHash !== "string" || !preview.previewHash || !Array.isArray(preview.blockedByAnchors) || !preview.impact || ["eventsDeleted", "relationsDeleted", "presentationsDeleted", "eventLinksRemoved", "arcNodesDetached", "relationStagesDetached", "threadHistoryDetached", "arcParentsTouched", "relationParentsTouched", "threadsTouched", "weakSceneLinksPreserved", "weakThreadLinksPreserved", "chaptersDeleted"].some((key) => !Number.isSafeInteger(preview.impact[key as keyof typeof preview.impact]) || preview.impact[key as keyof typeof preview.impact] < 0)) {
    throw new Error("未取得当前版本的完整删除预览，请重新读取后再确认");
  }
  if (preview.blockedByAnchors.length) throw new Error(`仍有 ${preview.blockedByAnchors.length} 个事件以它为相对锚点，请先调整锚点后再删除`);
}
