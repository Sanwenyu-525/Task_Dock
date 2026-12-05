//! 指针拖拽平移：给「自己滚动的容器」补上「按住拖动 = 移动画面」。
//!
//! 为什么需要：图片放大、PDF 放大后内容会溢出滚动容器，但现有渲染器只提供滚动条，
//! 按住内容拖动没有任何反应。这里把左键拖动映射到 `scrollLeft/scrollTop`，不改缩放
//! 模型，也不引入第二套 transform 视口。
//!
//! 边界：
//! - 只接管鼠标 / 笔的左键；触摸交给系统原生惯性滚动，避免两套滚动打架。
//! - 起手先判溢出，不溢出不建会话：普通单击、双击不会被指针捕获改写 target。
//! - 位移小于阈值视为点击抖动；越过阈值后才置 `movedRef`，供双击等点击语义守卫。
//! - 滚动按**增量**写回：缩放锚点回填、PDF 翻页回零等外部滚动修改可以叠加，
//!   不会拿一次性基准把画面拽回旧位置。
//! - 全部走 React 事件属性 + 指针捕获，不挂 window 监听；组件卸载时捕获自动释放。

import { useRef, type PointerEvent as ReactPointerEvent } from "react";

/** 指针移动超过该距离才算「拖动」，否则按点击处理（像素）。 */
const DEFAULT_THRESHOLD = 4;

export interface PointerPanOptions {
  /** 判定为拖动的累计位移阈值，默认 4px。 */
  threshold?: number;
}

export interface PointerPanResult {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
  /** 最近一次起手后是否真的拖动过；每次主键按下都会重置。 */
  movedRef: { current: boolean };
}

interface PanSession {
  pointerId: number;
  lastX: number;
  lastY: number;
  /** 起手以来的累计位移，用于阈值判定（单次 event 的 delta 可能很小）。 */
  distance: number;
  moved: boolean;
}

/** 释放捕获并用一次会话结束收尾；`pointerId` 不匹配或没有会话时是空操作。 */
function finish(element: HTMLElement | null, session: PanSession, release: boolean): void {
  if (element) {
    delete element.dataset.panning;
    if (release && element.hasPointerCapture?.(session.pointerId)) {
      element.releasePointerCapture?.(session.pointerId);
    }
  }
}

/**
 * 可滚动容器的拖拽平移手势。把返回的五个 handler 挂到同一个滚动容器上即可；
 * 容器必须自身 `overflow: auto|scroll`（滚动由容器负责，手势不接管子项的滚轮/选择语义）。
 */
export function usePointerPanScroll({ threshold = DEFAULT_THRESHOLD }: PointerPanOptions = {}): PointerPanResult {
  const sessionRef = useRef<PanSession | null>(null);
  const movedRef = useRef(false);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if (event.pointerType === "touch") return;
    if (event.isPrimary === false) return;
    // 多指针/连按：已有会话时不重新起手，避免覆盖起点。
    if (sessionRef.current) return;

    // 每次主键按下都重置：上一次拖拽不应影响本次双击/单击语义。
    movedRef.current = false;

    const element = event.currentTarget;
    const overflowX = element.scrollWidth > element.clientWidth + 1;
    const overflowY = element.scrollHeight > element.clientHeight + 1;
    // 没有可滚动的部分就不接管：不捕获指针，点击/双击的 target 保持原样。
    if (!overflowX && !overflowY) return;

    sessionRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
      distance: 0,
      moved: false,
    };
    element.dataset.panning = "true";
    element.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || event.pointerId !== session.pointerId) return;

    const dx = event.clientX - session.lastX;
    const dy = event.clientY - session.lastY;
    session.lastX = event.clientX;
    session.lastY = event.clientY;
    if (dx === 0 && dy === 0) return;
    session.distance += Math.abs(dx) + Math.abs(dy);
    if (!session.moved && session.distance < Math.max(1, threshold)) return;
    session.moved = true;
    movedRef.current = true;

    // 增量滚动：外部（缩放锚点、翻页回零）同时改滚动时不会互相覆盖。
    const element = event.currentTarget;
    element.scrollLeft -= dx;
    element.scrollTop -= dy;
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    sessionRef.current = null;
    // 浏览器在 pointerup 后会自动释放捕获，这里显式释放要先用 hasPointerCapture 守卫。
    finish(event.currentTarget, session, true);
  };

  const onPointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    sessionRef.current = null;
    finish(event.currentTarget, session, true);
  };

  const onLostPointerCapture = (event: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    sessionRef.current = null;
    finish(event.currentTarget, session, false);
  };

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture, movedRef };
}
