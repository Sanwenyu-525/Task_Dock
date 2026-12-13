//! 文件列表/网格的矩形框选：候选命中、自动滚动、取消与监听生命周期。
//!
//! 大目录红线同 FileList：只把指针坐标按虚拟几何换算为候选路径，绝不查询当前 DOM 的
//! `.fw-row`，因此滚出视口的行、25000 项目录和网格都能得到一致结果。空白区按下与行上的
//! 文件选择/文件拖拽互斥，命中目标起两者不并存。

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

import type { FsEntry } from "../../lib/bridge";
import type { FileGroupRows } from "../../lib/filesWorkspace/fileGroups";
import {
  autoScrollVelocity,
  marqueeHitTest,
  normalizeMarqueeRect,
  toMarqueeContentPoint,
  type MarqueeBodyRect,
  type MarqueeGeometry,
} from "../../lib/filesWorkspace/marqueeSelection";
import { BODY_PAD_X, LIST_HEAD_H, TOP_PAD, type GridLayout, type GridMetrics } from "./listMetrics";
import { cancelFrame, scheduleFrame } from "./listFrame";

const MARQUEE_THRESHOLD_PX = 5;
const MARQUEE_AUTO_SCROLL_MAX = 14;
const MARQUEE_AUTO_SCROLL_EDGE = 44;

interface MarqueeSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  /** pointerdown 时锁定的内容坐标；预览期间不因容器位移/滚动重算起点。 */
  startContentX: number;
  startContentY: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  started: boolean;
  lastClientX: number;
  lastClientY: number;
  lastPathsKey: string;
  moveFrame: number | null;
  autoFrame: number | null;
}

export interface MarqueeViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ListMarqueeOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  /** 不传或 false 时禁用框选（布局编辑模式/回收站等）。 */
  marqueeEnabled: boolean;
  viewMode: "list" | "grid";
  rowHeight: number;
  grid: GridMetrics;
  /** 列表行右预留带，不参与框选命中。 */
  trailPad: number;
  /** 与行内联 padding 同源的对称偏移，保证命中与视觉一致。 */
  layout: GridLayout;
  entries: FsEntry[];
  gridCols: number;
  groupedRows?: FileGroupRows;
  dirPath: string;
  onBodyPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onMarqueeChange?: (payload: {
    phase: "start" | "preview" | "commit" | "cancel";
    paths: string[];
    ctrlKey: boolean;
    shiftKey: boolean;
  }) => void;
  onBlankClick?: () => void;
}

export function useListMarquee({
  containerRef,
  marqueeEnabled,
  viewMode,
  rowHeight,
  grid,
  trailPad,
  layout,
  entries,
  gridCols,
  groupedRows,
  dirPath,
  onBodyPointerDown,
  onMarqueeChange,
  onBlankClick,
}: ListMarqueeOptions): {
  marqueeView: MarqueeViewportRect | null;
  handleBodyPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
} {
  const marqueeRef = useRef<MarqueeSession | null>(null);
  const [marqueeView, setMarqueeView] = useState<MarqueeViewportRect | null>(null);
  const rowH = rowHeight;

  // ── 矩形框选（空白区按下；与行上的文件选择/拖拽互斥）────────────────
  // 只把指针坐标按虚拟几何换算为候选路径，不查询当前 DOM 的 .fw-row；
  // 因此滚出视口的行、25000 项目录和网格都能得到一致结果。
  const entriesRef = useRef(entries);
  const colsRef = useRef(gridCols);
  const groupedRowsRef = useRef(groupedRows);
  /** 对称几何的最新值：框选事件闭包可能晚于重渲染，经 ref 取单次计算的最新结果。 */
  const layoutRef = useRef(layout);
  const marqueeCallbacksRef = useRef({ onMarqueeChange, onBlankClick });
  entriesRef.current = entries;
  colsRef.current = gridCols;
  groupedRowsRef.current = groupedRows;
  layoutRef.current = layout;
  marqueeCallbacksRef.current = { onMarqueeChange, onBlankClick };
  const stopMarqueeRef = useRef<((cancel: boolean) => void) | null>(null);

  useEffect(() => {
    return () => stopMarqueeRef.current?.(true);
  }, []);

  const marqueeGeometry = (el: HTMLElement): MarqueeGeometry => ({
    viewMode: viewMode === "grid" ? "grid" : "list",
    rowHeight: rowH,
    groupedRows: groupedRowsRef.current,
    gridCols: Math.max(1, colsRef.current),
    gridCellWidth: grid.width,
    gridCellHeight: grid.height,
    gridGap: grid.gap,
    // 与行内联 padding 同源的对称偏移：框选命中与视觉一致。
    gridPaddingX: layoutRef.current.gridPaddingX,
    bodyPaddingX: BODY_PAD_X,
    // 列表行右预留带（用户可拖表头竖线调整；默认 TRAIL_PAD=44）不参与框选命中。
    listTrailPad: viewMode === "list" ? trailPad : 0,
    bodyWidth: Math.max(0, el.clientWidth),
  });

  const marqueeBodyRect = (el: HTMLElement): MarqueeBodyRect => {
    const rect = el.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: Math.max(0, el.clientWidth || rect.width),
      height: Math.max(0, el.clientHeight || rect.height),
    };
  };

  const marqueePaths = (
    session: MarqueeSession,
    clientX: number,
    clientY: number,
  ): { paths: string[]; view: MarqueeViewportRect | null } => {
    const el = containerRef.current;
    if (!el) return { paths: [], view: null };
    const body = marqueeBodyRect(el);
    const head = viewMode === "list" ? LIST_HEAD_H : 0;
    const topBound = body.top + head;
    const bottomBound = body.top + body.height;
    const rightBound = body.left + body.width;
    // 指针只在内容区（表头之下、滚动条之外）参与几何计算；视觉矩形同样钳制。
    const x = Math.min(Math.max(clientX, body.left), rightBound);
    const y = Math.min(Math.max(clientY, topBound), bottomBound);
    // 内容点换算到「行空间」：扣除顶部留白（与锚点/虚拟化同一 TOP_PAD 来源），
    // 使框选命中 y 坐标与行几何一致。
    const current = toMarqueeContentPoint(x, y, body, el.scrollTop - TOP_PAD, head);
    const contentRect = normalizeMarqueeRect(
      session.startContentX,
      session.startContentY,
      current.x,
      current.y,
    );
    const hits = marqueeHitTest(entriesRef.current, dirPath, contentRect, marqueeGeometry(el));
    // Project the content-space anchor back into the current viewport before clipping.
    const anchorX = Math.min(Math.max(x - (current.x - session.startContentX), body.left), rightBound);
    const anchorY = Math.min(Math.max(y - (current.y - session.startContentY), topBound), bottomBound);
    const view: MarqueeViewportRect = {
      left: Math.min(anchorX, x),
      top: Math.min(anchorY, y),
      width: Math.abs(x - anchorX),
      height: Math.abs(y - anchorY),
    };
    return { paths: hits, view };
  };

  const updateMarquee = (session: MarqueeSession, commit = false): string[] => {
    if (marqueeRef.current !== session) return [];
    const next = marqueePaths(session, session.lastClientX, session.lastClientY);
    setMarqueeView(next.view);
    const key = next.paths.join("\u0000");
    if (commit || key !== session.lastPathsKey) {
      session.lastPathsKey = key;
      marqueeCallbacksRef.current.onMarqueeChange?.({
        phase: commit ? "commit" : "preview",
        paths: next.paths,
        ctrlKey: session.ctrlKey,
        shiftKey: session.shiftKey,
      });
    }
    return next.paths;
  };

  const stopMarquee = (session: MarqueeSession, cancel: boolean): void => {
    if (marqueeRef.current !== session) return;
    marqueeRef.current = null;
    if (session.moveFrame !== null) {
      cancelFrame(session.moveFrame);
      session.moveFrame = null;
    }
    if (session.autoFrame !== null) {
      cancelFrame(session.autoFrame);
      session.autoFrame = null;
    }
    const el = containerRef.current;
    try {
      if (el?.hasPointerCapture?.(session.pointerId)) el.releasePointerCapture(session.pointerId);
    } catch {
      /* pointer capture 已由系统释放（PointerCancel） */
    }
    if (cancel && session.started) {
      marqueeCallbacksRef.current.onMarqueeChange?.({
        phase: "cancel",
        paths: [],
        ctrlKey: session.ctrlKey,
        shiftKey: session.shiftKey,
      });
    }
    setMarqueeView(null);
    if (stopMarqueeRef.current) stopMarqueeRef.current = null;
  };

  const startAutoScroll = (session: MarqueeSession): void => {
    if (session.autoFrame !== null) return;
    const tick = () => {
      if (marqueeRef.current !== session) {
        session.autoFrame = null;
        return;
      }
      const el = containerRef.current;
      if (!el) {
        session.autoFrame = null;
        return;
      }
      const body = marqueeBodyRect(el);
      const top = body.top + (viewMode === "list" ? LIST_HEAD_H : 0);
      const bottom = body.top + body.height;
      const step = autoScrollVelocity(session.lastClientY, top, bottom, {
        edge: MARQUEE_AUTO_SCROLL_EDGE,
        maxSpeed: MARQUEE_AUTO_SCROLL_MAX,
      });
      if (step !== 0) {
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        const before = el.scrollTop;
        el.scrollTop = Math.min(maxScroll, Math.max(0, before + step));
        if (el.scrollTop !== before) updateMarquee(session);
      }
      session.autoFrame = scheduleFrame(tick);
    };
    session.autoFrame = scheduleFrame(tick);
  };

  const handleBodyPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    onBodyPointerDown(e);
    if (!marqueeEnabled || !marqueeCallbacksRef.current.onMarqueeChange) return;
    if (marqueeRef.current) return;
    if (e.button !== 0 || e.pointerType === "touch") return;
    const el = containerRef.current;
    if (!el) return;
    const target = e.target as HTMLElement;
    // 行/表头/工具按钮/滚动条不启动框选；行上的按下继续走 FilePane 的
    // 文件选择或文件拖拽候选，两个手势从命中目标起即互斥。
    if (target.closest("[data-fw-path], .fw-list-head, button, a, input, textarea, select, [data-fw-no-marquee]")) {
      return;
    }
    const body = marqueeBodyRect(el);
    const head = viewMode === "list" ? LIST_HEAD_H : 0;
    const xInBody = e.clientX - body.left;
    const yInBody = e.clientY - body.top;
    if (xInBody < 0 || yInBody < 0 || xInBody > el.clientWidth || yInBody > el.clientHeight) return;
    if (yInBody < head) return;

    e.preventDefault();
    // 与 marqueePaths 同一换算：起点也落在行空间（扣除 TOP_PAD）。
    const startContent = toMarqueeContentPoint(e.clientX, e.clientY, body, el.scrollTop - TOP_PAD, head);
    const session: MarqueeSession = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startContentX: startContent.x,
      startContentY: startContent.y,
      ctrlKey: e.ctrlKey || e.metaKey,
      shiftKey: e.shiftKey,
      started: false,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      lastPathsKey: "",
      moveFrame: null,
      autoFrame: null,
    };
    marqueeRef.current = session;
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      /* 某些合成事件没有可捕获指针；窗口监听仍可完成框选 */
    }

    const onMove = (event: PointerEvent) => {
      if (marqueeRef.current !== session || event.pointerId !== session.pointerId) return;
      session.lastClientX = event.clientX;
      session.lastClientY = event.clientY;
      if (!session.started) {
        if (
          Math.hypot(
            session.lastClientX - session.startClientX,
            session.lastClientY - session.startClientY,
          ) < MARQUEE_THRESHOLD_PX
        ) {
          return;
        }
        session.started = true;
        marqueeCallbacksRef.current.onMarqueeChange?.({
          phase: "start",
          paths: [],
          ctrlKey: session.ctrlKey,
          shiftKey: session.shiftKey,
        });
        startAutoScroll(session);
      }
      if (session.moveFrame === null) {
        session.moveFrame = scheduleFrame(() => {
          session.moveFrame = null;
          if (marqueeRef.current === session) updateMarquee(session);
        });
      }
    };

    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== session.pointerId) return;
      session.lastClientX = event.clientX;
      session.lastClientY = event.clientY;
      if (session.started) {
        updateMarquee(session, true);
      } else {
        marqueeCallbacksRef.current.onBlankClick?.();
      }
      cleanup(false);
    };

    const onCancel = (event: PointerEvent) => {
      if (event.pointerId !== session.pointerId) return;
      cleanup(true);
    };

    const onBlur = () => cleanup(true);

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || marqueeRef.current !== session) return;
      // 捕获阶段截断：Escape 只取消本次框选并恢复基准选择，不再让面板清空选择。
      event.preventDefault();
      event.stopPropagation();
      cleanup(true);
    };

    const cleanup = (cancel: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKey, true);
      stopMarquee(session, cancel);
    };
    stopMarqueeRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKey, true);
  };

  return { marqueeView, handleBodyPointerDown };
}
