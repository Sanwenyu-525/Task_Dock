//! 窗口内浮层提示（开始菜单 / 托盘面板 / 任务视图 / 通知横幅）：
//! 沿用 `data-tip` 约定与 `.ds-island-tip` 气泡外观，经 portal 渲染到 body 并以 fixed 定位，
//! 不改变窗口几何：上方放不下时自动翻到锚点下方，并水平夹紧在视口内。

import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useElementSize } from "./useElementSize";
import { TIP_DELAY_MS } from "./useIslandTooltip";

/** 气泡与锚点的间距（px），与浮岛气泡的 10px 口径一致。 */
const FLOAT_GAP = 10;
/** 气泡与视口四边的最小留白（px）。 */
const FLOAT_PAD = 8;

export type FloatingTipPlacement = "top" | "bottom";

export interface FloatingTipRect {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

export interface FloatingTipAnchor {
  text: string;
  /** 显示时读取的锚点视口矩形快照。 */
  rect: FloatingTipRect;
}

export interface FloatingTipPosition {
  left: number;
  top: number;
  placement: FloatingTipPlacement;
}

export interface FloatingTooltipState {
  tip: FloatingTipAnchor | null;
  tipRef: RefObject<HTMLDivElement | null>;
  style: CSSProperties | undefined;
  placement: FloatingTipPlacement;
}

/**
 * 计算视口内提示位置：优先放锚点上方；上方空间不足翻到下方；
 * 水平以锚点中心对齐并夹在视口内（极小窗口时允许压住锚点，但不越出视口）。
 */
export function computeFloatingTipPosition(
  anchor: FloatingTipRect,
  tip: { w: number; h: number },
  viewport: { w: number; h: number },
): FloatingTipPosition {
  const pad = FLOAT_PAD;
  const gap = FLOAT_GAP;
  let placement: FloatingTipPlacement = "top";
  let top = anchor.top - gap - tip.h;
  if (top < pad) {
    placement = "bottom";
    top = anchor.bottom + gap;
    const maxTop = Math.max(pad, viewport.h - pad - tip.h);
    if (top > maxTop) top = maxTop;
  }
  const center = anchor.left + anchor.width / 2;
  const maxLeft = Math.max(pad, viewport.w - pad - tip.w);
  const left = Math.min(maxLeft, Math.max(pad, center - tip.w / 2));
  return { left: Math.round(left), top: Math.round(top), placement };
}

export interface UseFloatingTooltipOptions {
  /** 提示代理的监听容器（该窗口的根节点）。 */
  scopeRef: RefObject<HTMLElement | null>;
  /** 全局暂停：立即隐藏并清掉待显示定时器。 */
  paused?: boolean;
  /** 内容切换标识（面板切换 / 横幅换条）：变化时收起残留气泡。 */
  resetKey?: unknown;
  delayMs?: number;
}

/** 在 `scopeRef` 内为所有带 `data-tip` 的控件提供视口级统一延迟气泡。 */
export function useFloatingTooltip({
  scopeRef,
  paused = false,
  resetKey,
  delayMs = TIP_DELAY_MS,
}: UseFloatingTooltipOptions): FloatingTooltipState {
  const [tip, setTip] = useState<FloatingTipAnchor | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // 全局暂停 / 内容切换：清掉待显示定时器与已显示气泡。
  useEffect(() => {
    if (!paused) return;
    clearTimer();
    anchorRef.current = null;
    setTip(null);
  }, [paused, clearTimer]);

  useEffect(() => {
    clearTimer();
    anchorRef.current = null;
    setTip(null);
  }, [resetKey, clearTimer]);

  useEffect(() => {
    const scope = scopeRef.current;
    if (!scope) return;
    const anchorOf = (target: EventTarget | null): HTMLElement | null => {
      const el = target instanceof Element ? (target as HTMLElement) : null;
      if (!el || typeof el.closest !== "function") return null;
      const anchor = el.closest<HTMLElement>("[data-tip]");
      return anchor && scope.contains(anchor) ? anchor : null;
    };
    const hide = () => {
      clearTimer();
      anchorRef.current = null;
      setTip(null);
    };
    const onOver = (event: PointerEvent) => {
      if (pausedRef.current) return;
      const anchor = anchorOf(event.target);
      if (!anchor || anchor === anchorRef.current) return;
      clearTimer();
      anchorRef.current = anchor;
      setTip(null);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (pausedRef.current || anchorRef.current !== anchor || !anchor.isConnected) return;
        const text = anchor.dataset.tip?.trim();
        if (!text) return;
        const r = anchor.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        setTip({ text, rect: { left: r.left, top: r.top, bottom: r.bottom, width: r.width } });
      }, delayMs);
    };
    const onOut = (event: PointerEvent) => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const related = event.relatedTarget as Node | null;
      if (related && anchor.contains(related)) return;
      hide();
    };
    const onDown = () => hide();
    scope.addEventListener("pointerover", onOver);
    scope.addEventListener("pointerout", onOut);
    document.addEventListener("pointerdown", onDown, true);
    // 列表滚动后锚点位置已变，直接收起比跟随更干净。
    window.addEventListener("scroll", onDown, true);
    window.addEventListener("resize", onDown);
    return () => {
      scope.removeEventListener("pointerover", onOver);
      scope.removeEventListener("pointerout", onOut);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("scroll", onDown, true);
      window.removeEventListener("resize", onDown);
      clearTimer();
      anchorRef.current = null;
    };
  }, [scopeRef, clearTimer, delayMs]);

  const size = useElementSize(tipRef, [tip?.text, tip?.rect.left, tip?.rect.top, tip?.rect.bottom], {
    resetWhenEmpty: true,
  });
  const measured = tip !== null && size.w > 0 && size.h > 0;
  const position =
    measured && typeof window !== "undefined"
      ? computeFloatingTipPosition(tip.rect, size, { w: window.innerWidth, h: window.innerHeight })
      : null;
  let style: CSSProperties | undefined;
  if (tip) {
    style = position
      ? { left: position.left, top: position.top }
      : { left: 0, top: 0, visibility: "hidden" };
  }
  return { tip, tipRef, style, placement: position?.placement ?? "top" };
}

/** 浮层提示气泡：portal 到 body，避免被面板的 overflow / transform 裁剪。 */
export function FloatingTooltip({ state }: { state: FloatingTooltipState }) {
  if (!state.tip) return null;
  return createPortal(
    <div
      ref={state.tipRef}
      className="ds-island-tip is-floating"
      data-placement={state.placement}
      role="tooltip"
      style={state.style}
    >
      {state.tip.text}
    </div>,
    document.body,
  );
}