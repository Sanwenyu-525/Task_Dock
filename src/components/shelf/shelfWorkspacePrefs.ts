// 暂存架的本机偏好读写（视图模式 / 网格尺寸 / 文件排序 / 分区折叠）。
//
// 全部是 localStorage 操作：读失败（隐私模式、测试环境）一律回退默认值，
// 写失败静默忽略——偏好不该让工作区报错。
export type ShelfViewMode = "list" | "grid";
export type ShelfGridSize = "s" | "m" | "l";

export const SHELF_VIEW_KEY = "taskdock.shelf.view";
export const SHELF_GRID_SIZE_KEY = "taskdock.shelf.gridSize";
export const SHELF_FILE_SORT_KEY = "taskdock.shelf.fileSort";
/** 分区折叠状态：分区 id → 是否折叠；只影响本机展示与按需加载。 */
export const SHELF_GROUP_COLLAPSED_KEY = "taskdock.shelf.groupCollapsed.v1";



export function readCollapsedPref(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SHELF_GROUP_COLLAPSED_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === true) out[k] = true;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeCollapsedPref(value: Record<string, boolean>) {
  try {
    localStorage.setItem(SHELF_GROUP_COLLAPSED_KEY, JSON.stringify(value));
  } catch {
    // 存储不可用不影响本次会话内的折叠切换。
  }
}
/** 与后端 shelf::trash::MAX_TRASH_ITEMS 一致：确认框展示的数量必须是真正会处理的。 */
export const MAX_TRASH_BATCH = 500;

/** 「文件」分区排序：recent=按插入时间倒序（截图默认），default=后端置顶优先顺序。 */
export type ShelfFileSort = "recent" | "default";

export function readFileSortPref(): ShelfFileSort {
  try {
    return localStorage.getItem(SHELF_FILE_SORT_KEY) === "default" ? "default" : "recent";
  } catch {
    return "recent";
  }
}

/** 视图偏好只影响本机呈现：读失败（隐私模式/测试环境）时回退列表。 */
export function readViewPref(): ShelfViewMode {
  try {
    return localStorage.getItem(SHELF_VIEW_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

export function readGridSizePref(): ShelfGridSize {
  try {
    const value = localStorage.getItem(SHELF_GRID_SIZE_KEY);
    return value === "s" || value === "l" ? value : "m";
  } catch {
    return "m";
  }
}

export function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 存储不可用不影响本次会话内的视图切换。
  }
}
