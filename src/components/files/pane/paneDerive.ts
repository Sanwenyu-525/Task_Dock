//! 文件分栏的纯派生：排序、筛选、分组、网格行与可见路径集合。
//! 从 FilePane.tsx 抽出（2026-12-13 巨型文件拆分）：只读输入数据，不读 store、不写状态，
//! 便于单测；分栏组件只负责提供输入与消费结果。

import type { DirState, DirEntry } from "../../../lib/filesWorkspace/dirCache";
import { groupFileEntries, layoutFileGroups, type FileEntryGroup } from "../../../lib/filesWorkspace/fileGroups";
import { matchesPaneEntry, paneFilterActive, type PaneFilterInput } from "../../../lib/filesWorkspace/paneSearch";
import { joinPath, pathKey } from "../../../lib/filesWorkspace/pathUtils";
import { sortDirEntries } from "../../../lib/filesWorkspace/sortDirEntries";
import type { FileFilter, FolderTab } from "../../../store/useFilesWorkspaceStore";

export interface PaneSearchSnapshot {
  requestKey: string | null;
  status: "idle" | "running" | "completed" | "failed";
  entries: DirEntry[];
}

export interface DerivePaneEntriesInput {
  /** 当前目录状态（已确认与 dirPath/showHidden 匹配）。 */
  dirState: DirState | null;
  /** 过滤生效时用于本地命中的目录状态。 */
  searchDirState: DirState | null;
  /** 分页未载全且过滤生效：必须等完整扫描才能给出完整结果。 */
  needsFullDirSearch: boolean;
  /** 当前目录完整搜索的会话结果。 */
  paneSearch: PaneSearchSnapshot;
  searchText: string;
  activeFilter: FileFilter;
  dirPath: string;
  sortField: FolderTab["sortField"] | undefined;
  sortAsc: FolderTab["sortAsc"] | undefined;
  groupField: FolderTab["groupField"];
  groupAsc: FolderTab["groupAsc"];
  viewMode: FolderTab["viewMode"] | undefined;
  /** 已折叠的分组键；undefined 表示全部展开。 */
  collapsed: Set<string> | undefined;
  gridCols: number;
  locale: string;
}

export interface DerivedPaneEntries {
  paneFilter: PaneFilterInput;
  filterActive: boolean;
  localEntries: DirEntry[];
  matchingEntries: DirEntry[];
  groups: FileEntryGroup[] | undefined;
  groupSections: { group: FileEntryGroup; expanded: boolean }[] | undefined;
  visibleEntries: DirEntry[];
  /** 过滤/分组生效时的当前可见条目路径；普通目录为 null（选区不裁剪）。 */
  visiblePaths: string[] | null;
  /** 可见路径的比较键集合（normalize + 小写），供选区 O(1) 命中。 */
  visiblePathSet: Set<string> | null;
  groupedGridRows: ReturnType<typeof layoutFileGroups> | undefined;
}

/**
 * 一次算出列表展示所需的全部派生值。
 *
 * 合并成一个纯函数而不是散装 useMemo：排序/过滤/分组/网格行共用同一份条目数组，
 * 分开缓存只会让依赖数组互相漏项；这里由调用方给全量输入，重算成本是一次数组遍历。
 */
export function derivePaneEntries(input: DerivePaneEntriesInput): DerivedPaneEntries {
  const paneFilter: PaneFilterInput = { query: input.searchText, filter: input.activeFilter };
  const filterActive = paneFilterActive(paneFilter);
  const sortEntries = (entries: DirEntry[]) => sortDirEntries(entries, input.sortField, input.sortAsc);

  const listing = (filterActive ? input.searchDirState : input.dirState)?.listing;
  const now = Date.now();
  const localEntries: DirEntry[] = listing
    ? sortEntries(listing.filter((entry) => matchesPaneEntry(entry, paneFilter, now)))
    : [];

  /**
   * 展示列表：完整扫描完成前先显示已加载部分的命中（进度可见），
   * 完成后与扫描结果按名称去重合并——结果是完整目录的真子集并集，不静默缺项。
   */
  let matchingEntries = localEntries;
  if (input.needsFullDirSearch && input.paneSearch.status === "completed") {
    const byName = new Map(localEntries.map((entry) => [entry.name, entry]));
    for (const entry of input.paneSearch.entries) {
      if (!byName.has(entry.name)) byName.set(entry.name, entry);
    }
    matchingEntries = sortEntries([...byName.values()]);
  }

  const groups = input.groupField
    ? groupFileEntries(matchingEntries, input.groupField, input.groupAsc !== false, input.locale)
    : undefined;
  const groupSections = groups?.map((group) => ({ group, expanded: !input.collapsed?.has(group.key) }));
  const visibleEntries = groupSections
    ? groupSections.flatMap(({ group, expanded }) => (expanded ? group.entries : []))
    : matchingEntries;
  // 只在过滤/分组视图下给可见集：普通目录里的选区可能包含刚创建、尚未进入 listing 的产物，
  // 无条件裁剪会把「解压后选中产物」这类流程清空。隐藏文件关闭时的清理由 Store 负责。
  const visiblePaths =
    filterActive || groupSections
      ? visibleEntries.map((entry) => joinPath(input.dirPath, entry.name))
      : null;
  const visiblePathSet = visiblePaths && new Set(visiblePaths.map(pathKey));
  const groupedGridRows =
    groupSections && input.viewMode === "grid"
      ? layoutFileGroups(groupSections, input.gridCols, 1, 1)
      : undefined;

  return {
    paneFilter,
    filterActive,
    localEntries,
    matchingEntries,
    groups,
    groupSections,
    visibleEntries,
    visiblePaths,
    visiblePathSet,
    groupedGridRows,
  };
}
