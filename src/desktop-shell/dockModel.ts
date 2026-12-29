//! Dock 纯函数：固定项判断、自定义顺序合并与拖拽槽位计算（不依赖 DOM / Tauri）。

import type { DesktopShellApp } from "../lib/bridge";

/** Dock 主区固定位容量：多出的固定项收进「更多固定应用」溢出菜单（对齐原型 v12）。 */
export const DOCK_VISIBLE_PINNED_CAPACITY = 8;

/** 是否来自任务栏固定项；缺省字段时按旧数据分类回退（运行中合成条目不参与重排）。 */
export function isPinnedDockApp(app: DesktopShellApp): boolean {
  if (typeof app.is_pinned === "boolean") return app.is_pinned;
  return app.category !== "运行中";
}

/** 拆分 Dock 展示：固定和运行中条目各有容量，保持既有相对顺序；旧后端保留所有运行项。 */
export function splitDockForDisplay(
  apps: DesktopShellApp[],
  capacity = DOCK_VISIBLE_PINNED_CAPACITY,
  runningCapacity = Number.POSITIVE_INFINITY,
): { visible: DesktopShellApp[]; overflow: DesktopShellApp[] } {
  const visible: DesktopShellApp[] = [];
  const overflow: DesktopShellApp[] = [];
  let pinnedCount = 0;
  let runningCount = 0;
  for (const app of apps) {
    if (!isPinnedDockApp(app)) {
      runningCount += 1;
      if (runningCount <= runningCapacity) visible.push(app);
      else overflow.push(app);
      continue;
    }
    pinnedCount += 1;
    if (pinnedCount <= capacity) visible.push(app);
    else overflow.push(app);
  }
  return { visible, overflow };
}

/** 仅在真正包含未固定运行项时才切换为通用溢出语义。 */
export function dockOverflowLabel(apps: DesktopShellApp[]): string {
  return apps.some((app) => !isPinnedDockApp(app)) ? "更多应用" : "更多固定应用";
}

/** 按持久化顺序排列固定项；未记录的固定项与未固定运行中应用保持后端原顺序追加在后。 */
export function sortDockByOrder(apps: DesktopShellApp[], order: string[] | null): DesktopShellApp[] {
  if (!order || order.length === 0) return apps;
  const byId = new Map(apps.map((app) => [app.target_id, app]));
  const out: DesktopShellApp[] = [];
  for (const id of order) {
    const app = byId.get(id);
    if (!app) continue;
    out.push(app);
    byId.delete(id);
  }
  const remaining = apps.filter((app) => byId.has(app.target_id));
  for (const app of remaining) {
    if (!isPinnedDockApp(app)) continue;
    out.push(app);
    byId.delete(app.target_id);
  }
  for (const app of remaining) {
    if (!byId.has(app.target_id)) continue;
    out.push(app);
    byId.delete(app.target_id);
  }
  return out;
}

/** 取出当前可拖拽的固定项 target_id 列表（保持当前展示顺序）。 */
export function pinnedDockIds(apps: DesktopShellApp[]): string[] {
  return apps.filter(isPinnedDockApp).map((app) => app.target_id);
}

/** 将拖拽中的 target_id 移动到目标槽位（targetIndex 为其余固定项之间的插入位置）。 */
export function moveDockId(order: string[], id: string, targetIndex: number): string[] {
  const rest = order.filter((item) => item !== id);
  const index = Math.max(0, Math.min(rest.length, targetIndex));
  rest.splice(index, 0, id);
  return rest;
}

/** 计算窗口预览 / 右键菜单相对 Dock 中心与舞台宽度的安全 left 值。 */
export function clampPopoverLeft(stageWidth: number, popWidth: number, anchorDx: number): number {
  if (stageWidth <= 0 || popWidth <= 0) return 0;
  const desired = stageWidth / 2 + anchorDx - popWidth / 2;
  return Math.max(8, Math.min(stageWidth - popWidth - 8, desired));
}

export type DockCapacity =
  | { kind: "legacy"; fixed: 8; reason: "budget-unknown" }
  | { kind: "layout-pending"; reason: "budget-unverified" }
  | { kind: "compact-required"; deficit: number }
  | { kind: "fit"; fixed: number; running: number; overflowFixed: number; overflowRunning: number };

export const LEGACY_DOCK_CAPTURE_WIDTH_CSS = 800;
export const DOCK_CAPTURE_WIDTH_CSS = 1200;
const DOCK_CAPTURE_HEIGHT_CSS = 56;

export interface DockCapturePixels { widthPx: number; heightPx: number }

/** 当前 DPR 必须能解释原始 PNG 尺寸；不给未知、旧尺寸或错配截图扩大/拉伸机会。 */
export function dockBackdropSizeCss(sample: DockCapturePixels | null, dpr: number): {width: number; height: number} | null {
  if (!sample || !Number.isFinite(dpr) || dpr <= 0 ||
      !Number.isSafeInteger(sample.widthPx) || sample.widthPx <= 0 ||
      sample.widthPx > Math.round(DOCK_CAPTURE_WIDTH_CSS * dpr) ||
      sample.heightPx !== Math.round(DOCK_CAPTURE_HEIGHT_CSS * dpr)) return null;
  return { width: sample.widthPx / dpr, height: sample.heightPx / dpr };
}

export function planDockCapacity(
  widthBudget: number | null | undefined,
  chromeWidth: number,
  overflowWidth: number,
  itemPitch: number,
  pinnedCount: number,
  runningCount: number,
  captureWidthCss?: number,
): DockCapacity {
  if (widthBudget === undefined) {
    return { kind: "legacy", fixed: 8, reason: "budget-unknown" };
  }
  if (widthBudget === null || !Number.isFinite(widthBudget)) {
    return { kind: "layout-pending", reason: "budget-unverified" };
  }
  if (![chromeWidth, overflowWidth, itemPitch].every((n) => Number.isFinite(n) && n > 0) ||
      ![pinnedCount, runningCount].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error("Invalid measured Dock layout");
  }
  // 原调用/无真实解码仍限 800。只有本次可信截图与真实原生预算同时允许才扩大。
  const captureLimit = captureWidthCss !== undefined && Number.isFinite(captureWidthCss) && captureWidthCss > 0
    ? Math.min(DOCK_CAPTURE_WIDTH_CSS, captureWidthCss) : LEGACY_DOCK_CAPTURE_WIDTH_CSS;
  const width = Math.min(Math.floor(captureLimit), Math.max(0, Math.floor(widthBudget)));
  if (chromeWidth + itemPitch * (pinnedCount + runningCount) <= width) {
    return { kind: "fit", fixed: pinnedCount, running: runningCount, overflowFixed: 0, overflowRunning: 0 };
  }
  const required = chromeWidth + (pinnedCount + runningCount > 0 ? overflowWidth : 0);
  if (required > width) {
    // The pill itself can't fit. Do not silently pretend a zero-pin capacity solves narrow layout.
    return { kind: "compact-required", deficit: required - width };
  }
  const slots = Math.floor((width - required) / itemPitch);
  const running = Math.min(runningCount, slots);
  const fixed = Math.min(pinnedCount, slots - running);
  return {
    kind: "fit",
    fixed,
    running,
    overflowFixed: pinnedCount - fixed,
    overflowRunning: runningCount - running,
  };
}

// Pure viewport-fit gate (uses actual computed padding from .ds-dock-window).
// This is independent of whole-monitor budget and never used to determine icon count.
export function dockViewportFits(
  viewportWidth: number, viewportHeight: number, stageWidth: number, stageHeight: number,
  horizontalPadding: number, verticalPadding: number, roundingTolerance = 1,
): boolean {
  return [viewportWidth, viewportHeight, stageWidth, stageHeight, horizontalPadding, verticalPadding]
    .every(Number.isFinite)
    && viewportWidth > 0 && viewportHeight > 0 && stageWidth > 0 && stageHeight > 0
    && horizontalPadding >= 0 && verticalPadding >= 0
    && viewportWidth + roundingTolerance >= stageWidth + horizontalPadding
    && viewportHeight + roundingTolerance >= stageHeight + verticalPadding;
}
