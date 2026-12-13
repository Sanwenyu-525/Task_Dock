import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "../../../hooks/useLocale";
import type { FwDropZone } from "../../../lib/filesWorkspace/interactions";
import type { SplitNode } from "../../../lib/filesWorkspace/model";
import type { InspectorDirectoryOverview } from "../../../lib/filesWorkspace/previewLayout";
import type { PreviewSelectionSnapshot } from "../../../lib/filesWorkspace/previewSelection";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import PointerMenu from "../../ui/PointerMenu";
import FilePane from "../FilePane";
import { MIN_PANE_H, MIN_PANE_W } from "./panelLayout";

// ── 递归分割渲染 ────────────────────────────────────────────────────────

interface SplitRenderProps {
  node: SplitNode;
  pageActive: boolean;
  maximizedPaneId: string | null;
  dropHintPane: string | null;
  dropHint: FwDropZone | null;
  onHoverZone: (zone: FwDropZone | null) => void;
  layoutEditMode: boolean;
  projectRoot: string | null;
  projectId?: string;
  /** 活动窗格选择变化 → 内嵌预览检查器（逐层透传，不在分栏层另建状态）。 */
  onPreviewSelectionChange?: (selection: PreviewSelectionSnapshot) => void;
  /**
   * 目录内嵌检查器插槽：只透传给**活动窗格**，同一时刻仍然只有一个检查器实例。
   * 入参是该窗格主体的实测宽度，用于内联宽度钳制与窄窗格浮层判定。
   */
  renderInspector?: (
    availableWidth: number,
    directory?: InspectorDirectoryOverview,
  ) => ReactNode;
}

export function SplitRender({
  node,
  pageActive,
  maximizedPaneId,
  dropHintPane,
  dropHint,
  onHoverZone,
  layoutEditMode,
  projectRoot,
  projectId,
  onPreviewSelectionChange,
  renderInspector,
}: SplitRenderProps) {
  const store = useFilesWorkspaceStore;
  if (node.type === "pane") {
    const active = store.getState().activePaneId === node.paneId;
    return (
      <FilePane
        paneId={node.paneId}
        active={active}
        pageActive={pageActive}
        onHoverZone={onHoverZone}
        dropHint={dropHintPane === node.paneId ? dropHint : null}
        layoutEditMode={layoutEditMode}
        projectRoot={projectRoot}
        projectId={projectId}
        onPreviewSelectionChange={onPreviewSelectionChange}
        renderInspector={active ? renderInspector : undefined}
      />
    );
  }
  return (
    <SplitWithDivider
      node={node}
      pageActive={pageActive}
      maximizedPaneId={maximizedPaneId}
      dropHintPane={dropHintPane}
      dropHint={dropHint}
      onHoverZone={onHoverZone}
      layoutEditMode={layoutEditMode}
      projectRoot={projectRoot}
      projectId={projectId}
      onPreviewSelectionChange={onPreviewSelectionChange}
      renderInspector={renderInspector}
    />
  );
}


export function SplitWithDivider({
  node,
  pageActive,
  maximizedPaneId,
  dropHintPane,
  dropHint,
  onHoverZone,
  layoutEditMode,
  projectRoot,
  projectId,
  onPreviewSelectionChange,
  renderInspector,
}: SplitRenderProps & { node: Extract<SplitNode, { type: "split" }> }) {
  const { t } = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  const store = useFilesWorkspaceStore;
  const horizontal = node.direction === "horizontal";
  const minPx = horizontal ? MIN_PANE_W : MIN_PANE_H;
  const [ratioHint, setRatioHint] = useState<string | null>(null);
  const [ratioMenu, setRatioMenu] = useState<{ x: number; y: number } | null>(null);
  /** 容器实测尺寸：aria-valuemin/max 与真实可拖范围必须由同一套边界换算。 */
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const dragRef = useRef<{
    pointerId: number;
    /** 实际建立指针捕获的分隔条：嵌套分割时不能用 querySelector 猜第一个。 */
    divider: HTMLElement;
    startPos: number;
    startRatio: number;
    size: number;
    minRatio: number;
    maxRatio: number;
    lastRatio: number;
    raf: number;
  } | null>(null);

  // 容器尺寸变化（窗口/分栏/最大化恢复）时重算边界；aria 与实际布局共用 bounds。
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setContainerSize((current) =>
        current.width === rect.width && current.height === rect.height
          ? current
          : { width: rect.width, height: rect.height },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const measuredSize = horizontal ? containerSize.width : containerSize.height;
  const bounds = useMemo(() => {
    const size = measuredSize || 1000;
    const min = Math.min(0.45, minPx / Math.max(size, minPx * 2));
    const max = 1 - min;
    return { value: Math.min(max, Math.max(min, node.ratio)), min, max };
  }, [measuredSize, minPx, node.ratio]);

  // 容器缩到当前比例超出合法区间时，把 store 也收敛到同一有效值，避免
  // 「Store 比例 / ARIA / 实际布局」三者分叉（只在越界时写一次）。
  useEffect(() => {
    if (measuredSize > 0 && Math.abs(node.ratio - bounds.value) > 0.0005) {
      store.getState().updateRatio(node.id, bounds.value);
    }
  }, [bounds.value, measuredSize, node.id, node.ratio, store]);

  const setHint = (ratio: number) => {
    const pct = Math.round(ratio * 100);
    setRatioHint(`${pct}% / ${100 - pct}%`);
  };

  const endResizeVisual = useCallback((pointerId?: number, divider?: HTMLElement | null) => {
    document.body.classList.remove("ui-resizer-dragging");
    delete document.body.dataset.resizeAxis;
    if (pointerId !== undefined) {
      try {
        divider?.releasePointerCapture(pointerId);
      } catch {
        // 指针已释放/捕获已丢失时 releasePointerCapture 会抛 DOMException；无需补偿。
      }
    }
    setRatioHint(null);
  }, []);

  const cancelResize = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.raf) cancelAnimationFrame(drag.raf);
    dragRef.current = null;
    store.getState().cancelRatioResize();
    endResizeVisual(drag.pointerId, drag.divider);
  }, [endResizeVisual, store]);

  useEffect(() => {
    if (!ratioMenu) return;
    const close = () => setRatioMenu(null);
    window.addEventListener("blur", close);
    return () => window.removeEventListener("blur", close);
  }, [ratioMenu]);

  // 窗口失焦没有 pointercancel 时也必须退出调整态并回滚临时比例。
  useEffect(() => {
    const onBlur = () => cancelResize();
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [cancelResize]);

  const beginResize = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const size = horizontal ? rect.width : rect.height;
    const minRatio = Math.min(0.45, minPx / Math.max(size, minPx * 2));
    const maxRatio = 1 - minRatio;
    const startPos = horizontal ? event.clientX : event.clientY;
    // 整个拖动只入一条撤销记录；移动帧走 previewRatio。
    store.getState().beginRatioResize(node.id);
    dragRef.current = {
      pointerId: event.pointerId,
      divider: event.currentTarget,
      startPos,
      startRatio: node.ratio,
      size,
      minRatio,
      maxRatio,
      lastRatio: node.ratio,
      raf: 0,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    document.body.classList.add("ui-resizer-dragging");
    document.body.dataset.resizeAxis = horizontal ? "x" : "y";
    setHint(node.ratio);
  };

  const onResizeMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const pos = horizontal ? event.clientX : event.clientY;
    const ratio = Math.min(
      drag.maxRatio,
      Math.max(drag.minRatio, drag.startRatio + (pos - drag.startPos) / Math.max(drag.size, 1)),
    );
    drag.lastRatio = ratio;
    if (!drag.raf) {
      drag.raf = requestAnimationFrame(() => {
        const current = dragRef.current;
        if (!current) return;
        current.raf = 0;
        store.getState().previewRatio(node.id, current.lastRatio);
        setHint(current.lastRatio);
      });
    }
  };

  const finishResize = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.raf) {
      cancelAnimationFrame(drag.raf);
      drag.raf = 0;
    }
    const finalRatio = drag.lastRatio;
    dragRef.current = null;
    // 松开前把最后一帧比例同步提交，避免 rAF 被取消后丢失最后一次移动。
    if (Math.abs(finalRatio - drag.startRatio) < 0.0005) {
      store.getState().cancelRatioResize();
    } else {
      store.getState().previewRatio(node.id, finalRatio);
      store.getState().commitRatioResize();
    }
    endResizeVisual(drag.pointerId, drag.divider);
  };

  const nudge = (delta: number) => {
    const current = Math.min(bounds.max, Math.max(bounds.min, node.ratio + delta));
    store.getState().updateRatio(node.id, current);
  };

  const applyRatio = (ratio: number) => {
    store.getState().updateRatio(node.id, Math.min(bounds.max, Math.max(bounds.min, ratio)));
    setRatioMenu(null);
  };

  // 比例按整块容器计：先去一半 8px 命中区，保证 50% 时两侧等宽、分割线居中。
  const firstStyle = horizontal
    ? { width: `calc(${bounds.value * 100}% - 4px)` }
    : { height: `calc(${bounds.value * 100}% - 4px)` };

  return (
    <div ref={ref} className={`fw-split fw-split-${node.direction}`}>
      <div className="fw-split-child" style={firstStyle}>
        <SplitRender
          node={node.first}
          pageActive={pageActive}
          maximizedPaneId={maximizedPaneId}
          dropHintPane={dropHintPane}
          dropHint={dropHint}
          onHoverZone={onHoverZone}
          layoutEditMode={layoutEditMode}
          projectRoot={projectRoot}
          projectId={projectId}
          onPreviewSelectionChange={onPreviewSelectionChange}
          renderInspector={renderInspector}
        />
      </div>
      <div
        className={`fw-divider ui-resizer${horizontal ? " is-horizontal" : " is-vertical"}${ratioHint ? " is-dragging" : ""}`}
        role="separator"
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-label={t("fw.divider.aria")}
        aria-valuemin={Number((bounds.min * 100).toFixed(1))}
        aria-valuemax={Number((bounds.max * 100).toFixed(1))}
        aria-valuenow={Number((bounds.value * 100).toFixed(1))}
        tabIndex={0}
        onPointerDown={beginResize}
        onPointerMove={onResizeMove}
        onPointerUp={finishResize}
        onPointerCancel={cancelResize}
        onLostPointerCapture={() => {
          if (dragRef.current) cancelResize();
        }}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          applyRatio(0.5);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setRatioMenu({ x: event.clientX, y: event.clientY });
        }}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 0.1 : 0.03;
          if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
            event.preventDefault();
            nudge(-step);
          } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
            event.preventDefault();
            nudge(step);
          } else if (event.key === "Home") {
            // 与 WorkspaceSplit 对齐：跳到最小边界（first 侧最小宽度）。
            event.preventDefault();
            applyRatio(bounds.min);
          } else if (event.key === "End") {
            // 跳到最大边界（second 侧最小宽度）。
            event.preventDefault();
            applyRatio(bounds.max);
          } else if (event.key === "Enter") {
            // 双击/回车复位为 50%。
            event.preventDefault();
            applyRatio(0.5);
          } else if (event.key === "Escape") {
            event.preventDefault();
            setRatioMenu(null);
            if (dragRef.current) cancelResize();
          }
        }}
      >
        {horizontal && <span className="fw-divider-caps" aria-hidden="true" />}
        {ratioHint && <span className="fw-divider-ratio">{ratioHint}</span>}
      </div>
      {ratioMenu && (
        <PointerMenu
          open={ratioMenu !== null}
          x={ratioMenu.x}
          y={ratioMenu.y}
          label={t("fw.divider.ratioMenu")}
          className="fw-divider-menu"
          trapFocus={false}
          onClose={() => setRatioMenu(null)}
        >
          {[0.25, 1 / 3, 0.5, 2 / 3, 0.75].map((ratio) => (
            <button
              key={ratio}
              type="button"
              role="menuitem"
              onClick={() => applyRatio(ratio)}
              className={Math.abs(node.ratio - ratio) < 0.005 ? "is-current" : ""}
            >
              {Math.round(ratio * 100)} : {Math.round((1 - ratio) * 100)}
            </button>
          ))}
        </PointerMenu>
      )}
      <div className="fw-split-child fw-split-child-second">
        <SplitRender
          node={node.second}
          pageActive={pageActive}
          maximizedPaneId={maximizedPaneId}
          dropHintPane={dropHintPane}
          dropHint={dropHint}
          onHoverZone={onHoverZone}
          layoutEditMode={layoutEditMode}
          projectRoot={projectRoot}
          projectId={projectId}
          onPreviewSelectionChange={onPreviewSelectionChange}
          renderInspector={renderInspector}
        />
      </div>
    </div>
  );
}
