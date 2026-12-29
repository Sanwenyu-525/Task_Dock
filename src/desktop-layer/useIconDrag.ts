//! 桌面图标统一指针拖拽手势：拖到图标前/后排序、拖到文件夹移动、拖到分区改归类、
//! 拖到暂存架添加引用，以及拖出窗口调用原生 OLE 拖出。
//!
//! 不用 HTML5 `draggable`（桌面层窗口由插件转发鼠标，且需要与原生 OLE 拖出共存）；
//! 不使用 `setPointerCapture`，与暂存架拖出手势保持一致。左键按住移动超过阈值才进入
//! 拖拽，松手时按命中的落点执行，未命中不产生副作用；点击抑制短暂吞掉拖拽后的 click。

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { DesktopFileItem, DesktopFiles } from "../lib/bridge/desktopLayer";
import { hasPartition, partitionGestureChanged } from "./partitionCatalog";
import type { CabinZone } from "./cabin/cabinModel";
import {
  canMoveIntoFolder,
  overrideKey,
  placementFromPointer,
  resolveViewPrefs,
  type DragDropTarget,
  type DragPlacement,
  type DragState,
} from "./iconSurfaceModel";

const DRAG_THRESHOLD_PX = 5;
const CLICK_SUPPRESS_MS = 350;

interface Options {
  files: DesktopFiles | null;
  enabled: boolean;
  resolvePaths: (item: DesktopFileItem) => string[];
  onDragStart?: () => void;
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

function resolveDropTarget(
  node: EventTarget | null,
  drag: DragState,
  files: DesktopFiles | null,
  x: number,
  y: number,
): DragDropTarget | null {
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
    return { kind: "folder", targetId: item.id };
  }
  if (resolveViewPrefs(files).auto_arrange) {
    return item.zone === drag.item.zone ? null : { kind: "zone", zone: item.zone };
  }
  if (item.zone === drag.item.zone) {
    const rect = drop.getBoundingClientRect();
    return {
      kind: "reorder",
      zone: item.zone,
      targetId: item.id,
      placement: placementFromPointer(rect, x, y),
    };
  }
  return { kind: "zone", zone: item.zone };
}

export function useIconDrag(options: Options) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const pendingRef = useRef<PendingDrag | null>(null);
  const dragRef = useRef<DragState | null>(null);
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

      const triggerDragOut = (active: DragState) => {
        cleanupListeners();
        pendingRef.current = null;
        dragRef.current = null;
        setDrag(null);
        suppressClick(active.item.id);
        optionsRef.current.onDragOut(active.paths);
      };

      const onMove = (moveEvent: PointerEvent) => {
        const active = dragRef.current;
        if (active) {
          if ((moveEvent.buttons & 1) === 0) {
            reset();
            return;
          }
          if (isOutsideWindow(moveEvent.clientX, moveEvent.clientY)) {
            triggerDragOut(active);
            return;
          }
          const target = resolveDropTarget(
            moveEvent.target,
            active,
            optionsRef.current.files,
            moveEvent.clientX,
            moveEvent.clientY,
          );
          const next: DragState = {
            ...active,
            x: moveEvent.clientX,
            y: moveEvent.clientY,
            target,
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
        const started: DragState = {
          item: pending.item,
          paths: pending.paths,
          x: moveEvent.clientX,
          y: moveEvent.clientY,
          target: null,
        };
        pendingRef.current = null;
        if (isOutsideWindow(moveEvent.clientX, moveEvent.clientY)) {
          dragRef.current = started;
          setDrag(started);
          optionsRef.current.onDragStart?.();
          triggerDragOut(started);
          return;
        }
        started.target = resolveDropTarget(
          moveEvent.target,
          started,
          optionsRef.current.files,
          moveEvent.clientX,
          moveEvent.clientY,
        );
        dragRef.current = started;
        setDrag(started);
        optionsRef.current.onDragStart?.();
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
        const files = optionsRef.current.files;
        const findItem = (id: string) => (files?.items ?? []).find((entry) => entry.id === id);
        if (target.kind === "reorder") {
          const item = findItem(target.targetId);
          if (item) optionsRef.current.onReorder(active.paths, item, target.placement);
        } else if (target.kind === "folder") {
          const item = findItem(target.targetId);
          if (item) optionsRef.current.onMoveFolder(active.paths, item);
        } else if (target.kind === "zone") {
          optionsRef.current.onMoveZone(active.paths, target.zone);
        } else {
          optionsRef.current.onShelf(active.paths);
        }
      };

      const onCancel = () => reset();
      const onBlur = () => reset();
      // Escape 取消拖拽：只清拖拽态并抑制本次落点 click，不触发任何分区 / 暂存 / 文件夹动作。
      const onKey = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape") return;
        const active = dragRef.current ?? pendingRef.current;
        if (active) suppressClick(active.item.id);
        reset();
      };

      document.addEventListener("pointermove", onMove, { passive: true });
      document.addEventListener("pointerup", onUp, { passive: true });
      document.addEventListener("pointercancel", onCancel, { passive: true });
      window.addEventListener("blur", onBlur);
      window.addEventListener("keydown", onKey);
      cleanupRef.current = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("keydown", onKey);
      };
    },
    [cleanupListeners, reset],
  );

  return { drag, onItemPointerDown, shouldSuppressClick };
}