//! Dock 固定项指针拖拽重排：按住固定应用左右拖动，邻位实时让位，松手提交新顺序。
//! 拖拽阈值 6px，避免普通点击触发排序；未固定运行中应用不参与重排。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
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
}

interface DragSession {
  id: string;
  pointerId: number;
  startX: number;
  active: boolean;
  initialOrder: string[];
}

export function useDockDrag({ apps, appsRef, disabled = false, onReorder }: DockDragOptions): DockDragState {
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const suppressClickRef = useRef(false);
  const dragRef = useRef<DragSession | null>(null);
  const orderRef = useRef<string[] | null>(null);
  const listenersRef = useRef<(() => void) | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const orderedApps = useMemo(() => sortDockByOrder(apps, dragOrder), [apps, dragOrder]);
  const orderedAppsRef = useRef(orderedApps);
  orderedAppsRef.current = orderedApps;

  const updateOrder = useCallback((next: string[] | null) => {
    orderRef.current = next;
    setDragOrder(next);
  }, []);

  useEffect(() => () => listenersRef.current?.(), []);

  const onPointerDown = useCallback(
    (app: DesktopShellApp, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (disabled || event.button !== 0 || !isPinnedDockApp(app)) return;
      const initialOrder = pinnedDockIds(orderedAppsRef.current);
      if (initialOrder.length < 2) return;
      const session: DragSession = {
        id: app.target_id,
        pointerId: event.pointerId,
        startX: event.clientX,
        active: false,
        initialOrder,
      };
      dragRef.current = session;
      const captureEl = event.currentTarget;
      try {
        captureEl.setPointerCapture(event.pointerId);
      } catch {
        // 指针捕获不可用时仍依赖窗口级监听；不阻断按压。
      }

      const handleMove = (ev: PointerEvent) => {
        if (ev.pointerId !== session.pointerId) return;
        if (!session.active) {
          if (Math.abs(ev.clientX - session.startX) < 6) return;
          session.active = true;
          setDraggingId(session.id);
          updateOrder(session.initialOrder);
        }
        const host = appsRef.current;
        if (!host) return;
        const hostRect = host.getBoundingClientRect();
        if (host.scrollWidth > host.clientWidth + 1) {
          if (ev.clientX < hostRect.left + 28) host.scrollLeft -= 14;
          else if (ev.clientX > hostRect.right - 28) host.scrollLeft += 14;
        }
        const buttons = Array.from(
          host.querySelectorAll<HTMLElement>('.ds-dock-btn[data-pinned="true"]'),
        ).filter((el) => el.dataset.dockId !== session.id);
        let target = 0;
        for (const el of buttons) {
          const rect = el.getBoundingClientRect();
          if (ev.clientX > rect.left + rect.width / 2) target += 1;
        }
        const current = orderRef.current ?? session.initialOrder;
        const next = moveDockId(current, session.id, target);
        if (!current.every((id, index) => id === next[index])) updateOrder(next);
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        window.removeEventListener("pointercancel", handleUp);
        try {
          if (captureEl.hasPointerCapture(session.pointerId)) {
            captureEl.releasePointerCapture(session.pointerId);
          }
        } catch {
          // 元素已卸载或捕获已释放时忽略。
        }
        if (listenersRef.current === cleanup) listenersRef.current = null;
      };

      const handleUp = (ev?: PointerEvent) => {
        if (ev && ev.pointerId !== session.pointerId) return;
        cleanup();
        dragRef.current = null;
        if (!session.active) return;
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 80);
        const finalOrder = orderRef.current ?? session.initialOrder;
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          updateOrder(null);
          setDraggingId(null);
        };
        try {
          Promise.resolve(onReorderRef.current(finalOrder))
            .catch(() => {})
            .finally(done);
        } catch {
          done();
        }
      };

      listenersRef.current?.();
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
      window.addEventListener("pointercancel", handleUp);
      listenersRef.current = cleanup;
    },
    [appsRef, disabled, updateOrder],
  );

  return { orderedApps, draggingId, suppressClickRef, onPointerDown };
}