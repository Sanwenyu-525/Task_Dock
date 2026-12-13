//! 检查器宽度：拖拽会话 + 宽度钳制。
//!
//! pointermove 只改本地草稿，终止（pointerup / cancel / blur / 页面隐藏 / 卸载）时
//! 提交一次；卸载路径不提交，避免把半截宽度写进设置。

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { PREVIEW_PANE_MAX_WIDTH, PREVIEW_PANE_MIN_WIDTH } from "../../../lib/filesWorkspace/persist";

interface Options {
  width: number;
  maxWidth?: number;
  onCommitWidth: (width: number) => void;
}

export default function usePreviewPaneWidth({ width, maxWidth, onCommitWidth }: Options) {
  const [draftWidth, setDraftWidth] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const sessionRef = useRef<{ pointerId: number; done: boolean; cleanup: (commit: boolean) => void } | null>(null);

  // 上限同时受硬天花板和宿主给的可用宽度约束：拖到一半被渲染层再收窄会显得「拖不动」。
  const ceiling = Math.max(
    PREVIEW_PANE_MIN_WIDTH,
    Math.min(PREVIEW_PANE_MAX_WIDTH, maxWidth ?? PREVIEW_PANE_MAX_WIDTH),
  );
  const clampWidth = useCallback(
    (value: number) => Math.min(ceiling, Math.max(PREVIEW_PANE_MIN_WIDTH, Math.round(value))),
    [ceiling],
  );

  // 拖拽会话：pointermove 只改本地草稿，终止时提交一次（不每次写设置）。
  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (sessionRef.current) return;
    event.preventDefault();
    const pane = (event.currentTarget.parentElement as HTMLElement | null)?.querySelector<HTMLElement>(
      ".fw-preview-pane",
    );
    const right = pane?.getBoundingClientRect().right ?? window.innerWidth;
    const pointerId = event.pointerId;
    let draft = clampWidth(width);
    const handle = event.currentTarget;

    const finish = (commit: boolean) => {
      const session = sessionRef.current;
      if (!session || session.done) return;
      session.done = true;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      document.body.classList.remove("ui-resizer-dragging");
      delete document.body.dataset.resizeAxis;
      handle.classList.remove("is-dragging");
      sessionRef.current = null;
      setDragging(false);
      setDraftWidth(null);
      if (commit) onCommitWidth(draft);
    };
    const onMove = (moveEvent: globalThis.PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      draft = clampWidth(right - moveEvent.clientX);
      setDraftWidth(draft);
    };
    const onUp = (upEvent: globalThis.PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      finish(true);
    };
    const onCancel = (cancelEvent: globalThis.PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;
      finish(true);
    };
    const onBlur = () => finish(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") finish(true);
    };

    sessionRef.current = { pointerId, done: false, cleanup: finish };
    document.body.classList.add("ui-resizer-dragging");
    document.body.dataset.resizeAxis = "x";
    handle.classList.add("is-dragging");
    setDragging(true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
  };

  // 卸载即结束拖拽会话：不提交未完成的宽度，清掉整窗拖拽态。
  useEffect(
    () => () => {
      sessionRef.current?.cleanup(false);
    },
    [],
  );

  return { effectiveWidth: draftWidth ?? width, ceiling, dragging, beginResize, clampWidth };
}
