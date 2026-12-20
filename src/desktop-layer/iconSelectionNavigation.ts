//! 图标方向键导航：按图标 DOM 实际矩形找方向最近的同屏图标。
//! 只计算目标 id，不持有选区状态；供图标视图键盘操作与单测复用。

export type NavigationDirection = "left" | "right" | "up" | "down";

export const DESKTOP_ITEM_SELECTOR =
  '[data-testid="desktop-layer-desktop-item"][data-item-id]';

export interface DirectionalEntry {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

const MIN_AHEAD_PX = 1;
/** 垂直偏移惩罚：同列优先，再按主方向距离比较。 */
const CROSS_PENALTY = 2;

/** 读取 surface 内图标矩形；当前光标无效时按方向取首项（向右/下）或末项（向左/上）。 */
export function directionalTargetFromSurface(
  surface: HTMLElement,
  currentId: string | null,
  direction: NavigationDirection,
): string | null {
  const entries: DirectionalEntry[] = [];
  const nodes = surface.querySelectorAll<HTMLElement>(DESKTOP_ITEM_SELECTOR);
  nodes.forEach((node) => {
    const id = node.dataset.itemId;
    if (!id) return;
    const rect = node.getBoundingClientRect();
    entries.push({ id, left: rect.left, top: rect.top, width: rect.width, height: rect.height });
  });
  return pickDirectionalTarget(entries, currentId, direction);
}

export function pickDirectionalTarget(
  entries: DirectionalEntry[],
  currentId: string | null,
  direction: NavigationDirection,
): string | null {
  if (entries.length === 0) return null;
  const current = currentId ? entries.find((entry) => entry.id === currentId) : undefined;
  if (!current) {
    const fallback = direction === "left" || direction === "up" ? entries[entries.length - 1] : entries[0];
    return fallback.id;
  }
  const cx = current.left + current.width / 2;
  const cy = current.top + current.height / 2;
  let best: { id: string; score: number } | null = null;
  for (const entry of entries) {
    if (entry.id === current.id) continue;
    const ex = entry.left + entry.width / 2;
    const ey = entry.top + entry.height / 2;
    let primary: number;
    let cross: number;
    if (direction === "left") {
      primary = cx - ex;
      cross = Math.abs(ey - cy);
    } else if (direction === "right") {
      primary = ex - cx;
      cross = Math.abs(ey - cy);
    } else if (direction === "up") {
      primary = cy - ey;
      cross = Math.abs(ex - cx);
    } else {
      primary = ey - cy;
      cross = Math.abs(ex - cx);
    }
    if (primary <= MIN_AHEAD_PX) continue;
    const score = primary + cross * CROSS_PENALTY;
    if (!best || score < best.score) best = { id: entry.id, score };
  }
  return best?.id ?? null;
}