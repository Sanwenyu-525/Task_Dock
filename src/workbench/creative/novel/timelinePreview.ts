import type { TimelineDeleteImpact, TimelineResourceGroup } from "./timelineIpc";
const operations = { "timeline-event": "novel.timeline_event", "timeline-relation": "novel.timeline_relation", "event-presentation": "novel.event_presentation" };

class TimelinePreviewVersionError extends Error {}

export function isTimelineVersionConflict(error: unknown, message: string) {
  return error instanceof TimelinePreviewVersionError
    || message === "时间线事件、关系、呈现或关联已变化，请重新读取后确认"
    || message === "时间线、关联或引用已变化，请重新预览并确认";
}

export function requireTimelinePreview(preview: TimelineDeleteImpact, projectId: string, group: TimelineResourceGroup, id: string, revision: number) {
  const requiredCounts = ["eventsDeleted", "relationsDeleted", "presentationsDeleted", "eventLinksRemoved", "arcNodesDetached",
    "relationStagesDetached", "threadHistoryDetached", "arcParentsTouched", "relationParentsTouched", "threadsTouched",
    "weakSceneLinksPreserved", "weakThreadLinksPreserved", "chaptersDeleted"] as const;
  const preserved = preview?.impact?.objectResearchPreserved ?? 0;
  if (!preview || preview.projectId !== projectId || preview.kind !== operations[group] || preview.target?.id !== id ||
    !Number.isSafeInteger(preview.target.revision) || !Number.isSafeInteger(revision) || typeof preview.previewHash !== "string" ||
    !preview.previewHash || !Array.isArray(preview.blockedByAnchors) || !preview.impact ||
    requiredCounts.some(key => !Number.isSafeInteger(preview.impact[key]) || preview.impact[key] < 0) ||
    !Number.isSafeInteger(preserved) || preserved < 0) {
    throw new Error("未取得当前版本的完整删除预览，请重新读取后再确认");
  }
  if (preview.target.revision !== revision) throw new TimelinePreviewVersionError("时间线已变化，请重新预览并确认");
  if (preview.blockedByAnchors.length) throw new Error(`仍有 ${preview.blockedByAnchors.length} 个事件以它为相对锚点，请先调整锚点后再删除`);
}
