//! 桌面层图标视图的空白区域拖拽框选：不干扰图标拖拽与按钮操作，
//! 左键移动超过阈值才进入框选；命中图标按 DOM 实际矩形交叠判定，支持 Ctrl/Shift 追加。

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";

const MARQUEE_THRESHOLD_PX = 4;
const CLICK_SUPPRESS_MS = 350;
const BLOCKED_SELECTOR =
  ".dli-item, button, a, input, textarea, select, .dli-menu, .dli-confirm, .dli-toast, .dli-banner, .dli-zone-head, [role='menuitem'], [role='button'], [contenteditable='true'], [contenteditable='']";
const ITEM_SELECTOR = '[data-testid="desktop-layer-desktop-item"][data-item-id]';

export interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Options {
  enabled: boolean;
  surfaceRef: RefObject<HTMLElement | null>;
  onStart: (additive: boolean) => void;
  onSelect: (ids: string[]) => void;
  onEnd: () => void;
}

function normalizeRect(x1: number, y1: number, x2: number, y2: number): MarqueeRect {
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

function intersects(
  a: { left: number; top: number; width: number; height: number },
  b: { left: number; top: number; width: number; height: number },
): boolean {
  return (
    a.left < b.left + b.width &&
    a.left + a.width > b.left &&
    a.top < b.top + b.height &&
    a.top + a.height > b.top
  );
}

export function useIconMarquee(options: Options) {
  const [rect, setRect] = useState<MarqueeRect | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressUntilRef = useRef(0);

  const cleanupListeners = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  useEffect(() => () => cleanupListeners(), [cleanupListeners]);

  const onSurfacePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!optionsRef.current.enabled || event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(BLOCKED_SELECTOR)) return;
      cleanupListeners();
      suppressUntilRef.current = 0;
      const startX = event.clientX;
      const startY = event.clientY;
      const additive = event.ctrlKey || event.metaKey || event.shiftKey;
      let active = false;

      const finish = (commit: boolean) => {
        if (active) {
          if (commit) suppressUntilRef.current = Date.now() + CLICK_SUPPRESS_MS;
          optionsRef.current.onEnd();
        }
        active = false;
        setRect(null);
        cleanupListeners();
      };

      const onMove = (moveEvent: PointerEvent) => {
        if ((moveEvent.buttons & 1) === 0) {
          finish(false);
          return;
        }
        if (!active) {
          const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
          if (distance < MARQUEE_THRESHOLD_PX) return;
          active = true;
          optionsRef.current.onStart(additive);
        }
        const next = normalizeRect(startX, startY, moveEvent.clientX, moveEvent.clientY);
        setRect(next);
        const surface = optionsRef.current.surfaceRef.current;
        if (!surface) return;
        const hits: string[] = [];
        surface.querySelectorAll<HTMLElement>(ITEM_SELECTOR).forEach((node) => {
          const itemRect = node.getBoundingClientRect();
          if (
            !intersects(next, {
              left: itemRect.left,
              top: itemRect.top,
              width: itemRect.width,
              height: itemRect.height,
            })
          ) {
            return;
          }
          const id = node.dataset.itemId;
          if (id) hits.push(id);
        });
        optionsRef.current.onSelect(hits);
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      const onBlur = () => finish(false);

      document.addEventListener("pointermove", onMove, { passive: true });
      document.addEventListener("pointerup", onUp, { passive: true });
      document.addEventListener("pointercancel", onCancel, { passive: true });
      window.addEventListener("blur", onBlur);
      cleanupRef.current = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onBlur);
      };
    },
    [cleanupListeners],
  );

  const shouldSuppressBlankClick = useCallback(() => {
    if (Date.now() > suppressUntilRef.current) return false;
    suppressUntilRef.current = 0;
    return true;
  }, []);

  return { rect, onSurfacePointerDown, shouldSuppressBlankClick };
}