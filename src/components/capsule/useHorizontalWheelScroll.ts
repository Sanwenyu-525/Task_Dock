//! 胶囊横向可滚行的统一鼠标滚轮行为。
//!
//! 桌面鼠标滚轮只有纵向 deltaY；把纵向滚动按像素转成 scrollLeft，用户在
//! `.cap-fs-quick` / `.cap-filters` / `.cap-inbox-kinds` / `.cap-seg--scroll`
//! 这类只横向溢出的行上不用按 Shift。触控板原生横滑（|deltaX| ≥ |deltaY|）、
//! Ctrl+滚轮缩放保持浏览器默认；滚到任一端且无法继续消费时放行外层滚动。
//! 监听器必须以 `{ passive: false }` 原生挂载：React 根节点的 wheel 监听是
//! passive 的，那里调用 preventDefault 不会生效。

import { useCallback, useEffect, useRef } from "react";

/** DOM_DELTA_LINE 一行折算的像素数（Chromium 默认行高约 16px）。 */
export const WHEEL_LINE_HEIGHT_PX = 16;

/** 亚像素滚动位置（缩放/DPI 下 scrollLeft 可为 349.6 / max 350）仍视为到边界。 */
export const WHEEL_EDGE_EPSILON_PX = 1;

/** 把滚轮事件归一化成横向像素增量；DOM_DELTA_PAGE 按容器可视宽度折算。 */
export function wheelDeltaY(
  event: Pick<WheelEvent, "deltaY" | "deltaMode">,
  pageWidth: number,
): number {
  if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return 0;
  if (event.deltaMode === 1) return event.deltaY * WHEEL_LINE_HEIGHT_PX;
  if (event.deltaMode === 2) return event.deltaY * Math.max(1, pageWidth);
  return event.deltaY;
}

/**
 * 给一个横向滚动容器挂 wheel 监听，返回卸载函数。
 *
 * 只在本次事件确实能改变 scrollLeft 时 preventDefault：已经滚到头时放行，
 * 不把外层列表/面板的纵向滚动卡住。
 */
export function attachHorizontalWheelScroll(node: HTMLElement): () => void {
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey) return; // 缩放留给浏览器
    const max = node.scrollWidth - node.clientWidth;
    if (max <= 1) return; // 没有横向溢出
    if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return; // 触控板原生横滑不拦
    const delta = wheelDeltaY(event, node.clientWidth);
    if (delta === 0) return;
    const current = node.scrollLeft;
    // 方向性边界（含亚像素）：已无法继续向该方向滚动时放行外层滚动
    if (delta > 0 && current >= max - WHEEL_EDGE_EPSILON_PX) return;
    if (delta < 0 && current <= WHEEL_EDGE_EPSILON_PX) return;
    const target = Math.min(max, Math.max(0, current + delta));
    if (target === current) return; // 已到边界：让纵向滚动继续冒泡
    event.preventDefault();
    node.scrollLeft = target;
  };
  node.addEventListener("wheel", onWheel, { passive: false });
  return () => node.removeEventListener("wheel", onWheel);
}

/**
 * React 回调 ref：元素挂载（含条件渲染后出现）即挂 wheel 监听，卸载即清理。
 * 返回的 ref 稳定，可直接塞进 `<div ref={ref}>`。
 */
export function useHorizontalWheelScroll<T extends HTMLElement>() {
  const cleanupRef = useRef<(() => void) | null>(null);
  const ref = useCallback((node: T | null) => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (node) cleanupRef.current = attachHorizontalWheelScroll(node);
  }, []);
  useEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    },
    [],
  );
  return ref;
}