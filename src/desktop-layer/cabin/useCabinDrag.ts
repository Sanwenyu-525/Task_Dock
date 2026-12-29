//! 桌面舱指针拖拽手势：分区内拖到文件前/后排序，或拖到左侧分区按钮改归类。
//!
//! 不用 HTML5 `draggable`，也不使用 `setPointerCapture`（与图标视图拖出手势一致）；
//! 左键按住移动超过阈值才进入拖拽，松手按命中落点执行，未命中不产生副作用；
//! 拖拽后短暂吞掉 click，避免触发选中/打开。

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { DesktopFileItem, DesktopFiles } from "../../lib/bridge/desktopLayer";
import { hasPartition, partitionGestureChanged } from "../partitionCatalog";
import type { CabinZone } from "./cabinModel";
import {
  canMoveIntoFolder,
  overrideKey,
  placementFromPointer,
  resolveViewPrefs,
  type DragPlacement,
} from "../iconSurfaceModel";

const DRAG_THRESHOLD_PX = 5;
const CLICK_SUPPRESS_MS = 350;

export type CabinDragTarget =
  | { kind: "reorder"; target: DesktopFileItem; placement: DragPlacement }
  | { kind: "folder"; target: DesktopFileItem }
  | { kind: "zone"; zone: CabinZone }
  | { kind: "shelf" };

export interface CabinDragState {
  item: DesktopFileItem;
  paths: string[];
  target: CabinDragTarget | null;
  overZone: CabinZone | null;
  overShelf: boolean;
}

interface Options {
  files: DesktopFiles | null;
  enabled: boolean;
  resolvePaths: (item: DesktopFileItem) => string[];
  onReorder: (paths: string[], target: DesktopFileItem, placement: DragPlacement) => void;
  onMoveFolder: (paths: string[], folder: DesktopFileItem) => void;
  onMoveZone: (paths: string[], zone: CabinZone) => void;
  onShelf: (paths: string[]) => void;
  onDragOut: (paths: string[]) => void;
  onStaleLayout?: () => void;
}

interface PendingDrag {
  item: DesktopFileItem;
  pointerId: number;
  x: number;
  y: number;
  paths: string[];
}

function isOutsideWindow(x: number, y: number): boolean {
  return x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight;
}

function dragExtras(target: CabinDragTarget | null): {
  overZone: CabinZone | null;
  overShelf: boolean;
} {
  return {
    overZone: target?.kind === "zone" ? target.zone : null,
    overShelf: target?.kind === "shelf",
  };
}

function resolveDropTarget(
  node: EventTarget | null,
  drag: CabinDragState,
  files: DesktopFiles | null,
  x: number,
  y: number,
): CabinDragTarget | null {
  const element = node instanceof Element ? node : null;
  const drop = element?.closest<HTMLElement>("[data-drop-role]");
  if (!drop) return null;
  const role = drop.dataset.dropRole;
  if (role === "shelf") return { kind: "shelf" };
  if (role === "zone") {
    const zone = drop.dataset.zone;
    return hasPartition(files, zone) ? { kind: "zone", zone } : null;
  }
  if (role !== "item") return null;
  const item = (files?.items ?? []).find((entry) => entry.id === drop.dataset.itemId);
  if (!item) return null;
  const draggedKeys = new Set(drag.paths.map(overrideKey));
  if (draggedKeys.has(overrideKey(item.path))) return null;
  if (item.is_dir && canMoveIntoFolder(drag.paths, item)) {
    return { kind: "folder", target: item };
  }
  if (item.zone !== drag.item.zone) return { kind: "zone", zone: item.zone };
  if (resolveViewPrefs(files).auto_arrange) return null;
  const rect = drop.getBoundingClientRect();
  return {
    kind: "reorder",
    target: item,
    placement: placementFromPointer(rect, x, y),
  };
}

export function useCabinDrag(options: Options) {
  const [drag, setDrag] = useState<CabinDragState | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const pendingRef = useRef<PendingDrag | null>(null);
  const dragRef = useRef<CabinDragState | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressRef = useRef<{ id: string; until: number } | null>(null);

  const cleanupListeners = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  const reset = useCallback(() => {
    pendingRef.current = null;
    dragRef.current = null;
    setDrag(null);
    cleanupListeners();
  }, [cleanupListeners]);

  useEffect(() => () => reset(), [reset]);

  const suppressClick = (id: string) => {
    suppressRef.current = { id, until: Date.now() + CLICK_SUPPRESS_MS };
  };

  const shouldSuppressClick = useCallback((itemId?: string) => {
    const suppress = suppressRef.current;
    if (!suppress || Date.now() > suppress.until) {
      if (suppress) suppressRef.current = null;
      return false;
    }
    if (itemId && suppress.id !== itemId) return false;
    suppressRef.current = null;
    return true;
  }, []);

  const onItemPointerDown = useCallback(
    (item: DesktopFileItem, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (!optionsRef.current.enabled || event.button !== 0) return;
      cleanupListeners();
      const source = optionsRef.current.files;
      const paths = optionsRef.current.resolvePaths(item);
      if (paths.length === 0) return;
      pendingRef.current = {
        item,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        paths,
      };

      const finishDragOut = (paths: string[]) => {
        reset();
        optionsRef.current.onDragOut(paths);
      };

      const onMove = (moveEvent: PointerEvent) => {
        const active = dragRef.current;
        if (active) {
          if ((moveEvent.buttons & 1) === 0) {
            reset();
            return;
          }
          if (isOutsideWindow(moveEvent.clientX, moveEvent.clientY)) {
            suppressClick(active.item.id);
            finishDragOut(active.paths);
            return;
          }
          const target = resolveDropTarget(
            moveEvent.target,
            active,
            optionsRef.current.files,
            moveEvent.clientX,
            moveEvent.clientY,
          );
          const next: CabinDragState = {
            ...active,
            target,
            ...dragExtras(target),
          };
          dragRef.current = next;
          setDrag(next);
          return;
        }
        const pending = pendingRef.current;
        if (!pending || moveEvent.pointerId !== pending.pointerId) return;
        if ((moveEvent.buttons & 1) === 0) {
          reset();
          return;
        }
        const distance = Math.hypot(moveEvent.clientX - pending.x, moveEvent.clientY - pending.y);
        if (distance < DRAG_THRESHOLD_PX) return;
        const started: CabinDragState = {
          item: pending.item,
          paths: pending.paths,
          target: null,
          overZone: null,
          overShelf: false,
        };
        pendingRef.current = null;
        if (isOutsideWindow(moveEvent.clientX, moveEvent.clientY)) {
          dragRef.current = started;
          setDrag(started);
          suppressClick(pending.item.id);
          finishDragOut(started.paths);
          return;
        }
        started.target = resolveDropTarget(
          moveEvent.target,
          started,
          optionsRef.current.files,
          moveEvent.clientX,
          moveEvent.clientY,
        );
        Object.assign(started, dragExtras(started.target));
        dragRef.current = started;
        setDrag(started);
      };

      const onLeave = () => {
        const active = dragRef.current;
        if (!active) return;
        suppressClick(active.item.id);
        finishDragOut(active.paths);
      };

      const onUp = () => {
        const active = dragRef.current;
        if (!active) {
          reset();
          return;
        }
        const target = active.target;
        cleanupListeners();
        dragRef.current = null;
        setDrag(null);
        suppressClick(active.item.id);
        if (!target) return;
        if ((target.kind === "reorder" || target.kind === "zone") &&
            (partitionGestureChanged(source, optionsRef.current.files) ||
             (target.kind === "zone" && !hasPartition(optionsRef.current.files, target.zone)))) {
          optionsRef.current.onStaleLayout?.();
          return;
        }
        if (target.kind === "reorder") {
          optionsRef.current.onReorder(active.paths, target.target, target.placement);
        } else if (target.kind === "folder") {
          optionsRef.current.onMoveFolder(active.paths, target.target);
        } else if (target.kind === "shelf") {
          optionsRef.current.onShelf(active.paths);
        } else {
          optionsRef.current.onMoveZone(active.paths, target.zone);
        }
      };

      const onCancel = () => reset();
      const onBlur = () => reset();

      document.addEventListener("pointermove", onMove, { passive: true });
      document.addEventListener("pointerup", onUp, { passive: true });
      document.addEventListener("pointercancel", onCancel, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
      window.addEventListener("blur", onBlur);
      cleanupRef.current = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onCancel);
        document.documentElement.removeEventListener("pointerleave", onLeave);
        window.removeEventListener("blur", onBlur);
      };
    },
    [cleanupListeners, reset],
  );

  return { drag, onItemPointerDown, shouldSuppressClick };
}
