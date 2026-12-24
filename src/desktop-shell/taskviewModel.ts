//! 任务视图纯函数：网格列数、键盘导航索引与初始高亮（不依赖 DOM / Tauri）。

import type { DesktopShellTaskViewWindow } from "../lib/bridge";

/** 键盘方向键方向。 */
export type TaskViewDirection = "up" | "down" | "left" | "right";

/** 把按键名映射为导航方向；非方向键返回 null。 */
export function arrowDirection(key: string): TaskViewDirection | null {
  switch (key) {
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    default:
      return null;
  }
}

/** 网格列数：按可用宽度与卡片目标宽度（含间距）推导，最小 2、最大 6。 */
export function gridColumns(
  availableWidth: number,
  cardWidth: number,
  gap: number,
): number {
  if (availableWidth <= 0 || cardWidth <= 0) return 2;
  const slot = cardWidth + gap;
  const byWidth = Math.floor((availableWidth + gap) / slot);
  return Math.max(2, Math.min(6, byWidth));
}

/** 初始高亮：前台窗口优先，否则第一项。 */
export function initialHighlightIndex(windows: DesktopShellTaskViewWindow[]): number {
  const index = windows.findIndex((window) => window.is_foreground);
  return index >= 0 ? index : 0;
}

/**
 * 方向键导航：按列数在网格内移动，越界停在边界；返回新索引。
 * 当前索引越界时先夹到合法范围。
 */
export function moveHighlight(
  current: number,
  count: number,
  columns: number,
  direction: TaskViewDirection,
): number {
  if (count <= 0) return 0;
  const clamped = Math.max(0, Math.min(current, count - 1));
  if (columns <= 0) return clamped;
  const row = Math.floor(clamped / columns);
  const col = clamped % columns;
  let nextRow = row;
  let nextCol = col;
  switch (direction) {
    case "up":
      nextRow = Math.max(0, row - 1);
      break;
    case "down":
      nextRow = Math.min(Math.floor((count - 1) / columns), row + 1);
      break;
    case "left":
      nextCol = Math.max(0, col - 1);
      break;
    case "right":
      nextCol = Math.min(columns - 1, col + 1);
      break;
  }
  let next = nextRow * columns + nextCol;
  if (next >= count) next = clamped;
  return next;
}
