import { useEffect, useRef } from "react";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../types";
import type { TimelineSnapshot } from "./timelineData";
import type { useTimelineEditor } from "./useTimelineEditor";
import { useContinuityObjectNavigation } from "./useContinuityObjectNavigation";

type TimelineTarget = Extract<CreativeNavigationTarget, { moduleId: "timeline" }>;
export type TimelineContinuityLocation = { requestId: string; target: TimelineTarget } | null;
export type TimelineDetailTab = "fields" | "relations" | "links" | "presentations";

/** 只按当前快照的稳定 ID 解析归属；缺失端点不退回首条或同名事件。 */
export function timelineTargetEventId(target: TimelineTarget, snapshot: TimelineSnapshot, projectId: string): string | null {
  const events = new Set(snapshot.events.filter((event) => event.projectId === projectId).map((event) => event.id));
  if (target.eventId) return events.has(target.eventId) ? target.eventId : null;
  if (target.relationId) {
    const relation = snapshot.relations.find((row) => row.id === target.relationId && row.projectId === projectId);
    if (!relation) return null;
    return events.has(relation.fromEventId) ? relation.fromEventId : events.has(relation.toEventId) ? relation.toEventId : null;
  }
  const presentation = snapshot.presentations.find((row) => row.id === target.presentationId && row.projectId === projectId);
  return presentation && events.has(presentation.eventId) ? presentation.eventId : null;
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

export function TimelineContinuityReturn({ onReturn, blocked }: { onReturn?: () => void; blocked: boolean }) {
  if (!onReturn) return null;
  return <div className="novel-form-actions">
    <button type="button" className="novel-btn-ghost" disabled={blocked} onClick={onReturn}>返回连续性发现</button>
  </div>;
}
