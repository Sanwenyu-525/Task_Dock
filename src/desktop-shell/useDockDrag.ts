//! Dock 固定项指针拖拽重排：按住固定应用左右拖动，抬起跟手、邻位实时让位、落位回弹、
//! Esc / 取消时回原位；松手才提交新顺序。拖拽阈值 7px，未固定运行中应用不参与重排。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { DesktopShellApp } from "../lib/bridge";
import { isPinnedDockApp, moveDockId, pinnedDockIds, sortDockByOrder } from "./dockModel";

interface DockDragOptions {
  apps: DesktopShellApp[];
  appsRef: RefObject<HTMLElement | null>;
  disabled?: boolean;
  onReorder: (pinnedIds: string[]) => Promise<void> | void;
}

export interface DockDragState {
  orderedApps: DesktopShellApp[];
  draggingId: string | null;
  suppressClickRef: { current: boolean };
  onPointerDown: (app: DesktopShellApp, event: ReactPointerEvent<HTMLButtonElement>) => void;
  getButtonStyle: (id: string) => CSSProperties | undefined;
}

interface PendingDrag {
  id: string;
  pointerId: number;
  button: HTMLButtonElement;
  startX: number;
  startY: number;
  initialOrder: string[];
}

interface ActiveDrag {
  id: string;
  pointerId: number;
  button: HTMLButtonElement;
  startX: number;
  startY: number;
  initialOrder: string[];
  baseOrder: string[];
  originIndex: number;
  targetIndex: number;
  centers: number[];
  startCenter: number;
  step: number;
  startScrollLeft: number;
  layoutButtons: HTMLElement[];
  measuredLayout: boolean;
}

interface DragView {
  id: string;
  dx: number;
  dy: number;
  targetIndex: number;
}

const DRAG_THRESHOLD = 7;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function useDockDrag({ apps, appsRef, disabled = false, onReorder }: DockDragOptions): DockDragState {
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [view, setView] = useState<DragView | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PendingDrag | null>(null);
  const activeRef = useRef<ActiveDrag | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const orderedApps = useMemo(() => sortDockByOrder(apps, dragOrder), [apps, dragOrder]);
  const orderedAppsRef = useRef(orderedApps);
  orderedAppsRef.current = orderedApps;

  const updateOrder = useCallback((next: string[] | null) => {
    setDragOrder(next);
  }, []);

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

  useEffect(() => {
    return () => {
      if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
      cancelRef.current?.();
    };
  }, []);

  const getButtonStyle = useCallback(
    (id: string): CSSProperties | undefined => {
      const active = activeRef.current;
      if (!view || !active) return undefined;
      if (id === view.id) {
        return {
          transform: `translate3d(${view.dx.toFixed(2)}px, ${view.dy.toFixed(2)}px, 0) scale(1.12)`,
        };
      }
      const fromIndex = active.baseOrder.indexOf(id);
      if (fromIndex < 0) return undefined;
      const slot = moveDockId(active.baseOrder, view.id, view.targetIndex);
      const toIndex = slot.indexOf(id);
      if (toIndex < 0 || toIndex === fromIndex) return undefined;
      const x = active.centers[toIndex] - active.centers[fromIndex];
      if (Math.abs(x) < 0.5) return undefined;
      return { transform: `translate3d(${x.toFixed(2)}px, 0, 0)` };
    },
    [view],
  );

  const onPointerDown = useCallback(
    (app: DesktopShellApp, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (disabled || event.button !== 0 || !isPinnedDockApp(app)) return;
      if (pendingRef.current || activeRef.current) return;
      const initialOrder = pinnedDockIds(orderedAppsRef.current);
      if (initialOrder.length < 2) return;

      if (suppressTimerRef.current) {
        clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
      suppressClickRef.current = false;

      const button = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = Number.isFinite(event.clientX) ? event.clientX : 0;
      const startY = Number.isFinite(event.clientY) ? event.clientY : 0;
      pendingRef.current = { id: app.target_id, pointerId, button, startX, startY, initialOrder };
      try {
        button.setPointerCapture(pointerId);
      } catch {
        // 指针捕获不可用时仍依赖窗口级监听；不阻断按压。
      }

      let active: ActiveDrag | null = null;

      const cleanup = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        window.removeEventListener("pointercancel", handleCancel);
        window.removeEventListener("keydown", handleKeyDown, true);
        window.removeEventListener("blur", handleBlur);
        try {
          if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
        } catch {
          // 元素已卸载或捕获已释放时忽略。
        }
        activeRef.current = null;
        active = null;
        pendingRef.current = null;
        cancelRef.current = null;
        setView(null);
      };

      const handleMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (!active) {
          const dx = (Number.isFinite(ev.clientX) ? ev.clientX : startX) - startX;
          const dy = (Number.isFinite(ev.clientY) ? ev.clientY : startY) - startY;
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
          const host = appsRef.current;
          if (!host) {
            cleanup();
            return;
          }
          const buttons = Array.from(
            host.querySelectorAll<HTMLElement>('.ds-dock-btn[data-pinned="true"]'),
          );
          const baseOrder = buttons.map((el) => el.dataset.dockId ?? "");
          const originIndex = baseOrder.indexOf(app.target_id);
          if (originIndex < 0) {
            cleanup();
            return;
          }
          const hostLeftInParent = host.offsetLeft;
          const centers = buttons.map((el) => {
            const layoutLeft = el.offsetLeft - hostLeftInParent;
            return layoutLeft + el.offsetWidth / 2;
          });
          const firstCenter = centers[0] ?? 0;
          const lastCenter = centers[centers.length - 1] ?? firstCenter;
          const measuredStep = centers.length > 1 ? (lastCenter - firstCenter) / (centers.length - 1) : 0;
          active = {
            id: app.target_id,
            pointerId,
            button,
            startX,
            startY,
            initialOrder,
            baseOrder,
            originIndex,
            targetIndex: originIndex,
            centers,
            startCenter: centers[originIndex] ?? firstCenter,
            // jsdom 无布局时所有 offset 都是 0，回退到 46px 磁贴 + 3px 间距。
            step: measuredStep > 0 ? measuredStep : (button.offsetWidth || 46) + 3,
            startScrollLeft: host.scrollLeft,
            layoutButtons: buttons,
            measuredLayout: measuredStep > 0,
          };
          activeRef.current = active;
        }
        ev.preventDefault();

        const host = appsRef.current;
        if (host && host.scrollWidth > host.clientWidth + 1) {
          const hostRect = host.getBoundingClientRect();
          if (ev.clientX < hostRect.left + 28) host.scrollLeft -= 14;
          else if (ev.clientX > hostRect.right - 28) host.scrollLeft += 14;
        }
        const dx = (Number.isFinite(ev.clientX) ? ev.clientX : active.startX) - active.startX;
        const dy = clamp(((Number.isFinite(ev.clientY) ? ev.clientY : active.startY) - active.startY) * 0.55, -24, 24) - 7;
        const scrollDelta = host ? host.scrollLeft - active.startScrollLeft : 0;
        const center = active.startCenter + dx + scrollDelta;
        let targetIndex: number;
        if (active.measuredLayout) {
          targetIndex = clamp(
            Math.round((center - (active.centers[0] ?? 0)) / active.step),
            0,
            active.baseOrder.length - 1,
          );
        } else {
          // 无布局环境（jsdom）沿用指针越过各磁贴中心的计数逻辑。
          const pointerX = dx + active.startX;
          const maxIndex = active.baseOrder.length - 1;
          targetIndex = active.layoutButtons.filter((el) => {
            const rect = el.getBoundingClientRect();
            return pointerX > rect.left + rect.width / 2;
          }).length;
          targetIndex = clamp(targetIndex, 0, maxIndex);
        }
        active.targetIndex = targetIndex;
        setView({ id: active.id, dx, dy, targetIndex });
      };

      const handleUp = (ev?: PointerEvent) => {
        if (ev && ev.pointerId !== pointerId) return;
        const current = active;
        if (!current) {
          cleanup();
          return;
        }
        const floatingRect = current.button.getBoundingClientRect();
        const moved = current.targetIndex !== current.originIndex;
        const movedId = current.id;
        const nextOrder = moveDockId(current.initialOrder, movedId, current.targetIndex);
        cleanup();
        blockNextClick(false);
        if (!moved) return;
        updateOrder(nextOrder);
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          updateOrder(null);
        };
        try {
          Promise.resolve(onReorderRef.current(nextOrder))
            .catch(() => {})
            .finally(done);
        } catch {
          done();
        }
        // 落位回弹：从松手时的浮起位置动画回到新槽位；jsdom 无 animate 时跳过。
        if (typeof requestAnimationFrame !== "function") return;
        requestAnimationFrame(() => {
          const host = appsRef.current;
          if (!host) return;
          const nextButton = Array.from(
            host.querySelectorAll<HTMLElement>('.ds-dock-btn[data-pinned="true"]'),
          ).find((el) => el.dataset.dockId === movedId);
          if (!nextButton || typeof nextButton.animate !== "function") return;
          const nextRect = nextButton.getBoundingClientRect();
          const dx = floatingRect.left + floatingRect.width / 2 - (nextRect.left + nextRect.width / 2);
          const dy = floatingRect.top + floatingRect.height / 2 - (nextRect.top + nextRect.height / 2);
          if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
          nextButton.animate(
            [
              { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(1.12)` },
              { transform: "translate3d(0, 0, 0) scale(1)" },
            ],
            { duration: 260, easing: "cubic-bezier(.22, 1, .36, 1)" },
          );
        });
      };

      const handleCancel = (ev?: PointerEvent) => {
        if (ev && ev.pointerId !== pointerId) return;
        if (active) blockNextClick(true);
        cleanup();
        updateOrder(null);
      };

      const handleKeyDown = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !active) return;
        ev.preventDefault();
        ev.stopPropagation();
        blockNextClick(true);
        cleanup();
        updateOrder(null);
      };

      const handleBlur = () => {
        if (!active) {
          cleanup();
          return;
        }
        blockNextClick(true);
        cleanup();
        updateOrder(null);
      };

      cancelRef.current = () => {
        if (active) blockNextClick(true);
        cleanup();
        updateOrder(null);
      };
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
      window.addEventListener("pointercancel", handleCancel);
      window.addEventListener("keydown", handleKeyDown, true);
      window.addEventListener("blur", handleBlur);
    },
    [appsRef, blockNextClick, disabled, updateOrder],
  );

  return {
    orderedApps,
    draggingId: view?.id ?? null,
    suppressClickRef,
    onPointerDown,
    getButtonStyle,
  };
}