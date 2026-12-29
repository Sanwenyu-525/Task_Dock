import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NovelChapterSummary } from "./types";
import { CHAPTER_POSITION_QUERY, matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";

const PAGE_SIZE = 100;
const EMPTY_ROWS: NovelChapterSummary[] = [];

function compareText(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }

type DirectoryVolume = { id: string; title: string; sortOrder: number; createdAt?: string };
function byOrder<T extends { sortOrder: number; createdAt?: string; id: string }>(a: T, b: T) {
  return a.sortOrder - b.sortOrder || compareText(a.createdAt ?? "", b.createdAt ?? "") || compareText(a.id, b.id);
}

/** 完整轻量目录的分组、搜索与展示窗口；不读取正文、不改变选章和保存状态。 */
export function useManuscriptDirectory<V extends DirectoryVolume>(
  projectId: string,
  volumes: V[],
  chapters: NovelChapterSummary[],
  selectedId: string | null,
  query: string,
  collapsedVolumes: Set<string>,
) {
  const sortedVolumes = useMemo(() => [...volumes].sort(byOrder), [volumes]);
  const buckets = useMemo(() => {
    const result = new Map<string | null, NovelChapterSummary[]>();
    for (const chapter of chapters) {
      const key = chapter.volumeId ?? null;
      const rows = result.get(key) ?? [];
      if (!result.has(key)) result.set(key, rows);
      rows.push(chapter);
    }
    for (const rows of result.values()) rows.sort(byOrder);
    return result;
  }, [chapters]);
  const chaptersOf = useCallback((id: string) => buckets.get(id) ?? EMPTY_ROWS, [buckets]);
  const unfiledChapters = buckets.get(null) ?? EMPTY_ROWS;
  const chapterIndexes = useMemo(() => {
    const result = new Map<string, number>();
    for (const rows of buckets.values()) rows.forEach((row, index) => result.set(row.id, index));
    return result;
  }, [buckets]);
  // 与现有目录一致：卷顺序、卷内顺序、未分卷；悬空卷引用不进入阅读导航。
  const orderedChapters = useMemo(() => [
    ...sortedVolumes.flatMap(volume => chaptersOf(volume.id)), ...unfiledChapters,
  ], [sortedVolumes, chaptersOf, unfiledChapters]);
  const bookIndexes = useMemo(() => new Map(orderedChapters.map((row, index) => [row.id, index])), [orderedChapters]);
  const orderedIndex = selectedId ? bookIndexes.get(selectedId) ?? -1 : -1;
  // 正文顶部的章节位置始终取自完整目录，不随目录筛选或本章查找变化。
  const chapterPosition = useMemo(() => {
    const item = orderedChapters[orderedIndex];
    const localIndex = item?.volumeId ? chapterIndexes.get(item.id) : undefined;
    return {
      volumeTitle: item?.volumeId ? volumes.find(row => row.id === item.volumeId)?.title || "未命名卷" : "",
      unfiled: item?.volumeId === null,
      volumeOrdinal: localIndex == null ? null : localIndex + 1,
      bookOrdinal: orderedIndex < 0 ? null : orderedIndex + 1,
    };
  }, [orderedChapters, orderedIndex, chapterIndexes, volumes]);
  const normalizedQuery = normalizeChapterSearch(query);
  const treeFiltering = normalizedQuery.length > 0;
  const groups = useMemo(() => {
    const all = sortedVolumes.map(volume => ({ volume: volume as V | null, rows: chaptersOf(volume.id) }));
    if (unfiledChapters.length) all.push({ volume: null, rows: unfiledChapters });
    if (!normalizedQuery) return all;
    const position = CHAPTER_POSITION_QUERY.exec(normalizedQuery);
    if (position) {
      const index = Number(position[2]) - 1;
      const target = orderedChapters[index];
      return all.flatMap(({ volume, rows }) => {
        const row = position[1] === "全书"
          ? (target && target.volumeId === (volume?.id ?? null) ? target : undefined)
          : (volume ? rows[index] : undefined);
        return row ? [{ volume, rows: [row] }] : [];
      });
    }
    return all.map(group => ({ ...group, rows: group.volume && matchesChapterSearch(group.volume.title, normalizedQuery)
      ? group.rows : group.rows.filter(row => matchesChapterSearch(row.title, normalizedQuery)) }))
      .filter(group => group.rows.length || (group.volume && matchesChapterSearch(group.volume.title, normalizedQuery)));
  }, [sortedVolumes, chaptersOf, unfiledChapters, normalizedQuery, orderedChapters]);
  // 卷头也占一个名额，避免大量空卷或折叠卷绕过 DOM 上限。
  const windows = useMemo(() => {
    let offset = 0;
    return groups.map(group => {
      const rows = !treeFiltering && collapsedVolumes.has(group.volume?.id ?? "none") ? EMPTY_ROWS : group.rows;
      const start = offset;
      offset += rows.length + 1;
      return { ...group, rows, start, end: offset };
    });
  }, [groups, treeFiltering, collapsedVolumes]);
  const pageCount = Math.max(1, Math.ceil((windows.at(-1)?.end ?? 0) / PAGE_SIZE));
  const [requestedPage, setPage] = useState(0);
  const appliedSelection = useRef<{ projectId: string; selectedId: string; position: number } | null>(null);
  const page = Math.min(requestedPage, pageCount - 1);
  // A removed last page also invalidates the stored request, not just its
  // current display. Otherwise adding chapters later resurrects that page.
  useEffect(() => { setPage(previous => Math.min(previous, pageCount - 1)); }, [pageCount]);
  const selectedPage = useMemo(() => {
    for (const group of windows) {
      const index = group.rows.findIndex(row => row.id === selectedId);
      if (index >= 0) return Math.floor((group.start + index + 1) / PAGE_SIZE);
    }
    return null;
  }, [windows, selectedId]);
  const previousSearch = useRef({ projectId, query: normalizedQuery });
  // 输入查询从匹配首屏开始；清空查询时回到正在写的章节，不改变选章。
  useEffect(() => {
    const previous = previousSearch.current;
    previousSearch.current = { projectId, query: normalizedQuery };
    if (previous.projectId === projectId && previous.query === normalizedQuery) return;
    const cleared = previous.projectId === projectId && previous.query.length > 0 && !normalizedQuery;
    setPage(cleared ? selectedPage ?? 0 : 0);
  }, [projectId, normalizedQuery, selectedPage]);
  useEffect(() => {
    const position = orderedChapters.findIndex(row => row.id === selectedId);
    if (!selectedId || (appliedSelection.current?.projectId === projectId && appliedSelection.current.selectedId === selectedId
      && appliedSelection.current.position === position)) return;
    if (selectedPage !== null) {
      setPage(selectedPage);
      appliedSelection.current = { projectId, selectedId, position };
    }
    // 只有选章时才跟随；手动翻目录页、筛选和折叠都不把用户拉回当前章。
  }, [projectId, selectedId, selectedPage, orderedChapters]);
  const pageGroups = windows.filter(group => group.end > page * PAGE_SIZE && group.start < (page + 1) * PAGE_SIZE)
    .map(group => ({ volume: group.volume, rows: group.rows.slice(
      Math.max(0, page * PAGE_SIZE - group.start - 1),
      Math.max(0, (page + 1) * PAGE_SIZE - group.start - 1),
    ) }));
  return {
    sortedVolumes, chaptersOf, unfiledChapters, chapterIndexes, orderedChapters, bookIndexes, orderedIndex, chapterPosition,
    treeFiltering, treeNoResults: treeFiltering && !groups.length,
    currentTreeTitle: chapters.find(row => row.id === selectedId)?.title ?? null,
    currentTreeHidden: treeFiltering && selectedId !== null && !groups.some(group => group.rows.some(row => row.id === selectedId)),
    pageGroups, page, pageCount, selectedPage, setPage,
  };
}
