//! Dock 纯函数：固定项判断、自定义顺序合并与拖拽槽位计算（不依赖 DOM / Tauri）。

import type { DesktopShellApp } from "../lib/bridge";

/** Dock 主区固定位容量：多出的固定项收进「更多固定应用」溢出菜单（对齐原型 v12）。 */
export const DOCK_VISIBLE_PINNED_CAPACITY = 8;

/** 是否来自任务栏固定项；缺省字段时按旧数据分类回退（运行中合成条目不参与重排）。 */
export function isPinnedDockApp(app: DesktopShellApp): boolean {
  if (typeof app.is_pinned === "boolean") return app.is_pinned;
  return app.category !== "运行中";
}

/** 拆分 Dock 展示：主区保留前 8 个固定位 + 未固定运行中应用，其余固定项进入溢出菜单。 */
export function splitDockForDisplay(
  apps: DesktopShellApp[],
  capacity = DOCK_VISIBLE_PINNED_CAPACITY,
): { visible: DesktopShellApp[]; overflow: DesktopShellApp[] } {
  const visible: DesktopShellApp[] = [];
  const overflow: DesktopShellApp[] = [];
  let pinnedCount = 0;
  for (const app of apps) {
    if (!isPinnedDockApp(app)) {
      visible.push(app);
      continue;
    }
    pinnedCount += 1;
    if (pinnedCount <= capacity) visible.push(app);
    else overflow.push(app);
  }
  return { visible, overflow };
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