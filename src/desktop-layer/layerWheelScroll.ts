//! 桌面层窗口的滚轮滚动桥。
//!
//! 桌面层窗口挂在壁纸层，收不到系统直接投递的滚轮：`tauri-plugin-wallpaper` 4.1.0 在
//! 光标位置对页面元素派发脚本 `WheelEvent`（`isTrusted === false`）。浏览器不会为脚本
//! 派发的事件执行默认滚动，`overflow-y: auto` 的分区图标网格（`.dli-grid`）、右键菜单
//! （`.dli-menu`）与状态面板（`.dl-status-panel`）因此滚不动。
//! 本模块只接管这类脚本事件：沿光标下元素向上找最近的滚动容器并累加滚动增量，落点在分区
//! 标题 / 内边距 / 卡片间隙时回落到该分区的图标网格。真实滚轮事件（`isTrusted === true`，
//! 例如桌面舱普通窗口）保持浏览器默认滚动，不重复处理。

import { useEffect } from "react";

const LINE_DELTA_PX = 16;
const OVERLAY_PX = 1;

function allowsScroll(overflow: string): boolean {
  return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}

function canScrollY(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.scrollHeight <= el.clientHeight + OVERLAY_PX) return false;
  return allowsScroll(getComputedStyle(el).overflowY);
}

function canScrollX(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.scrollWidth <= el.clientWidth + OVERLAY_PX) return false;
  return allowsScroll(getComputedStyle(el).overflowX);
}

/** 光标下元素（或其祖先）中第一个可滚动容器；不判断方向时为任一方向。 */
export function resolveWheelScroller(
  target: EventTarget | null,
  deltaX: number,
  deltaY: number,
): HTMLElement | null {
  const start = target instanceof Element ? target : null;
  if (!start) return null;
  for (let el: Element | null = start; el && el !== document.documentElement; el = el.parentElement) {
    if ((deltaY !== 0 && canScrollY(el)) || (deltaX !== 0 && canScrollX(el))) {
      return el as HTMLElement;
    }
  }
  // 落点不是滚动容器（分区标题、内边距、卡片间隙）时，滚动光标所在分区的图标网格。
  if (deltaY !== 0) {
    const grid = start.closest(".dli-zone")?.querySelector<HTMLElement>(".dli-grid") ?? null;
    if (grid && canScrollY(grid)) return grid;
  }
  return null;
}

function scaledDelta(event: WheelEvent): { x: number; y: number } {
  let unit = 1;
  if (event.deltaMode === 1) unit = LINE_DELTA_PX;
  else if (event.deltaMode === 2) unit = Math.max(1, window.innerHeight || 0);
  return { x: event.deltaX * unit, y: event.deltaY * unit };
}

/**
 * 处理一次滚轮事件；返回是否实际滚动了容器。
 * 只处理脚本派发（`isTrusted === false`）且未被其它处理消费的事件。
 */
export function applyLayerWheelScroll(event: WheelEvent): boolean {
  if (event.isTrusted || event.defaultPrevented) return false;
  const { x, y } = scaledDelta(event);
  if (x === 0 && y === 0) return false;
  let scrolled = false;
  if (y !== 0) {
    const scroller = resolveWheelScroller(event.target, 0, y);
    if (scroller) {
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const next = Math.min(max, Math.max(0, scroller.scrollTop + y));
      if (next !== scroller.scrollTop) {
        scroller.scrollTop = next;
        scrolled = true;
      }
    }
  }
  if (x !== 0) {
    const scroller = resolveWheelScroller(event.target, x, 0);
    if (scroller) {
      const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
      const next = Math.min(max, Math.max(0, scroller.scrollLeft + x));
      if (next !== scroller.scrollLeft) {
        scroller.scrollLeft = next;
        scrolled = true;
      }
    }
  }
  return scrolled;
}

/** 挂载窗口级滚轮监听：桌面层页面生命周期内生效，卸载即移除。 */
export function useLayerWheelScroll(): void {
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      applyLayerWheelScroll(event);
    };
    // 不调用 preventDefault，保持 passive 监听。
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);
}