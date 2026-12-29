//! 开始菜单固定项拖拽排序：Pointer 抬起跟手、邻位实时让位、落位回弹、Esc 取消。
//! 只计算顺序并交给调用方持久化；不直接读写后端。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { reorderPinnedIds } from "./shellModel";

interface TileRect {
  left: number;
  top: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

interface PendingDrag {
  id: string;
  pointerId: number;
  tile: HTMLElement;
  startX: number;
  startY: number;
}

interface ActiveDrag {
  id: string;
  tile: HTMLElement;
  startX: number;
  startY: number;
  tiles: HTMLElement[];
  baseOrder: string[];
  rects: TileRect[];
  origIndex: number;
  targetIndex: number;
}

interface PinDragView {
  id: string;
  dx: number;
  dy: number;
  targetIndex: number;
}

interface UseStartMenuPinDragOptions {
  gridRef: RefObject<HTMLDivElement | null>;
  onReorder: (nextOrder: string[], movedId: string, targetIndex: number) => void;
  onDragStart?: () => void;
  disabled?: boolean;
  scope?: string | null;
}

const DRAG_THRESHOLD = 6;
const NEIGHBOR_TRANSITION = "transform 0.18s cubic-bezier(0.2, 0.8, 0.3, 1)";

export function useStartMenuPinDrag({
  gridRef,
  onReorder,
  onDragStart,
  disabled = false,
  scope,
}: UseStartMenuPinDragOptions) {
  const [view, setView] = useState<PinDragView | null>(null);
  const pendingRef = useRef<PendingDrag | null>(null);
  const activeRef = useRef<ActiveDrag | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const callbacksRef = useRef({ onReorder, onDragStart });
  callbacksRef.current = { onReorder, onDragStart };

  const blockNextClick = useCallback((sticky: boolean) => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = null;
    if (sticky) return;
    suppressTimerRef.current = setTimeout(() => {
      suppressClickRef.current = false;
      suppressTimerRef.current = null;
    }, 60);
  }, []);

  const consumeClick = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  }, []);

  const cancel = useCallback(() => {
    cancelRef.current?.();
  }, []);

  useEffect(() => {
    return () => {
      if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
      cancelRef.current?.();
    };
  }, []);

  useLayoutEffect(() => () => cancelRef.current?.(), [disabled, scope]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
      if (disabled) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (pendingRef.current || activeRef.current) return;
      const tile = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      if (suppressTimerRef.current) {
        clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
      suppressClickRef.current = false;
      pendingRef.current = { id, pointerId, tile, startX, startY };

      let active: ActiveDrag | null = null;

      const onMove = (nativeEvent: PointerEvent) => {
        if (nativeEvent.pointerId !== pointerId) return;
        if (!active) {
          const dx = nativeEvent.clientX - startX;
          const dy = nativeEvent.clientY - startY;
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
          pendingRef.current = null;
          const grid = gridRef.current;
          if (!grid) {
            cleanup();
            return;
          }
          const tiles = Array.from(grid.querySelectorAll<HTMLElement>("[data-pin-tile]"));
          const baseOrder = tiles.map((element) => element.dataset.pinTile ?? "");
          const origIndex = baseOrder.indexOf(id);
          if (origIndex < 0) {
            cleanup();
            return;
          }
          const rects = tiles.map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              cx: rect.left + rect.width / 2,
              cy: rect.top + rect.height / 2,
            };
          });
          active = {
            id,
            tile,
            startX,
            startY,
            tiles,
            baseOrder,
            rects,
            origIndex,
            targetIndex: origIndex,
          };
          activeRef.current = active;
          callbacksRef.current.onDragStart?.();
          tile.classList.add("is-dragging");
          tile.setAttribute("aria-grabbed", "true");
          grid.classList.add("is-reordering");
          document.body.classList.add("ds-menu-pin-dragging");
        }
        const dx = nativeEvent.clientX - startX;
        const dy = nativeEvent.clientY - startY;
        let targetIndex = active.targetIndex;
        let best = Number.POSITIVE_INFINITY;
        active.rects.forEach((rect, index) => {
          const distance = Math.hypot(nativeEvent.clientX - rect.cx, nativeEvent.clientY - rect.cy);
          if (distance < best) {
            best = distance;
            targetIndex = index;
          }
        });
        targetIndex = Math.max(0, Math.min(active.baseOrder.length - 1, targetIndex));
        active.targetIndex = targetIndex;
        setView({ id: active.id, dx, dy, targetIndex });
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKeyDown, true);
        if (active) {
          active.tile.classList.remove("is-dragging");
          active.tile.removeAttribute("aria-grabbed");
          gridRef.current?.classList.remove("is-reordering");
          document.body.classList.remove("ds-menu-pin-dragging");
          activeRef.current = null;
          active = null;
        }
        pendingRef.current = null;
        cancelRef.current = null;
        setView(null);
      };

      const onUp = (nativeEvent: PointerEvent) => {
        if (nativeEvent.pointerId !== pointerId) return;
        const current = active;
        if (!current) {
          cleanup();
          return;
        }
        const floating = current.tile.getBoundingClientRect();
        const moved = current.targetIndex !== current.origIndex;
        const movedId = current.id;
        const nextOrder = reorderPinnedIds(current.baseOrder, movedId, current.targetIndex);
        cleanup();
        // 已激活拖拽即须抑制松手 click，包括最终落回原格、不产生重排的情况。
        blockNextClick(false);
        if (!moved) return;
        callbacksRef.current.onReorder(nextOrder, movedId, current.targetIndex);
        // 落位回弹：从松手时的浮起位置动画回到新格子；jsdom 无 animate 时跳过。
        requestAnimationFrame(() => {
          const grid = gridRef.current;
          if (!grid) return;
          const nextTile = Array.from(grid.querySelectorAll<HTMLElement>("[data-pin-tile]")).find(
            (element) => element.dataset.pinTile === movedId,
          );
          if (!nextTile || typeof nextTile.animate !== "function") return;
          const nextRect = nextTile.getBoundingClientRect();
          const dx = floating.left + floating.width / 2 - (nextRect.left + nextRect.width / 2);
          const dy = floating.top + floating.height / 2 - (nextRect.top + nextRect.height / 2);
          if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
          nextTile.animate(
            [
              { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(1.06)` },
              { transform: "translate3d(0, 0, 0) scale(1)" },
            ],
            { duration: 220, easing: "cubic-bezier(.22, 1, .36, 1)" },
          );
        });
      };

      const onCancel = (nativeEvent: PointerEvent) => {
        if (nativeEvent.pointerId !== pointerId) return;
        if (active) blockNextClick(true);
        cleanup();
      };

      const onKeyDown = (nativeEvent: KeyboardEvent) => {
        if (nativeEvent.key !== "Escape" || !active) return;
        nativeEvent.preventDefault();
        nativeEvent.stopPropagation();
        blockNextClick(true);
        cleanup();
      };

      cancelRef.current = () => {
        if (active) blockNextClick(true);
        cleanup();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyDown, true);
    },
    [blockNextClick, gridRef, disabled],
  );

  const getTileStyle = useCallback(
    (id: string): CSSProperties | undefined => {
      const currentView = view;
      const active = activeRef.current;
      if (!currentView || !active) return undefined;
      if (id === currentView.id) {
        return {
          transform: `translate3d(${currentView.dx.toFixed(2)}px, ${currentView.dy.toFixed(2)}px, 0) scale(1.06)`,
          transition: "none",
          zIndex: 4,
          position: "relative",
          willChange: "transform",
        };
      }
      const fromIndex = active.baseOrder.indexOf(id);
      const slot = reorderPinnedIds(
        active.baseOrder,
        currentView.id,
        currentView.targetIndex,
      );
      const toIndex = slot.indexOf(id);
      if (fromIndex < 0 || toIndex < 0) return undefined;
      const from = active.rects[fromIndex];
      const to = active.rects[toIndex];
      const x = to.left - from.left;
      const y = to.top - from.top;
      if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) {
        return { transition: NEIGHBOR_TRANSITION };
      }
      return {
        transform: `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`,
        transition: NEIGHBOR_TRANSITION,
      };
    },
    [view],
  );

  return {
    draggingId: view?.id ?? null,
    onPointerDown,
    getTileStyle,
    consumeClick,
    cancel,
  };
}
