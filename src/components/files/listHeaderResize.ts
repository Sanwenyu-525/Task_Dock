//! 表头列宽拖拽（边界语义）与列名/手柄文案。
//!
//! 手柄在列边界上：拖动只移动被抓住的那条分隔线，它左右两列互补增减（总宽恒定），
//! 其余列与其他分隔线不动。名称列保持弹性自动占满，不落存储。行尾最后一条竖线也是
//! 列区右边界，向左拖时从最右可见列开始逐列压到最小宽度。列宽是全分栏共享的 store
//! 状态；拖拽期间只更新本地预览（rAF 节流），松手才提交 store 触发防抖持久化。

import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import {
  applyBoundaryDrag,
  applyTrailResize,
  DEFAULT_TRAIL_GHOST,
  trailPadFor,
  type ColWidths,
  type ListBoundary,
  type TrailResizeResult,
} from "../../lib/filesWorkspace/columnWidths";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { cancelFrame, scheduleFrame } from "./listFrame";
import {
  COLUMN_LABELS,
  RESIZABLE_BOUNDARIES,
  naturalColWidths,
  pruneDefaultColWidths,
  type ResizeTarget,
} from "./listMetrics";

export interface ListHeaderResizeDeps {
  headRef: RefObject<HTMLDivElement | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  /** 语言标识（zh 前缀走中文列名，其余走英文）。 */
  locale: string;
}

/**
 * 表头列宽/行尾留白的拖拽事务：按下锁定会话 → rAF 节流预览 → 松手提交 store；
 * 方向键给同一套边界语义做键盘等价操作，双击恢复默认。
 */
export function useListHeaderResize({ headRef, containerRef, locale }: ListHeaderResizeDeps) {
  // ── 表头列宽拖拽（边界语义，2026-11-22 用户确认）──────────────────────
  // 手柄在列边界上：拖动只移动被抓住的那条分隔线，它左右两列互补增减
  // （总宽恒定），其余列与其他分隔线不动。名称列保持弹性自动占满，不落存储。
  // 行尾最后一条竖线也是列区右边界，向左拖时从最右可见列开始逐列压到最小宽度。
  // 列宽是全分栏共享的 store 状态；拖拽期间只更新本地预览（rAF 节流），
  // 松手才提交 store 触发防抖持久化，避免拖拽过程高频写盘。
  const colWidths = useFilesWorkspaceStore((s) => s.colWidths);
  const trailGhost = useFilesWorkspaceStore((s) => s.trailGhost);
  const [colDrag, setColDrag] = useState<ColWidths | null>(null);
  /** 拖拽中的行尾纯空白宽度（松手才写 store；与列宽拖拽同一套 rAF 节流）。 */
  const [trailDrag, setTrailDrag] = useState<number | null>(null);
  /** 本次行尾拖拽的压缩基线（按下时确定，拖动中不随 store 变化）。 */
  const trailBaseRef = useRef<ColWidths | null>(null);
  const colResizeRef = useRef<{
    target: ResizeTarget;
    startClientX: number;
    pending: number;
    frame: number | null;
  } | null>(null);
  const mergedColWidths: ColWidths = colDrag ? { ...colWidths, ...colDrag } : colWidths;
  const effectiveGhost = trailDrag ?? trailGhost;
  const trailPad = trailPadFor(effectiveGhost);

  const startColResize = (target: ResizeTarget) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    colResizeRef.current = {
      target,
      startClientX: event.clientX,
      pending: 0,
      frame: null,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // 行尾线按下时锁定压缩基线：已有基线优先，否则取当前自然列宽。
    const store = useFilesWorkspaceStore.getState();
    trailBaseRef.current =
      target === "trail" ? store.trailBaseWidths ?? naturalColWidths(store.colWidths) : null;
  };

  const moveColResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = colResizeRef.current;
    if (!session) return;
    // 光标右移为正：分隔线随光标移动，两侧列互补增减（钳制在提交时统一算）。
    session.pending = event.clientX - session.startClientX;
    if (session.frame !== null) return;
    session.frame = scheduleFrame(() => {
      const current = colResizeRef.current;
      if (!current) return;
      current.frame = null;
      if (current.target === "trail") {
        const result = applyTrailResize(
          headRef.current?.getBoundingClientRect().width ?? 0,
          colWidths,
          trailGhost,
          current.pending,
          trailBaseRef.current,
        );
        setTrailDrag(result.ghost);
        setColDrag(Object.keys(result.widths).length > 0 ? result.widths : null);
        return;
      }
      const { widths } = applyBoundaryDrag(
        containerRef.current?.clientWidth ?? 0,
        colWidths,
        current.target,
        current.pending,
      );
      setColDrag(widths);
    });
  };

  /** 行尾线提交：留白与级联列宽一起写；压缩态记录基线，回到默认留白时清空基线。 */
  const commitTrailResize = (result: TrailResizeResult, base: ColWidths | null) => {
    const store = useFilesWorkspaceStore.getState();
    const widthsChanged = Object.keys(result.widths).length > 0;
    if (result.applied === 0 && !widthsChanged) return;
    if (widthsChanged) {
      // 回涨到默认宽度的列不再保留键（与「colWidths 只存定制列」的持久化口径一致）。
      const merged: ColWidths = { ...store.colWidths, ...result.widths };
      store.setColWidths(pruneDefaultColWidths(merged));
    }
    if (result.ghost !== store.trailGhost) store.setTrailGhost(result.ghost);
    if (result.ghost > DEFAULT_TRAIL_GHOST) {
      // 实际压缩过列宽时才需要记录恢复基线。
      if (widthsChanged && base) store.setTrailBaseWidths(base);
    } else if (store.trailBaseWidths) {
      store.setTrailBaseWidths(null);
    }
  };

  const endColResize = (cancel: boolean) => () => {
    const session = colResizeRef.current;
    if (!session) return;
    colResizeRef.current = null;
    const base = trailBaseRef.current;
    trailBaseRef.current = null;
    if (session.frame !== null) cancelFrame(session.frame);
    setColDrag(null);
    setTrailDrag(null);
    if (cancel) return;
    if (session.target === "trail") {
      // 原地单击（未拖动）不改留白/列宽、不写持久化；捏住拖拽提交留白 + 级联列宽。
      const store = useFilesWorkspaceStore.getState();
      const result = applyTrailResize(
        headRef.current?.getBoundingClientRect().width ?? 0,
        store.colWidths,
        store.trailGhost,
        session.pending,
        base,
      );
      commitTrailResize(result, base);
      return;
    }
    // 原地单击（未拖动）不改列宽、不写持久化。
    const { widths, applied } = applyBoundaryDrag(
      containerRef.current?.clientWidth ?? 0,
      useFilesWorkspaceStore.getState().colWidths,
      session.target,
      session.pending,
    );
    if (applied === 0) return;
    const store = useFilesWorkspaceStore.getState();
    store.setColWidths({ ...store.colWidths, ...widths });
  };

  const nudgeBoundary = (target: ResizeTarget) => (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    // 方向键跟随视觉：→=分隔线右移（左列变宽 / 行尾留白变窄），←=左移。
    const delta = event.key === "ArrowRight" ? 8 : -8;
    if (target === "trail") {
      const store = useFilesWorkspaceStore.getState();
      const base = store.trailBaseWidths ?? naturalColWidths(store.colWidths);
      const result = applyTrailResize(
        headRef.current?.getBoundingClientRect().width ?? 0,
        store.colWidths,
        store.trailGhost,
        delta,
        base,
      );
      commitTrailResize(result, base);
      return;
    }
    const { widths, applied } = applyBoundaryDrag(
      containerRef.current?.clientWidth ?? 0,
      useFilesWorkspaceStore.getState().colWidths,
      target,
      delta,
    );
    if (applied === 0) return;
    const store = useFilesWorkspaceStore.getState();
    store.setColWidths({ ...store.colWidths, ...widths });
  };

  const resetBoundary = (target: ResizeTarget) => {
    const store = useFilesWorkspaceStore.getState();
    // 行尾留白：双击回默认 16px；若存在压缩基线，连压缩前的列宽一起恢复。
    if (target === "trail") {
      if (store.trailBaseWidths) {
        store.setColWidths(
          pruneDefaultColWidths({ ...store.colWidths, ...store.trailBaseWidths }),
        );
      }
      store.setTrailGhost(DEFAULT_TRAIL_GHOST);
      return;
    }
    // name-time 只复位日期列；time-size 复位日期+大小；size-type 复位大小+类型。
    const cols =
      target === "name-time"
        ? (["time"] as const)
        : target === "time-size"
          ? (["time", "size"] as const)
          : (["size", "type"] as const);
    const next = { ...store.colWidths };
    for (const col of cols) delete next[col];
    store.setColWidths(next);
  };

  // 表头列名与手柄文案：语言包本次被其他任务占用，暂以代码内双语映射承载（COLUMN_LABELS），待空闲后挪入 i18n。
  const zh = locale.startsWith("zh");
  const columnLabel = (col: "name" | "time" | "size" | "type") => (zh ? COLUMN_LABELS[col].zh : COLUMN_LABELS[col].en);
  const sortColumns = [
    { field: "name" as const, cls: "fw-row-name", label: columnLabel("name") },
    { field: "modified" as const, cls: "fw-row-time", label: columnLabel("time") },
    { field: "size" as const, cls: "fw-row-size", label: columnLabel("size") },
    { field: "type" as const, cls: "fw-row-type", label: columnLabel("type") },
  ];
  const colHandleText = RESIZABLE_BOUNDARIES.map((boundary) => {
    const pair: Record<ListBoundary, ["name" | "time" | "size" | "type", "time" | "size" | "type"]> = {
      "name-time": ["name", "time"],
      "time-size": ["time", "size"],
      "size-type": ["size", "type"],
    };
    const [left, right] = pair[boundary];
    const label = zh
      ? `调整${COLUMN_LABELS[left].zh}与${COLUMN_LABELS[right].zh}列宽`
      : `Resize ${COLUMN_LABELS[left].en} & ${COLUMN_LABELS[right].en} columns`;
    return { boundary, label, tip: zh ? "拖动调整列宽，双击恢复默认" : "Drag to resize, double-click to reset" };
  });
  /** 行尾竖线：向左拖时增加行尾留白，并按最小宽度从右往左压缩可见列。 */
  const trailHandleText = {
    label: zh ? "调整行尾留白与列宽" : "Resize trailing space and columns",
    tip: zh
      ? "向左拖动按列最小宽度从右往左压缩，双击恢复留白与压缩前列宽"
      : "Drag left to shrink columns right-to-left to their minimum; double-click to restore trailing space and pre-compression widths",
  };

  /** 仅给用户定制/拖拽中的列注入 CSS 变量；未定制列保持 files.css 默认（含窄栏 360px 覆盖）。 */
  const colStyleVars = {
    // 留白变量始终注入：拖拽预览需要即时生效，默认值也由这里统一给出（与 TRAIL_PAD 同源）。
    "--fw-trail-ghost": `${effectiveGhost}px`,
    "--fw-trail-pad": `${trailPad}px`,
    ...(mergedColWidths.time !== undefined ? { "--fw-col-time": `${mergedColWidths.time}px` } : {}),
    ...(mergedColWidths.size !== undefined ? { "--fw-col-size": `${mergedColWidths.size}px` } : {}),
    ...(mergedColWidths.type !== undefined ? { "--fw-col-type": `${mergedColWidths.type}px` } : {}),
  } as CSSProperties;

  return {
    colStyleVars,
    sortColumns,
    colHandleText,
    trailHandleText,
    startColResize,
    moveColResize,
    endColResize,
    nudgeBoundary,
    resetBoundary,
    trailPad,
    draggingTarget: colResizeRef.current?.target ?? null,
  };
}
