import { useEffect, useMemo, useRef, useState } from "react";
import { eventTimeLabel, type NovelTimelineEvent } from "./timelineScene";
import { groupTimelineEventLinks, type TimelineSnapshot } from "./timelineData";
import { useCandidateSearch } from "./useTimelineCandidates";
import type {
  NovelChapterSummary,
  NovelCharacter,
  NovelWorldviewEntry,
} from "./types";
import type { NovelPlotline } from "./storyPlanning";
import {
  buildTimelineChapterOptions,
  type VolumeLabelSource,
} from "./chapterLabels";

export type TimelineViewMode = "timeline" | "lanes" | "list" | "calendar";
export interface TimelineLane {
  key: string;
  label: string;
  events: NovelTimelineEvent[];
}
export interface TimelineBoardData {
  projectId: string;
  snapshot: TimelineSnapshot;
  chapters: NovelChapterSummary[];
  chapterVolumes?: VolumeLabelSource[];
  characters: NovelCharacter[];
  worldviews: NovelWorldviewEntry[];
  plotlines: NovelPlotline[];
  selectedId: string | null;
  navigationRequestId?: string;
}
const EMPTY_FILTERS = {
  query: "",
  plotline: "",
  character: "",
  faction: "",
  location: "",
  precision: "",
  chapter: "",
};
export const TIMELINE_PAGE_SIZE = 50;

/** 只拥有看板的查询、筛选和页窗口；不修改事件或推断故事时间。 */
export function useTimelineBoard({
  projectId,
  snapshot,
  chapters,
  chapterVolumes = [],
  characters,
  worldviews,
  plotlines,
  selectedId,
  navigationRequestId,
}: TimelineBoardData) {
  const [view, setView] = useState<TimelineViewMode>("timeline");
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const boardRef = useRef<HTMLElement>(null);
  const [locateId, setLocateId] = useState<string | null>(null);
  const [calendarLocation, setCalendarLocation] = useState<{ id: string; sequence: number } | null>(null);
  const selectedCharacterName = useRef<{ id: string; name: string } | null>(
    null,
  );
  const selectedWorldviews = useRef(
    new Map<
      string,
      { name: string; kind: NovelWorldviewEntry["kind"] | null }
    >(),
  );
  const cacheProject = useRef(projectId);
  if (cacheProject.current !== projectId) {
    cacheProject.current = projectId;
    selectedCharacterName.current = null;
    selectedWorldviews.current.clear();
  }
  useEffect(() => {
    setFilters(EMPTY_FILTERS);
    setPage(0);
    setLocateId(null);
    setCalendarLocation(null);
  }, [projectId]);
  const characterSearch = useCandidateSearch(
    projectId,
    "character",
    null,
    filters.query,
    true,
    retry,
  );
  const worldviewSearch = useCandidateSearch(
    projectId,
    "worldview",
    null,
    filters.query,
    true,
    retry,
  );
  const keyword = filters.query.trim().toLowerCase();
  const filtersActive = Object.values(filters).some((value) => value.trim());
  const events = snapshot.events;
  const eventById = useMemo(
    () => new Map(events.map((event) => [event.id, event])),
    [events],
  );
  const linksByEvent = useMemo(
    () => groupTimelineEventLinks(snapshot.eventLinks),
    [snapshot.eventLinks],
  );
  const characterNames = useMemo(
    () =>
      new Map([
        ...(selectedCharacterName.current
          ? [
              [
                selectedCharacterName.current.id,
                selectedCharacterName.current.name,
              ] as const,
            ]
          : []),
        ...characters.map((item) => [item.id, item.name] as const),
        ...(characterSearch.status === "ready"
          ? characterSearch.rows.map((item) => [item.id, item.name] as const)
          : []),
      ]),
    [
      characters,
      characterSearch.status,
      characterSearch.rows,
      filters.character,
      projectId,
    ],
  );
  const worldviewNames = useMemo(
    () =>
      new Map<
        string,
        { name: string; kind: NovelWorldviewEntry["kind"] | null }
      >([
        ...selectedWorldviews.current,
        ...worldviews.map(
          (item) => [item.id, { name: item.name, kind: item.kind }] as const,
        ),
        ...(worldviewSearch.status === "ready"
          ? worldviewSearch.rows.map(
              (item) =>
                [item.id, { name: item.name, kind: item.kind }] as const,
            )
          : []),
      ]),
    [
      worldviews,
      worldviewSearch.status,
      worldviewSearch.rows,
      filters.location,
      filters.faction,
      projectId,
    ],
  );
  const plotlineNames = useMemo(
    () => new Map(plotlines.map((item) => [item.id, item.name])),
    [plotlines],
  );
  const chapterNames = useMemo(() => {
    return new Map(
      buildTimelineChapterOptions(chapters, chapterVolumes).map((item) => [
        item.id,
        item.label,
      ]),
    );
  }, [chapters, chapterVolumes]);
  const searchedCharacters = useMemo(
    () =>
      new Set(
        characterSearch.status === "ready"
          ? characterSearch.rows.map((row) => row.id)
          : [],
      ),
    [characterSearch.status, characterSearch.rows],
  );
  const searchedWorldviews = useMemo(
    () =>
      new Set(
        worldviewSearch.status === "ready"
          ? worldviewSearch.rows.map((row) => row.id)
          : [],
      ),
    [worldviewSearch.status, worldviewSearch.rows],
  );
  const presentationsByEvent = useMemo(() => {
    const map = new Map<string, typeof snapshot.presentations>();
    for (const row of snapshot.presentations) {
      const rows = map.get(row.eventId) ?? [];
      rows.push(row);
      map.set(row.eventId, rows);
    }
    return map;
  }, [snapshot.presentations]);
  const anchorTitle = (event: NovelTimelineEvent) =>
    event.relativeAnchorEventId
      ? (eventById.get(event.relativeAnchorEventId)?.title ?? null)
      : null;
  const linkNamesByEvent = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const [id, links] of linksByEvent) {
      const names = links.flatMap((link) => {
        const name =
          link.entityType === "character"
            ? characterNames.get(link.entityId)
            : link.entityType === "worldview"
              ? worldviewNames.get(link.entityId)?.name
              : link.entityType === "plotline"
                ? plotlineNames.get(link.entityId)
                : null;
        return name ? [name] : [];
      });
      map.set(id, [...new Set(names)]);
    }
    return map;
  }, [linksByEvent, characterNames, worldviewNames, plotlineNames]);
  const visibleEvents = useMemo(
    () =>
      events.filter((event) => {
        const links = linksByEvent.get(event.id) ?? [];
        const presentations = presentationsByEvent.get(event.id) ?? [];
        if (keyword) {
          const text = [
            event.title,
            event.summary,
            eventTimeLabel(
              event,
              event.relativeAnchorEventId
                ? eventById.get(event.relativeAnchorEventId)?.title
                : null,
            ),
            worldviewNames.get(event.locationId ?? "")?.name ?? "",
            ...(linkNamesByEvent.get(event.id) ?? []),
            ...presentations.map(
              (item) =>
                chapterNames.get(item.chapterId) ?? `章节 ${item.chapterId}`,
            ),
          ]
            .join(" ")
            .toLowerCase();
          // 服务端也支持别名 / 标签搜索，匹配到的实体 ID 与事件关联相交即可命中。
          const linkedMatch = links.some((link) =>
            link.entityType === "character"
              ? searchedCharacters.has(link.entityId)
              : link.entityType === "worldview" &&
                searchedWorldviews.has(link.entityId),
          );
          const locationMatch =
            event.locationId && searchedWorldviews.has(event.locationId);
          if (!text.includes(keyword) && !linkedMatch && !locationMatch)
            return false;
        }
        for (const [type, id] of [
          ["plotline", filters.plotline],
          ["character", filters.character],
          ["worldview", filters.faction],
        ] as const) {
          if (
            id &&
            !links.some(
              (link) => link.entityType === type && link.entityId === id,
            )
          )
            return false;
        }
        if (
          filters.location &&
          event.locationId !== filters.location &&
          !links.some(
            (link) =>
              link.entityType === "worldview" &&
              link.entityId === filters.location,
          )
        )
          return false;
        if (filters.precision && event.timePrecision !== filters.precision)
          return false;
        if (
          filters.chapter &&
          !presentations.some((item) => item.chapterId === filters.chapter)
        )
          return false;
        return true;
      }),
    [
      events,
      keyword,
      filters,
      linksByEvent,
      presentationsByEvent,
      eventById,
      worldviewNames,
      linkNamesByEvent,
      chapterNames,
      searchedCharacters,
      searchedWorldviews,
    ],
  );
  const pageCount = Math.max(
    1,
    Math.ceil(visibleEvents.length / TIMELINE_PAGE_SIZE),
  );
  const currentPage = Math.min(page, pageCount - 1);
  const pageEvents = useMemo(
    () =>
      visibleEvents.slice(
        currentPage * TIMELINE_PAGE_SIZE,
        (currentPage + 1) * TIMELINE_PAGE_SIZE,
      ),
    [visibleEvents, currentPage],
  );
  // 按本页事件一次分配泳道，不扫描每条泳道的所有事件与关联。
  const lanes = useMemo(() => {
    const map = new Map<string, TimelineLane>();
    for (const event of pageEvents) {
      const links = (linksByEvent.get(event.id) ?? []).filter(
        (link) =>
          link.entityType === "plotline" || link.entityType === "character",
      );
      const keys = links.length
        ? links.map((link) => ({
            key: `${link.entityType}:${link.entityId}`,
            label:
              link.entityType === "plotline"
                ? (plotlineNames.get(link.entityId) ??
                  `剧情线 ${link.entityId.slice(0, 8)}`)
                : (characterNames.get(link.entityId) ??
                  `人物 ${link.entityId.slice(0, 8)}`),
          }))
        : [{ key: "unassigned", label: "未关联剧情线 / 人物" }];
      for (const { key, label } of keys) {
        const lane = map.get(key) ?? { key, label, events: [] };
        lane.events.push(event);
        map.set(key, lane);
      }
    }
    return [...map.values()];
  }, [pageEvents, linksByEvent, plotlineNames, characterNames]);
  function updateFilter(name: keyof typeof EMPTY_FILTERS, value: string) {
    setCalendarLocation(null);
    if (name === "character")
      selectedCharacterName.current = value
        ? {
            id: value,
            name: characterNames.get(value) ?? `人物 ${value.slice(0, 8)}`,
          }
        : null;
    if (name === "location" || name === "faction") {
      const item = worldviewNames.get(value);
      if (item) selectedWorldviews.current.set(value, item);
    }
    setFilters((before) => ({ ...before, [name]: value }));
    setPage(0);
  }
  function clearFilters() {
    setCalendarLocation(null);
    setFilters(EMPTY_FILTERS);
    setPage(0);
  }
  function locateEvent(id: string) {
    clearFilters();
    setPage(
      Math.floor(
        events.findIndex((event) => event.id === id) / TIMELINE_PAGE_SIZE,
      ),
    );
    setLocateId(id);
    if (view === "calendar")
      setCalendarLocation({ id, sequence: (calendarLocation?.sequence ?? 0) + 1 });
  }
  useEffect(() => {
    if (!navigationRequestId) return;
    setFilters(EMPTY_FILTERS);
    const index = events.findIndex((event) => event.id === selectedId);
    setPage(index >= 0 ? Math.floor(index / TIMELINE_PAGE_SIZE) : 0);
    if (view === "calendar" && selectedId)
      setCalendarLocation((previous) => ({ id: selectedId, sequence: (previous?.sequence ?? 0) + 1 }));
  }, [navigationRequestId]);
  const locatedSelection = useRef<string | null>(null);
  useEffect(() => {
    if (
      !filtersActive &&
      selectedId &&
      locatedSelection.current !== selectedId
    ) {
      const index = events.findIndex((event) => event.id === selectedId);
      if (index >= 0) {
        setPage(Math.floor(index / TIMELINE_PAGE_SIZE));
        locatedSelection.current = selectedId;
      }
    }
  }, [selectedId, events, filtersActive]); // 选择时切页，普通翻页不追随旧选中项。
  useEffect(() => {
    if (!locateId) return;
    const target = [
      ...(boardRef.current?.querySelectorAll<HTMLElement>(
        "[data-timeline-board-event-id]",
      ) ?? []),
    ].find((element) => element.dataset.timelineBoardEventId === locateId);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest" });
    setLocateId(null);
  }, [locateId, currentPage, view]);
  const chapterOptions = [
    ...new Set(snapshot.presentations.map((item) => item.chapterId)),
  ].map((id) => ({
    value: id,
    label: chapterNames.get(id) ?? `章节 ${id.slice(0, 8)}（名称未加载）`,
  }));
  return {
    view,
    setView: (next: TimelineViewMode) => {
      if (view !== next) setCalendarLocation(null);
      setView(next);
    },
    filters,
    updateFilter,
    clearFilters,
    filtersActive,
    visibleEvents,
    pageEvents,
    lanes,
    anchorTitle,
    linkNamesByEvent,
    presentationsByEvent,
    characterNames,
    worldviewNames,
    chapterOptions,
    currentPage,
    pageCount,
    setPage,
    locateEvent,
    calendarLocation,
    boardRef,
    characterSearch,
    worldviewSearch,
    retrySearch: () => setRetry((value) => value + 1),
  };
}
