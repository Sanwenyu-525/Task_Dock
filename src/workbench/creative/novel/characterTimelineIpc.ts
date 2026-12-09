import { creativeInvoke } from "../ipc";
import { EVENT_STATUSES, TIME_KINDS, TIME_PRECISIONS, type NovelTimelineEvent } from "./timelineScene";

export const CHARACTER_EVENT_PAGE_SIZE = 25;

export interface CharacterTimelinePage {
  characterId: string;
  events: Array<{ event: NovelTimelineEvent; linkId: string; role: string; note: string; anchorTitle: string | null }>;
  total: number;
}

/** 老宿主可能忽略人物参数并返回全书事件；核对回显、项目和分页后才允许展示。 */
export async function readCharacterTimelinePage(projectId: string, characterId: string, offset: number) {
  const page = await creativeInvoke<CharacterTimelinePage>("novel_timeline_snapshot", { projectId, characterId, offset });
  if (page?.characterId !== characterId) throw new Error("未能核对人物，请确认桌面端支持按人物读取事件后重试。");
  if (!Number.isSafeInteger(page.total) || page.total < 0 || !Array.isArray(page.events)
    || page.events.length !== Math.min(CHARACTER_EVENT_PAGE_SIZE, Math.max(0, page.total - offset))) {
    throw new Error("人物参与事件分页返回不完整，请重试。");
  }
  const eventIds = new Set<string>();
  const linkIds = new Set<string>();
  for (const row of page.events) {
    const event = row?.event;
    if (!event || event.projectId !== projectId || typeof event.id !== "string" || !event.id.trim() || eventIds.has(event.id)
      || typeof row.linkId !== "string" || !row.linkId.trim() || linkIds.has(row.linkId) || typeof row.role !== "string" || typeof row.note !== "string"
      || typeof event.title !== "string" || typeof event.summary !== "string"
      || !TIME_KINDS.includes(event.timeKind) || !TIME_PRECISIONS.includes(event.timePrecision) || !EVENT_STATUSES.includes(event.status)
      || typeof event.startValue !== "string" || typeof event.endValue !== "string" || typeof event.relativeOffset !== "string"
      || (event.relativeAnchorEventId !== null && typeof event.relativeAnchorEventId !== "string")
      || (row.anchorTitle !== null && typeof row.anchorTitle !== "string")) {
      throw new Error("人物参与事件记录无法核对，请重试。");
    }
    eventIds.add(event.id);
    linkIds.add(row.linkId);
  }
  return page;
}
