import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ShelfGroup, ShelfItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import { groupContentId } from "./shelfItemMetrics";
import { UNGROUPED_BOARD_ID } from "./shelfWorkspaceConstants";
import { readCollapsedPref, writeCollapsedPref } from "./shelfWorkspacePrefs";

type ShelfStoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfGroupPageState {
  items: ShelfItem[];
  total: number;
  loading: boolean;
  error: string | null;
  hasMore: boolean;
}

export interface ShelfGroupBoardDeps {
  groups: ShelfGroup[];
  items: ShelfItem[];
  ungrouped: ShelfStoreState["ungrouped"];
  showGroupBoard: boolean;
  dependencies: ShelfDependencies;
}

/**
 * 分区看板：折叠偏好、展开分区/未分组独立分页、加载更多与看板区段派生。
 * 全局 items 只继续服务扁平列表与筛选；看板各区段互不共享首屏数据。
 */
export function useShelfGroupBoard({
  groups,
  items,
  ungrouped,
  showGroupBoard,
  dependencies,
}: ShelfGroupBoardDeps) {
  /** 分区看板独立分页：每个展开分区各取一页，避免用全局首屏 100 条冒充分区内容。 */
  const [groupPages, setGroupPages] = useState<Record<string, ShelfGroupPageState>>({});
  const groupPageSeqRef = useRef(0);
  /** 分区折叠状态（持久化到 localStorage）；折叠分区不加载内容，只保留标题与计数。 */
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(readCollapsedPref);
  /** 未分组区域独立分页：与各分区互不共享首屏数据。 */
  const [nonePage, setNonePage] = useState<ShelfGroupPageState>({
    items: [],
    total: 0,
    loading: false,
    error: null,
    hasMore: false,
  });
  /** 页面状态快照：折叠时保留缓存，展开按已加载条数刷新，不把分页深度打回第一页。 */
  const groupPagesRef = useRef(groupPages);
  useEffect(() => {
    groupPagesRef.current = groupPages;
  }, [groupPages]);
  const nonePageRef = useRef(nonePage);
  useEffect(() => {
    nonePageRef.current = nonePage;
  }, [nonePage]);

  const toggleGroupCollapsed = (id: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      writeCollapsedPref(next);
      return next;
    });
  };

  const expandDropGroup = useCallback((groupId: string) => {
    setCollapsedGroups((prev) => prev[groupId] ? { ...prev, [groupId]: false } : prev);
  }, []);

  /** 分区只改变呈现：文件夹固定成「固定文件夹」区，其余类型进入「文件」区。 */
  const folderItems = useMemo(
    () => items.filter((item) => item.kind === "folder"),
    [items],
  );

  // 分区看板内容来自各展开分区独立查询；折叠分区不加载内容。全局 items 只继续
  // 服务扁平列表与筛选。kind="files" 由后端排除文件夹，文件夹仍走固定文件夹区。
  useEffect(() => {
    const seq = ++groupPageSeqRef.current;
    if (!showGroupBoard) {
      setGroupPages({});
      setNonePage({ items: [], total: 0, loading: false, error: null, hasMore: false });
      return;
    }
    const expanded = groups.filter((group) => !collapsedGroups[group.id]);
    setGroupPages((prev) => {
      // 折叠只改变可见性：保留折叠分区的已加载内容与分页深度，避免「收起再展开」
      // 后回到第一页，也避免把用户已加载的数据删掉。
      const next: typeof prev = { ...prev };
      for (const group of expanded) {
        next[group.id] = {
          items: prev[group.id]?.items ?? [],
          total: prev[group.id]?.total ?? 0,
          loading: true,
          error: null,
          hasMore: prev[group.id]?.hasMore ?? false,
        };
      }
      return next;
    });

    const loadGroup = async (id: string) => {
      // 已加载过 N 条的分区按 N 条刷新，保持分页深度；没有缓存时才取首屏一页。
      const loadedCount = groupPagesRef.current[id]?.items.length ?? 0;
      const limit = loadedCount > 0 ? loadedCount : 100;
      try {
        const page = await dependencies.listGroupFiles({ group_id: id, limit, offset: 0 });
        return {
          id,
          page: {
            items: page.items,
            total: page.total,
            loading: false,
            error: null,
            hasMore: page.items.length < page.total,
          },
        };
      } catch (e) {
        return {
          id,
          page: {
            items: [] as ShelfItem[],
            total: 0,
            loading: false,
            error: errorMessage(e),
            hasMore: false,
          },
        };
      }
    };

    void Promise.all(expanded.map((group) => loadGroup(group.id))).then((results) => {
      if (seq !== groupPageSeqRef.current) return;
      setGroupPages((prev) => {
        const next = { ...prev };
        for (const { id, page } of results) next[id] = page;
        return next;
      });
    });

    // 未分组区域独立分页：不从全局首屏 fileItems 推算；折叠时不发请求，
    // 但保留已加载内容与分页深度，展开按已加载条数刷新。
    if (collapsedGroups[UNGROUPED_BOARD_ID]) {
      setNonePage((prev) => ({
        ...prev,
        loading: false,
        error: null,
      }));
    } else {
      const loadedCount = nonePageRef.current.items.length;
      const limit = loadedCount > 0 ? loadedCount : 100;
      setNonePage((prev) => ({ ...prev, loading: true, error: null }));
      void dependencies.listGroupFiles({ group_id: "none", limit, offset: 0 })
        .then((page) => {
          if (seq !== groupPageSeqRef.current) return;
          setNonePage({
            items: page.items,
            total: page.total,
            loading: false,
            error: null,
            hasMore: page.items.length < page.total,
          });
        })
        .catch((e) => {
          if (seq !== groupPageSeqRef.current) return;
          setNonePage((prev) => ({ ...prev, loading: false, error: errorMessage(e) }));
        });
    }
    return () => {
      if (groupPageSeqRef.current === seq) groupPageSeqRef.current += 1;
    };
  }, [groups, collapsedGroups, items, showGroupBoard, dependencies]);

  /** 分区「加载更多」：独立追加下一页，不影响其他分区。 */
  const loadMoreGroup = async (id: string) => {
    const current = groupPages[id];
    if (!current || current.loading || !current.hasMore) return;
    const seq = groupPageSeqRef.current;
    setGroupPages((prev) =>
      prev[id] ? { ...prev, [id]: { ...prev[id], loading: true } } : prev,
    );
    try {
      const page = await dependencies.listGroupFiles({
        group_id: id,

        limit: 100,
        offset: current.items.length,
      });
      if (seq !== groupPageSeqRef.current) return;
      setGroupPages((prev) => {
        const cur = prev[id];
        if (!cur) return prev;
        const known = new Set(cur.items.map((item) => item.id));
        const merged = [...cur.items, ...page.items.filter((i) => !known.has(i.id))];
        return {
          ...prev,
          [id]: {
            items: merged,
            total: page.total,
            loading: false,
            error: null,
            hasMore: merged.length < page.total,
          },
        };
      });
    } catch (e) {
      if (seq !== groupPageSeqRef.current) return;
      setGroupPages((prev) =>
        prev[id] ? { ...prev, [id]: { ...prev[id], loading: false, error: errorMessage(e) } } : prev,
      );
    }
  };

  /** 未分组「加载更多」。 */
  const loadMoreNone = async () => {
    if (nonePage.loading || !nonePage.hasMore) return;
    const seq = groupPageSeqRef.current;
    setNonePage((prev) => ({ ...prev, loading: true }));
    try {
      const page = await dependencies.listGroupFiles({
        group_id: "none",

        limit: 100,
        offset: nonePage.items.length,
      });
      if (seq !== groupPageSeqRef.current) return;
      setNonePage((prev) => {
        const known = new Set(prev.items.map((item) => item.id));
        const merged = [...prev.items, ...page.items.filter((i) => !known.has(i.id))];
        return {
          items: merged,
          total: page.total,
          loading: false,
          error: null,
          hasMore: merged.length < page.total,
        };
      });
    } catch (e) {
      if (seq !== groupPageSeqRef.current) return;
      setNonePage((prev) => ({ ...prev, loading: false, error: errorMessage(e) }));
    }
  };

  const groupSections = useMemo(() => {
    if (!showGroupBoard) return [];
    const boards = groups.map((group) => {
      const page = groupPages[group.id];
      return {
        id: group.id,
        name: group.name,
        builtin: group.builtin,
        iconKey: group.icon_key,
        colorToken: group.color_token,
        fileCount: group.file_count,
        folderCount: group.folder_count,
        collapsed: Boolean(collapsedGroups[group.id]),
        contentId: groupContentId(group.id),
        loading: page?.loading ?? false,
        error: page?.error ?? null,
        items: page?.items ?? [],
        hasMore: page?.hasMore ?? false,
      };
    });
    // 未分组区域：以后端真实统计为准，total=0 才隐藏；条目走独立分页。
    const noneTotal = ungrouped?.file_count ?? nonePage.total;
    if (noneTotal > 0) {
      boards.push({
        id: "__none__",
        name: "未分组",
        builtin: false,
        iconKey: "inbox",
        colorToken: "neutral",
        fileCount: noneTotal,
        folderCount: ungrouped?.folder_count ?? 0,
        collapsed: Boolean(collapsedGroups[UNGROUPED_BOARD_ID]),
        contentId: groupContentId(UNGROUPED_BOARD_ID),
        loading: nonePage.loading,
        error: nonePage.error,
        items: nonePage.items,
        hasMore: nonePage.hasMore,
      });
    }
    return boards;
  }, [groups, groupPages, collapsedGroups, showGroupBoard, ungrouped, nonePage]);

  const visibleBoardItems = useMemo(() => showGroupBoard ? [
    ...folderItems,
    ...groupSections.flatMap((group) =>
      group.collapsed || group.error ? [] : group.items,
    ),
  ] : undefined, [showGroupBoard, folderItems, groupSections]);

  return {
    groupPages,
    groupPagesRef,
    nonePage,
    nonePageRef,
    toggleGroupCollapsed,
    expandDropGroup,
    folderItems,
    loadMoreGroup,
    loadMoreNone,
    groupSections,
    visibleBoardItems,
  };
}