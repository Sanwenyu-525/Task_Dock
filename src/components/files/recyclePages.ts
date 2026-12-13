//! 回收站分页缓存与查询层：查询构造、按页补拉、缓存窗口与可见行换算。
//!
//! 统计只在首页/刷新时取（翻页不触发全表聚合）；缓存窗口按「距当前 offset 近者优先」保留
//! \`MAX_CACHED_PAGES\` 页，页面淘汰不丢选择（选择由 ID 集合与元数据快照承载）。分页重建时
//! 通过 \`resetRef\` 让调用方清掉选择、详情、右键与滚动位置，缓存层不直接依赖这些状态。

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import type { RecycleItem, RecyclePage, RecycleQuery, RecycleStats } from "../../lib/bridge";
import { recycleList, recycleStats } from "../../lib/bridge";
import { MAX_CACHED_PAGES, PAGE_SIZE, ROW_H, type KindKey, type SortKey } from "./recycleMeta";

export interface RecyclePagesOptions {
  search: string;
  kind: KindKey;
  volume: string;
  sort: SortKey;
  dir: "asc" | "desc";
  sizeFilter: "all" | "100mb" | "1gb";
  ageFilter: "all" | "7d" | "30d" | "1y";
  scrollTop: number;
  viewportH: number;
  /** 重建分页缓存时清理由页面持有的选择/详情/右键/滚动状态。 */
  resetRef: MutableRefObject<() => void>;
}

export interface RecyclePagesApi {
  stats: RecycleStats | null;
  setStats: (value: RecycleStats | null) => void;
  statsFailed: boolean;
  setStatsFailed: (value: boolean) => void;
  indexRevisionRef: MutableRefObject<number>;
  pages: Record<number, RecycleItem[]>;
  total: number;
  loading: boolean;
  firstLoaded: boolean;
  setFirstLoaded: Dispatch<SetStateAction<boolean>>;
  loadError: string | null;
  setLoadError: Dispatch<SetStateAction<string | null>>;
  queryMs: number | null;
  query: RecycleQuery;
  reloadList: (q: RecycleQuery) => void;
  reloadIndex: (q: RecycleQuery) => void;
  /** 当前可见区域所在分页的起始 offset（整页全选的锚点）。 */
  visiblePageStart: number;
  visibleRows: Array<{ item: RecycleItem; index: number }>;
  findCachedItem: (id: string) => RecycleItem | null;
}

export function useRecyclePages({
  search,
  kind,
  volume,
  sort,
  dir,
  sizeFilter,
  ageFilter,
  scrollTop,
  viewportH,
  resetRef,
}: RecyclePagesOptions): RecyclePagesApi {
  const [stats, setStats] = useState<RecycleStats | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  const indexRevisionRef = useRef(0);

  const [pages, setPages] = useState<Record<number, RecycleItem[]>>({});
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [firstLoaded, setFirstLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [queryMs, setQueryMs] = useState<number | null>(null);

  const inflightRef = useRef<Map<number, number>>(new Map());
  const generationRef = useRef(0);

  // ── 查询构造（全部在后端 SQL 执行）───────────────────────────────────
  const query = useMemo<RecycleQuery>(() => {
    const now = Date.now();
    const minSize = sizeFilter === "100mb" ? 100 * 1024 ** 2 : sizeFilter === "1gb" ? 1024 ** 3 : null;
    const after =
      ageFilter === "7d" ? now - 7 * 86400_000
        : ageFilter === "30d" ? now - 30 * 86400_000
          : ageFilter === "1y" ? now - 365 * 86400_000
            : null;
    return {
      search,
      kind,
      volume: volume === "all" ? null : volume,
      sort,
      dir,
      minSize,
      deletedAfterMs: after,
      limit: PAGE_SIZE,
    };
  }, [search, kind, volume, sort, dir, sizeFilter, ageFilter]);

  const fetchPage = useCallback(
    async (offset: number, q: RecycleQuery) => {
      if (inflightRef.current.has(offset)) return;
      const generation = generationRef.current;
      inflightRef.current.set(offset, generation);
      setLoading(true);
      try {
        const page: RecyclePage = await recycleList({
          ...q,
          offset,
          limit: PAGE_SIZE,
          // 统计只在首页/刷新时取：翻页不需要，也不该触发全表聚合。
          includeStats: offset === 0,
        });
        if (generation !== generationRef.current) return;
        setPages((prev) => {
          const next = { ...prev, [offset]: page.items };
          const keys = Object.keys(next)
            .map(Number)
            .sort((a, b) => Math.abs(a - offset) - Math.abs(b - offset));
          while (keys.length > MAX_CACHED_PAGES) {
            const far = keys.pop();
            if (far !== undefined) delete next[far];
          }
          return next;
        });
        setTotal(page.total);
        if (page.stats) {
          setStats(page.stats);
          setStatsFailed(false);
        }
        setQueryMs(page.queryMs);
        setLoadError(null);
        setFirstLoaded(true);
      } catch (e) {
        if (generation === generationRef.current) {
          setLoadError(e instanceof Error ? e.message : String(e));
          setFirstLoaded(true);
        }
      } finally {
        if (inflightRef.current.get(offset) === generation) {
          inflightRef.current.delete(offset);
        }
        if (generation === generationRef.current) setLoading(inflightRef.current.size > 0);
      }
    },
    [],
  );

  /** 查询条件变化：清空缓存、回到顶部、加载第一页。 */
  const reloadList = useCallback(
    (q: RecycleQuery) => {
      generationRef.current += 1;
      inflightRef.current.clear();
      setPages({});
      setTotal(0);
      setLoadError(null);
      setQueryMs(null);
      setFirstLoaded(false);
      resetRef.current();
      void fetchPage(0, q);
    },
    [fetchPage, resetRef],
  );

  useEffect(() => reloadList(query), [query, reloadList]);

  // 索引发生变化时分页偏移也失效；新首页不能被刷新前相同 offset 的请求挡住。
  const reloadIndex = useCallback(
    (q: RecycleQuery) => {
      const revision = ++indexRevisionRef.current;
      setStats(null);
      setStatsFailed(false);
      reloadList(q);
      void recycleStats().then((value) => {
        if (revision === indexRevisionRef.current) setStats(value);
      }).catch(() => {
        if (revision === indexRevisionRef.current) setStatsFailed(true);
      });
    },
    [reloadList],
  );

  const visibleStart = Math.max(0, Math.floor(scrollTop / ROW_H) - 6);
  const visibleEnd = Math.min(total, Math.ceil((scrollTop + viewportH) / ROW_H) + 6);
  const neededPageStart = Math.floor(visibleStart / PAGE_SIZE) * PAGE_SIZE;

  // 滚动到未缓存页时补拉，并预取下一页，滚到底部时不出现空白等待。
  useEffect(() => {
    if (!firstLoaded || total === 0) return;
    if (!pages[neededPageStart] && neededPageStart < total && !inflightRef.current.has(neededPageStart)) {
      void fetchPage(neededPageStart, query);
    }
    const next = neededPageStart + PAGE_SIZE;
    if (next < total && !pages[next] && !inflightRef.current.has(next)) {
      void fetchPage(next, query);
    }
  }, [neededPageStart, pages, total, firstLoaded, fetchPage, query]);

  const visibleRows = useMemo(() => {
    const rows: Array<{ item: RecycleItem; index: number }> = [];
    for (let index = visibleStart; index < visibleEnd; index += 1) {
      const pageStart = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
      const item = pages[pageStart]?.[index - pageStart];
      if (item) rows.push({ item, index });
    }
    return rows;
  }, [pages, visibleStart, visibleEnd]);

  /** 只在当前缓存页里找最新版本；找不到说明该页已被窗口淘汰。 */
  const findCachedItem = useCallback(
    (id: string): RecycleItem | null => {
      for (const items of Object.values(pages)) {
        const hit = items.find((item) => item.id === id);
        if (hit) return hit;
      }
      return null;
    },
    [pages],
  );

  return {
    stats,
    setStats,
    statsFailed,
    setStatsFailed,
    indexRevisionRef,
    pages,
    total,
    loading,
    firstLoaded,
    setFirstLoaded,
    loadError,
    setLoadError,
    queryMs,
    query,
    reloadList,
    reloadIndex,
    visiblePageStart: neededPageStart,
    visibleRows,
    findCachedItem,
  };
}
