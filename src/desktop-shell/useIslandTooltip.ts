//! 浮岛控件主题化提示气泡（`data-tip`，替代会弹出系统原生白框的 `title`）：
//! 在胶囊（scope）内代理监听 pointerover / pointerout，悬停延迟后显示气泡；
//! 并把气泡需要占用的舞台宽高交给调用方计入舞台，由窗口向上扩展承载。

import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useElementSize, type ElementSize } from "./useElementSize";
import { clampPopoverLeft } from "./dockModel";

/** 显示延迟：大于 Dock 悬停预览的 300ms，运行中应用的预览先接管时不出现双气泡。 */
export const TIP_DELAY_MS = 450;
/** 气泡底边到锚点顶边的距离（与原型 [data-tip]::after 的 calc(100% + 10px) 一致）。 */
const TIP_GAP = 10;
/** 气泡顶边与舞台顶边之间的余量（px）。 */
const TIP_SLACK = 2;
/** 舞台左右为气泡预留的边距（px），与弹层 24px 口径一致。 */
const TIP_SIDE_SLACK = 24;

export interface IslandTipAnchor {
  text: string;
  /** 锚点中心相对舞台中心的横向偏移（px）。 */
  anchorDx: number;
  /** 气泡底边到舞台底边的距离（px）。 */
  above: number;
}

export interface IslandTooltipState {
  tip: IslandTipAnchor | null;
  tipRef: RefObject<HTMLDivElement | null>;
  /** 气泡实测尺寸（未显示时为 0）。 */
  size: ElementSize;
  /** 气泡占用的舞台扩展宽/高（px）；为 0 表示无需扩展。 */
  extraW: number;
  extraH: number;
}

export interface UseIslandTooltipOptions {
  /** 提示代理的监听容器（浮岛胶囊 `.ds-island`）。 */
  scopeRef: RefObject<HTMLElement | null>;
  /** 舞台元素（用于计算锚点相对舞台的位置与向上扩展量）。 */
  stageRef: RefObject<HTMLElement | null>;
  /** 预览 / 拖拽等全局状态：立即隐藏并清掉待显示定时器。 */
  paused?: boolean;
  /**
   * 按锚点抑制：返回 true 的锚点不显示提示，且不影响其他锚点。
   * 用于 Dock 预览 / 右键菜单打开时只让位胶囊上的图标，弹层内条目仍可提示。
   */
  suppressed?: (anchor: HTMLElement) => boolean;
  delayMs?: number;
  /** Native lifecycle generation: pending or rendered tips from an earlier generation are invalid. */
  resetKey?: unknown;
}

/** 舞台内气泡定位：已测量按锚点中心夹在舞台内，未测量先居中隐藏等首帧尺寸。 */
export function islandTipStyle(
  tip: IslandTipAnchor | null,
  size: ElementSize,
  stageW: number,
): CSSProperties | undefined {
  if (!tip) return undefined;
  if (stageW > 0 && size.w > 0) {
    return { left: clampPopoverLeft(stageW, size.w, tip.anchorDx), bottom: tip.above };
  }
  return { left: "50%", bottom: tip.above, transform: "translateX(-50%)", visibility: "hidden" };
}

/**
 * 在 `scopeRef` 内为所有带 `data-tip` 的控件提供统一延迟气泡。
 * 调用方渲染 `<div ref={tipRef} className="ds-island-tip" style={tipStyle}>{tip.text}</div>`，
 * 并把 `extraW / extraH` 计入舞台尺寸（position: absolute 的气泡底边用 `tip.above`）。
 */
export function useIslandTooltip({
  scopeRef,
  stageRef,
  paused = false,
  suppressed,
  delayMs = TIP_DELAY_MS,
  resetKey,
}: UseIslandTooltipOptions): IslandTooltipState {
  const [rendered, setRendered] = useState<{ generation: unknown; anchor: IslandTipAnchor } | null>(null);
  const tip = !paused && rendered && Object.is(rendered.generation, resetKey) ? rendered.anchor : null;
  const resetRef = useRef(resetKey);
  resetRef.current = resetKey;
  const setTip = useCallback((anchor: IslandTipAnchor | null) => {
    setRendered(anchor ? { generation: resetRef.current, anchor } : null);
  }, []);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const suppressedRef = useRef(suppressed);
  suppressedRef.current = suppressed;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!paused) return;
    clearTimer();
    anchorRef.current = null;
    setTip(null);
  }, [paused, clearTimer, setTip]);

  useEffect(() => {
    clearTimer();
    anchorRef.current = null;
    setTip(null);
  }, [resetKey, clearTimer, setTip]);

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
      if (suppressedRef.current?.(anchor)) {
        anchorRef.current = null;
        return;
      }
      const generation = resetRef.current;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!Object.is(generation, resetRef.current) || pausedRef.current || anchorRef.current !== anchor || !anchor.isConnected) return;
        if (suppressedRef.current?.(anchor)) {
          anchorRef.current = null;
          return;
        }
        const stage = stageRef.current;
        const text = anchor.dataset.tip?.trim();
        if (!stage || !text) return;
        const stageRect = stage.getBoundingClientRect();
        const rect = anchor.getBoundingClientRect();
        if (stageRect.width <= 0 || stageRect.height <= 0 || rect.width <= 0 || rect.height <= 0) return;
        const anchorDx = rect.left + rect.width / 2 - (stageRect.left + stageRect.width / 2);
        // 取锚点当前视觉顶边（含 Dock 波浪放大），与原型 ::after 跟随按钮上移一致。
        const above = Math.max(0, Math.round(stageRect.bottom - rect.top + TIP_GAP));
        setTip({ text, anchorDx: Math.round(anchorDx), above });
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
    scope.addEventListener("pointerdown", onDown, true);
    return () => {
      scope.removeEventListener("pointerover", onOver);
      scope.removeEventListener("pointerout", onOut);
      scope.removeEventListener("pointerdown", onDown, true);
      clearTimer();
      anchorRef.current = null;
    };
  }, [scopeRef, stageRef, clearTimer, delayMs, setTip]);

  const size = useElementSize(tipRef, [tip?.text, tip?.anchorDx, tip?.above], { resetWhenEmpty: true });
  const measured = tip !== null && size.w > 0 && size.h > 0;
  return {
    tip,
    tipRef,
    size,
    extraW: measured ? size.w + TIP_SIDE_SLACK : 0,
    extraH: measured ? tip.above + size.h + TIP_SLACK : 0,
  };
}