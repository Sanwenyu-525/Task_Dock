//! 回收站选择集：ID 集合是语义唯一来源，元数据快照按选中时刻保存。
//!
//! 页面缓存只有 6 页窗口，选中项被淘汰后仍要能批量恢复/删除，所以选择不依赖 \`pages\`；
//! 跨页 Shift 区间只在缓存内查找，找不到锚点就退化为单选。所有写入口收敛到
//! \`commitSelection\`，保证 \`selectedMeta\` 只保留 \`selectedIds\` 中存在的键。

import { useCallback, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";

import type { RecycleItem } from "../../lib/bridge";
import { PAGE_SIZE } from "./recycleMeta";

export interface RecycleSelectionOptions {
  pages: Record<number, RecycleItem[]>;
  /** 当前可见区域所在分页的起始 offset（整页全选的锚点）。 */
  visiblePageStart: number;
  onOpenDetail: (item: RecycleItem) => void;
}

export interface RecycleSelectionApi {
  selectedIds: Set<string>;
  selectedMeta: Map<string, RecycleItem>;
  anchorId: string | null;
  selectedItems: RecycleItem[];
  restorableIds: string[];
  selectedAnomalyCount: number;
  selectedAllAnomaly: boolean;
  commitSelection: (ids: Set<string>, added?: readonly RecycleItem[]) => void;
  clearSelection: () => void;
  onRowClick: (e: ReactMouseEvent<HTMLDivElement>, item: RecycleItem, index: number) => void;
  toggleSelectAllPage: (checked: boolean) => void;
  onToggleRow: (item: RecycleItem, checked: boolean) => void;
}

export function useRecycleSelection({
  pages,
  visiblePageStart,
  onOpenDetail,
}: RecycleSelectionOptions): RecycleSelectionApi {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedMeta, setSelectedMeta] = useState<Map<string, RecycleItem>>(new Map());
  const [anchorId, setAnchorId] = useState<string | null>(null);

  // 选择范围只由 selectedIds 决定，元数据来自选中时的快照，不再依赖页面缓存。
  const selectedItems = useMemo(() => {
    const items: RecycleItem[] = [];
    for (const id of selectedIds) {
      const hit = selectedMeta.get(id);
      if (hit) items.push(hit);
    }
    return items;
  }, [selectedIds, selectedMeta]);

  // 元数据不可读 / `$R` 丢失 / 孤儿项目没有可恢复的原始路径：只允许永久删除，
  // 不把「恢复必失败」的项目送进任务队列。
  const restorableIds = useMemo(
    () => selectedItems.filter((item) => item.state === "present").map((item) => item.id),
    [selectedItems],
  );

  // 异常项（missing_data / unreadable）在后端只做索引移除，UI 必须如实说明。
  const selectedAnomalyCount = selectedItems.filter((item) => item.state !== "present").length;
  const selectedAllAnomaly = selectedItems.length > 0 && selectedAnomalyCount === selectedItems.length;

  /** 唯一的选择写入口：selectedMeta 只保留 selectedIds 中存在的键。 */
  const commitSelection = useCallback(
    (ids: Set<string>, added: readonly RecycleItem[] = []) => {
      setSelectedIds(ids);
      setSelectedMeta((prev) => {
        const next = new Map<string, RecycleItem>();
        for (const id of ids) {
          const hit = prev.get(id);
          if (hit) next.set(id, hit);
        }
        for (const item of added) {
          if (ids.has(item.id)) next.set(item.id, item);
        }
        return next;
      });
    },
    [],
  );

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setSelectedMeta(new Map());
    setAnchorId(null);
  }, []);

  const onRowClick = (e: ReactMouseEvent<HTMLDivElement>, item: RecycleItem, index: number) => {
    onOpenDetail(item);
    if (e.shiftKey && anchorId) {
      const anchorIndex = (() => {
        for (const [start, items] of Object.entries(pages)) {
          const idx = items.findIndex((x) => x.id === anchorId);
          if (idx >= 0) return Number(start) + idx;
        }
        return -1;
      })();
      if (anchorIndex >= 0) {
        const lo = Math.min(anchorIndex, index);
        const hi = Math.max(anchorIndex, index);
        const next = new Set(selectedIds);
        const added: RecycleItem[] = [];
        for (let i = lo; i <= hi; i += 1) {
          const start = Math.floor(i / PAGE_SIZE) * PAGE_SIZE;
          const hit = pages[start]?.[i - start];
          if (hit) {
            next.add(hit.id);
            added.push(hit);
          }
        }
        commitSelection(next, added);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selectedIds);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      commitSelection(next, [item]);
      setAnchorId(item.id);
      return;
    }
    commitSelection(new Set([item.id]), [item]);
    setAnchorId(item.id);
  };

  const toggleSelectAllPage = (checked: boolean) => {
    const pageStart = visiblePageStart;
    const items = pages[pageStart] ?? [];
    const next = new Set(selectedIds);
    for (const item of items) {
      if (checked) next.add(item.id);
      else next.delete(item.id);
    }
    commitSelection(next, items);
  };

  /** 单行勾选：selectedMeta 与 selectedIds 必须同步，否则批量操作会漏掉该行。 */
  const onToggleRow = (item: RecycleItem, checked: boolean) => {
    const next = new Set(selectedIds);
    if (checked) next.add(item.id);
    else next.delete(item.id);
    commitSelection(next, [item]);
  };

  return {
    selectedIds,
    selectedMeta,
    anchorId,
    selectedItems,
    restorableIds,
    selectedAnomalyCount,
    selectedAllAnomaly,
    commitSelection,
    clearSelection,
    onRowClick,
    toggleSelectAllPage,
    onToggleRow,
  };
}
