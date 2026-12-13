//! 网格列数与对称内边距的容器测量。
//!
//! 网格列数只由容器 clientWidth 与 `gridLayout` 单一来源计算，测量完成前不恢复滚动锚点；
//! 列表模式固定 1 列并立即标记几何就绪，分栏宽度变化经 ResizeObserver 自适应。

import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { GridMetrics, GridLayout } from "./listMetrics";
import { gridLayout } from "./listMetrics";

export interface ListGridColumnsOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  viewMode: "list" | "grid";
  grid: GridMetrics;
  setLayout: Dispatch<SetStateAction<GridLayout>>;
  setGeometryReady: Dispatch<SetStateAction<boolean>>;
  onGridColsChange?: (cols: number) => void;
}

export function useListGridColumns({
  containerRef,
  viewMode,
  grid,
  setLayout,
  setGeometryReady,
  onGridColsChange,
}: ListGridColumnsOptions): void {
  useEffect(() => {
  setGeometryReady(false);
  const el = containerRef.current;
  if (!el || viewMode !== "grid") {
    setGeometryReady(true);
    onGridColsChange?.(1);
    return;
  }
  const measure = () => {
    // clientWidth 已排除竖向滚动条；列数与左右对称内边距由 gridLayout 单一计算。
    const next = gridLayout(el.clientWidth, grid);
    setLayout(next);
    onGridColsChange?.(next.cols);
    setGeometryReady(true);
  };
  measure();
  const ro = new ResizeObserver(measure);
  ro.observe(el);
  return () => ro.disconnect();
  }, [viewMode, onGridColsChange, grid, grid.gap, grid.width]);
}
