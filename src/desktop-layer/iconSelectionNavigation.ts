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

/** 首项 / 末项（DOM 顺序，已跳过隐藏分区的不可见节点）。 */
export function edgeTargetFromSurface(surface: HTMLElement, edge: "first" | "last"): string | null {
  const nodes = surface.querySelectorAll<HTMLElement>(DESKTOP_ITEM_SELECTOR);
  if (nodes.length === 0) return null;
  const node = edge === "first" ? nodes[0] : nodes[nodes.length - 1];
  return node.dataset.itemId ?? null;
}

/**
 * PageUp / PageDown：在当前分区内按一屏高度跳转，优先保持列位置；
 * 到达当前分区顶部/底部后，跳到相邻分区的末项 / 首项。
 */
export function pageTargetFromSurface(
  surface: HTMLElement,
  currentId: string | null,
  direction: "up" | "down",
): string | null {
  const nodes = Array.from(surface.querySelectorAll<HTMLElement>(DESKTOP_ITEM_SELECTOR));
  if (nodes.length === 0) return null;
  let current: HTMLElement | undefined;
  if (currentId) {
    current = nodes.find((node) => node.dataset.itemId === currentId);
  }
  if (!current) {
    return direction === "down" ? (nodes[0].dataset.itemId ?? null) : (nodes[nodes.length - 1].dataset.itemId ?? null);
  }
  const currentRect = current.getBoundingClientRect();
  const grid = current.closest<HTMLElement>(".dli-grid");
  const viewport = grid?.clientHeight || 0;
  const pageStep = Math.max(currentRect.height, viewport > 0 ? viewport * 0.86 : currentRect.height * 4);
  const targetY = currentRect.top + (direction === "down" ? pageStep : -pageStep);
  const cx = currentRect.left + currentRect.width / 2;
  const currentZone = current.closest<HTMLElement>(".dli-zone");

  let best: { id: string; score: number } | null = null;
  for (const node of nodes) {
    if (node === current) continue;
    if (node.closest<HTMLElement>(".dli-zone") !== currentZone) continue;
    const rect = node.getBoundingClientRect();
    const cy = rect.top + rect.height / 2;
    const primary = direction === "down" ? cy - (currentRect.top + currentRect.height / 2) : (currentRect.top + currentRect.height / 2) - cy;
    if (primary <= MIN_AHEAD_PX) continue;
    const ex = rect.left + rect.width / 2;
    const score = Math.abs(cy - targetY) + Math.abs(ex - cx) * 0.45;
    if (!best || score < best.score) {
      const id = node.dataset.itemId;
      if (id) best = { id, score };
    }
  }
  if (best) return best.id;

  // 当前分区已到头：按 DOM 顺序跳到相邻有图标的分区。
  const zones = Array.from(surface.querySelectorAll<HTMLElement>(".dli-zone"));
  const zoneIndex = currentZone ? zones.indexOf(currentZone) : -1;
  if (zoneIndex >= 0) {
    const step = direction === "down" ? 1 : -1;
    for (let index = zoneIndex + step; index >= 0 && index < zones.length; index += step) {
      const zoneNodes = zones[index].querySelectorAll<HTMLElement>(DESKTOP_ITEM_SELECTOR);
      if (zoneNodes.length === 0) continue;
      const target = direction === "down" ? zoneNodes[0] : zoneNodes[zoneNodes.length - 1];
      return target.dataset.itemId ?? null;
    }
  }
  return null;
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