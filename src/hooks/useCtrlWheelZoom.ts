//! Ctrl/⌘ + 滚轮缩放：内容区统一手势入口。
//!
//! React 的 `onWheel` 在根节点上以 passive 方式注册，`preventDefault()` 拦不住
//! WebView2 的整页缩放，所以这里必须自挂原生 non-passive 监听。
//! 一档滚轮累计 100 归一化像素触发一次（鼠标滚轮一格一次）；触摸板的小步滚动
//! 先累计再触发，不会碰一下就把字号 / 缩放推到底。
//!
//! 只接管 Ctrl/⌘ + 滚轮：普通滚轮与 Shift 横向滚动保持原生行为。

import { useLayoutEffect, useRef, type RefObject } from "react";

/** 1 放大、-1 缩小。 */
export type WheelZoomDirection = 1 | -1;

export interface CtrlWheelZoomOptions {
  /** 内容未就绪（加载 / 错误态）时传 false；元素挂载后再接上监听。 */
  enabled?: boolean;
  /** 累计多少归一化像素触发一次，默认 100（Windows 鼠标滚轮一格）。 */
  step?: number;
}

const DEFAULT_STEP = 100;
/** deltaMode=1（行）按常见的 16px 行高折算。 */
const LINE_HEIGHT = 16;

/**
 * 在 `targetRef` 元素上接管 Ctrl/⌘ + 滚轮：`direction=1` 放大、`-1` 缩小。
 * 接管时 `preventDefault()`，避免 WebView 把整个界面缩放掉。
 */
export function useCtrlWheelZoom(
  targetRef: RefObject<HTMLElement | null>,
  onZoom: (direction: WheelZoomDirection, event: WheelEvent) => void,
  { enabled = true, step = DEFAULT_STEP }: CtrlWheelZoomOptions = {},
): void {
  /** 监听只挂一次；回调用 ref 更新，状态变化不会重建 wheel 监听。 */
  const latest = useRef(onZoom);
  latest.current = onZoom;

  useLayoutEffect(() => {
    const element = targetRef.current;
    if (!element || !enabled) return;
    let accumulated = 0;

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        // 未按修饰键：交回原生滚动；清掉累计，避免两次手势之间串味。
        accumulated = 0;
        return;
      }
      const unit = event.deltaMode === 1 ? LINE_HEIGHT : event.deltaMode === 2 ? Math.max(1, element.clientHeight) : 1;
      const delta = event.deltaY * unit;
      if (!Number.isFinite(delta) || delta === 0) return;
      // 只接管 Ctrl/⌘ 滚轮：其余滚轮保留原生滚动。
      event.preventDefault();
      accumulated += delta;
      const stride = Math.max(1, step);
      if (Math.abs(accumulated) < stride) return;
      // 一次 wheel 事件最多推一档：组件的缩放回调走各自状态，不能假定同步重渲染。
      const direction: WheelZoomDirection = accumulated < 0 ? 1 : -1;
      accumulated += direction * stride;
      latest.current(direction, event);
    };

    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [targetRef, enabled, step]);
}
