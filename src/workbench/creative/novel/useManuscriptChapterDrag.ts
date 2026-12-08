import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { autoScrollStep } from "../../../lib/navReorder";
import { registerOverlay } from "../../../lib/overlayStack";

type DropTarget = { id: string; after: boolean };
type DragSession = {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  handle: HTMLSpanElement;
  list: HTMLElement;
  listeners: AbortController;
  frame: number | null;
  releaseEscape?: () => void;
};

function hitChapter({ list, x, y, id }: DragSession): DropTarget | null {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-chapter-drag-id]");
  const targetId = row?.dataset.chapterDragId;
  if (!row || !targetId || targetId === id || !list.contains(row)) return null;
  const rect = row.getBoundingClientRect();
  return { id: targetId, after: y > rect.top + rect.height / 2 };
}

/** In-app pointer handling leaves the WebView's native file-drop channel available. */
export function useManuscriptChapterDrag(
  listRef: { readonly current: HTMLElement | null },
  projectId: string,
  enabled: boolean,
  onDrop: (chapterId: string, target: DropTarget) => void,
) {
  const sessionRef = useRef<DragSession | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const [view, setView] = useState<{ id: string; target: DropTarget | null } | null>(null);

  const finish = useCallback((commit: boolean) => {
    const drag = sessionRef.current;
    if (!drag) return;
    const target = commit && drag.frame !== null ? hitChapter(drag) : null;
    sessionRef.current = null;
    drag.listeners.abort();
    drag.releaseEscape?.();
    if (drag.frame !== null) cancelAnimationFrame(drag.frame);
    if (drag.handle.hasPointerCapture?.(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
    setView(null);
    if (target) onDropRef.current(drag.id, target);
  }, []);

  useEffect(() => () => finish(false), [finish, projectId]);
  useEffect(() => { if (!enabled) finish(false); }, [enabled, finish]);

  function start(event: ReactPointerEvent<HTMLSpanElement>, id: string) {
    const list = listRef.current;
    if (!enabled || !list || event.button !== 0 || !event.isPrimary || sessionRef.current) return;
    event.preventDefault();
    const drag: DragSession = {
      id, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      startX: event.clientX, startY: event.clientY, handle: event.currentTarget, list,
      listeners: new AbortController(), frame: null,
    };
    sessionRef.current = drag;
    drag.handle.setPointerCapture?.(drag.pointerId);
    const listener = { capture: true, signal: drag.listeners.signal };
    const cancel = () => finish(false);
    const paint = () => {
      const rect = list.getBoundingClientRect();
      if (drag.x >= rect.left && drag.x <= rect.right) {
        const step = autoScrollStep(drag.y, rect.top, rect.bottom);
        if (step) list.scrollTop += step;
      }
      const target = hitChapter(drag);
      setView((previous) => previous?.id === id && previous.target?.id === target?.id
        && previous.target?.after === target?.after ? previous : { id, target });
      drag.frame = requestAnimationFrame(paint);
    };
    window.addEventListener("pointermove", (move) => {
      if (move.pointerId !== drag.pointerId) return;
      drag.x = move.clientX;
      drag.y = move.clientY;
      if (drag.frame === null && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 5) {
        drag.releaseEscape = registerOverlay({ kind: "sublayer", root: list, onEscape: cancel });
        drag.frame = requestAnimationFrame(paint);
      }
    }, listener);
    window.addEventListener("pointerup", (up) => {
      if (up.pointerId !== drag.pointerId) return;
      drag.x = up.clientX;
      drag.y = up.clientY;
      finish(true);
    }, listener);
    window.addEventListener("pointercancel", (end) => {
      if (end.pointerId === drag.pointerId) cancel();
    }, listener);
    window.addEventListener("blur", cancel, listener);
  }

  return { view, start };
}
