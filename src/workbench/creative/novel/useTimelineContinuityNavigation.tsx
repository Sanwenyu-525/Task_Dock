import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../types";
import type { TimelineSnapshot } from "./timelineData";
import type { NovelEventPresentation } from "./timelineScene";
import { novelTimelineSnapshot } from "./ipc";
import { errorText } from "./shared";
import type { useTimelineEditor } from "./useTimelineEditor";
import { useContinuityObjectNavigation } from "./useContinuityObjectNavigation";

type TimelineTarget = Extract<CreativeNavigationTarget, { moduleId: "timeline" }>;
export type TimelineContinuityLocation = { requestId: string; target: TimelineTarget } | null;
export type TimelineDetailTab = "fields" | "relations" | "links" | "presentations";

/** 只按当前快照的稳定 ID 解析归属；缺失端点不退回首条或同名事件。 */
export function timelineTargetEventId(target: TimelineTarget, snapshot: TimelineSnapshot, projectId: string): string | null {
  const events = new Set(snapshot.events.filter((event) => event.projectId === projectId).map((event) => event.id));
  if (target.presentationId !== undefined) {
    const row = snapshot.presentations.find((presentation) => presentation.id === target.presentationId && presentation.projectId === projectId);
    return row && events.has(row.eventId) && (target.eventId === undefined || target.eventId === row.eventId) ? row.eventId : null;
  }
  if (target.eventId) {
    const origin = target.returnTo;
    if (target.characterLinkId !== undefined && (origin?.moduleId !== "characters" || !snapshot.eventLinks.some(link =>
      link.id === target.characterLinkId && link.projectId === projectId && link.eventId === target.eventId
      && link.entityType === "character" && link.entityId === origin.characterId))) return null;
    return events.has(target.eventId) ? target.eventId : null;
  }
  if (target.relationId) {
    const relation = snapshot.relations.find((row) => row.id === target.relationId && row.projectId === projectId);
    if (!relation) return null;
    return events.has(relation.fromEventId) ? relation.fromEventId : events.has(relation.toEventId) ? relation.toEventId : null;
  }
  return null;
}

export function useTimelineContinuityNavigation(props: CreativeModuleProps, data: { loaded: boolean; loading: boolean; loadError: string | null }, editor: ReturnType<typeof useTimelineEditor>) {
  return useContinuityObjectNavigation({
    ...props,
    moduleId: "timeline",
    ready: data.loaded && !data.loading && !data.loadError,
    blocked: editor.navigationLocked || editor.conflict || editor.creating,
    selectedId: editor.selectedId,
    locate: (target) => {
      const id = timelineTargetEventId(target, editor.snapshot, props.projectId);
      if (id) editor.selectEvent(id);
      return id;
    },
  });
}

export function usePresentationChapterNavigation({ projectId, eventId, location, blocked, navigateTo, onNotice, refresh }: {
  projectId: string; eventId?: string; location: TimelineContinuityLocation; blocked: boolean; refresh: () => Promise<void>;
} & Pick<CreativeModuleProps, "navigateTo" | "onNotice">) {
  const [openingId, setOpeningId] = useState<string | null>(null);
  const generation = useRef(0);
  useLayoutEffect(() => {
    setOpeningId(null);
    return () => { generation.current++; };
  }, [projectId, eventId, location?.requestId, blocked]);

  async function openChapter(row: NovelEventPresentation) {
    if (!navigateTo || blocked || openingId || row.projectId !== projectId || row.eventId !== eventId) return;
    const request = ++generation.current;
    setOpeningId(row.id);
    try {
      // 外部修改可能尚未通知页面。核对点击时看到的归属，避免旧行打开另一章。
      const latest = await novelTimelineSnapshot(projectId);
      if (generation.current !== request) return;
      const origin = location?.target.returnTo;
      const target = { moduleId: "timeline" as const, eventId: row.eventId, presentationId: row.id,
        ...(origin && { returnTo: origin }) };
      if (!latest || !timelineTargetEventId(target, latest, projectId)
        || !latest.presentations.some(current => current.id === row.id && current.chapterId === row.chapterId && current.projectId === projectId)) {
        onNotice("info", "这条呈现已删除或归属已变化，请核对刷新后的记录。");
        await refresh();
        return;
      }
      navigateTo({ moduleId: "manuscript", chapterId: row.chapterId, returnTo: target });
    } catch (error) {
      if (generation.current === request) onNotice("error", `暂时无法核对呈现所属章节：${errorText(error)}`);
    } finally {
      if (generation.current === request) setOpeningId(null);
    }
  }
  return { openingId, openChapter: navigateTo ? openChapter : undefined };
}

export function useTimelineContinuityDetail(location: TimelineContinuityLocation, tab: TimelineDetailTab, setTab: (tab: TimelineDetailTab) => void) {
  const detailRef = useRef<HTMLElement>(null);
  const focusedRequest = useRef<string | null>(null);
  const targetTab = location?.target.relationId ? "relations" : location?.target.presentationId ? "presentations" : "fields";
  useEffect(() => {
    if (location) setTab(targetTab);
  }, [location?.requestId, setTab, targetTab]);
  useEffect(() => {
    if (!location || tab !== targetTab || targetTab !== "fields" || focusedRequest.current === location.requestId) return;
    const title = detailRef.current?.querySelector<HTMLElement>("h2");
    if (title) {
      title.focus();
      title.scrollIntoView?.({ block: "nearest" });
      focusedRequest.current = location.requestId;
    }
  }, [location, tab, targetTab]);
  return detailRef;
}

export function TimelineContinuityReturn({ origin, navigateTo, blocked }: {
  origin: TimelineTarget["returnTo"]; navigateTo: CreativeModuleProps["navigateTo"]; blocked: boolean;
}) {
  if (!origin || !navigateTo) return null;
  return <div className="novel-form-actions">
    <button type="button" className="novel-btn-ghost" disabled={blocked} onClick={() => navigateTo(origin)}>
      {origin.moduleId === "characters" ? "返回人物档案" : "返回连续性发现"}
    </button>
  </div>;
}
