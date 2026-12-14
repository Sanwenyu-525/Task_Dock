/**
 * 暂存架选择集的纯计算。
 *
 * 三件事都只做「给定输入 → 结果」，不读 store、不碰 DOM、不持有状态：
 * - 把已选 ID 还原成当前已加载的条目（看板分页可能含全局分页之外的行）；
 * - 按能力把选区切成归组 / 投递 / 移动 / 复制四个子集，决定工具栏入口可用性；
 * - 右键作用域与 Shift 连选区间。抽出来是为了让这些判定能被组件与测试分别复用，
 *   也让主文件只剩「读状态 → 调函数」。
 */
import type { ShelfItem } from "../../lib/contracts/models";
import { canCopyItem, canMoveItem, copyActionLabel } from "./shelfWorkspaceText";

/**
 * 把选中 ID 还原成已加载条目。
 * `pages` 传看板各分区的当前页：全局分页之外的可见行也要能参与文件操作。
 */
export function resolveLoadedShelfItems(
  ids: readonly string[],
  globalItems: readonly ShelfItem[],
  pages: readonly { items: readonly ShelfItem[] }[] = [],
): ShelfItem[] {
  const selected = new Set(ids);
  const chosen = globalItems.filter((item) => selected.has(item.id));
  // Board pages may show rows beyond the global page. Resolve only requested IDs.
  if (pages.length && chosen.length < selected.size) {
    for (const item of chosen) selected.delete(item.id);
    for (const page of pages) {
      for (const item of page.items) {
        if (selected.delete(item.id)) chosen.push(item);
      }
      if (!selected.size) break;
    }
  }
  return chosen;
}

/** 按能力切分后的选区子集，供工具栏与右键菜单判断入口是否可用。 */
export interface ShelfSelectionDerived {
  /** 归组只接受非文件夹条目。 */
  groupable: ShelfItem[];
  /** 快速投递只接受「引用模式且有真实原路径」的条目；托管副本走「导出副本到…」。 */
  deliverable: ShelfItem[];
  movable: ShelfItem[];
  copyable: ShelfItem[];
  /** 复制入口文案：混合托管副本时需要「复制副本」而不是「复制路径」。 */
  copyLabel: string;
  copyHasManaged: boolean;
}

export function deriveShelfSelection(
  fileOpSelected: readonly ShelfItem[],
): ShelfSelectionDerived {
  const groupable = fileOpSelected.filter((item) => item.kind !== "folder");
  const deliverable = fileOpSelected.filter(
    (item) =>
      item.storage_mode === "reference" &&
      item.kind !== "text" &&
      item.kind !== "link" &&
      item.exists_state !== "missing" &&
      Boolean(item.original_path),
  );
  const movable = fileOpSelected.filter(canMoveItem);
  const copyable = fileOpSelected.filter(canCopyItem);
  return {
    groupable,
    deliverable,
    movable,
    copyable,
    copyLabel: copyActionLabel(copyable),
    copyHasManaged: copyable.some((item) => item.storage_mode === "managed"),
  };
}

/**
 * 右键作用域：已选条目上右键作用于整个选择集；未选中条目只作用于自己。
 * 调用方据返回值判断是否需要先把选择改成单选。
 */
export function contextMenuTargetIds(
  selectedIds: readonly string[],
  itemId: string,
): string[] {
  return selectedIds.includes(itemId) && selectedIds.length > 1
    ? [...selectedIds]
    : [itemId];
}

/**
 * Shift 连选：按当前加载顺序取「锚点 → 目标」的闭区间。
 * 锚点不在当前列表里（切换了视图或分组）时退化成单选目标；目标不在列表里返回 null。
 */
export function selectionRangeIds(
  list: readonly ShelfItem[],
  anchorId: string | null,
  targetId: string,
): string[] | null {
  const to = list.findIndex((item) => item.id === targetId);
  if (to < 0) return null;
  let from = anchorId ? list.findIndex((item) => item.id === anchorId) : -1;
  if (from < 0) from = to;
  const [start, end] = from <= to ? [from, to] : [to, from];
  return list.slice(start, end + 1).map((item) => item.id);
}