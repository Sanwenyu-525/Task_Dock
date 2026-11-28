//! 从 ClipboardWorkspace 拆出：筛选/计数/选中态的纯派生计算。
//!
//! 纯函数：不读写 store、不发起 IPC、不持有状态；输入筛选条件、当前视图与选中 id，
//! 输出侧栏计数、筛选激活态、排序模式、清空可用性与「所选是否含文件/图片」。

import type { ClipboardView } from "../../lib/bridge";
import type { ClipboardFilters, ClipboardSort } from "../../store/useClipboardStore";

/** 项目筛选范围：all=不限（默认）/ project=当前项目 / unlinked=未关联项目。 */
export function projectScopeOf(filters: ClipboardFilters): "all" | "project" | "unlinked" {
  return filters.projectId ? "project" : filters.projectUnlinked ? "unlinked" : "all";
}

/** 列表滚动状态的归属键片段：项目范围。 */
export function projectScopeKeyOf(filters: ClipboardFilters): string {
  return filters.projectId
    ? `p:${filters.projectId}`
    : filters.projectUnlinked
      ? "unlinked"
      : "all";
}

/** 列表滚动状态的归属键：筛选或「历史/分组」视图一变，旧锚点与旧位置一律作废。 */
export function listFilterKeyOf(section: "items" | "groups", filters: ClipboardFilters): string {
  const projectScopeKey = projectScopeKeyOf(filters);
  return `${section}|${filters.kind}|${filters.favorite ? "1" : "0"}|${filters.search.trim()}|${filters.sourceApp ?? ""}|${filters.recentDays ?? 0}|${filters.sort ?? "recent"}|${projectScopeKey}`;
}

/** 侧栏高级筛选已生效的条件数（时间范围、来源应用）。 */
export function advancedFilterCountOf(filters: ClipboardFilters): number {
  return (filters.recentDays ? 1 : 0) + (filters.sourceApp ? 1 : 0);
}

/** 是否存在除排序外的筛选条件。 */
export function filterActiveOf(filters: ClipboardFilters): boolean {
  return (
    filters.kind !== "all" ||
    filters.favorite ||
    filters.search.trim() !== "" ||
    Boolean(filters.sourceApp) ||
    Boolean(filters.recentDays)
  );
}

export function sortModeOf(filters: ClipboardFilters): ClipboardSort {
  return filters.sort ?? "recent";
}

/** 是否可一键重置（有筛选条件，或排序不是默认最近）。 */
export function canResetFiltersOf(filters: ClipboardFilters, sortMode: ClipboardSort): boolean {
  return filterActiveOf(filters) || sortMode !== "recent";
}

/** 清空入口的可用性：条目与分组都为空时没有可清空的内容。 */
export function historyCountOf(stats: ClipboardView["stats"] | undefined): number {
  return (stats?.items ?? 0) + (stats?.groups ?? 0);
}

/** 所选里是否至少有一条文件/图片；纯文字选区不能「复制为文件」。 */
export function selectedHasFilesOf(view: ClipboardView | null, selectedItems: string[]): boolean {
  return (view?.items ?? []).some(
    (i) => selectedItems.includes(i.id) && (i.kind === "image" || i.kind === "files"),
  );
}
