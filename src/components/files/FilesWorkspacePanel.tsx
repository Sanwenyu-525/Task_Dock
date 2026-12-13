//! 文件工作区主面板：顶部工具栏 + 递归分割树渲染 + 布局抽屉 + 协作接入。
//!
//! 架构边界（任务规范 Phase 0 方案）：
//! - 复用工作台 Shell（WorkbenchShell 路由槽），不造第二套窗口/导航；
//! - 树形状与窗格状态在 `useFilesWorkspaceStore`；目录数据在 `dirCache`；
//! - 持久化经 `filesWorkspace/persist.ts` 写独立设置键，不写 workbench_layout /
//!   workspace_instances.layout_json；
//! - 外部 OS 拖入经 fileDrop 仲裁认领（priority 20 > 暂存架 10），只接受本地
//!   文件路径并以「复制」语义投递到命中的分栏——外部来源默认不删用户源文件；
//! - Agent/其他模块入口：`openFilesWorkspacePath`（本文件导出）显式打开目录。

import FilesWorkspaceToolbar from "./FilesWorkspaceToolbar";
// The route is already lazy; its primary pane must be available at the first mount.
import FilePane from "./FilePane";
import { TransferConflictDialog } from "./TransferConflictDialog";
import type { FsTransferDecision } from "../../lib/contracts/models/file-workspace";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  Columns2,
  FolderPlus,
  FolderTree,
  LayoutGrid,
  LayoutPanelTop,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Plus,
  Rows2,
  Save,
  Square,
  Columns3,
  FolderOpen,
  FolderSearch,
  Search,
  Files,
  Redo2,
  Undo2,
  PenLine,
  Check,
  AlertTriangle,
  ChevronDown,
  Copy,
  Move,
  Scissors,
  Archive,
  Eye,
} from "lucide-react";

import DropdownMenu, { type DropdownMenuItem } from "../ui/DropdownMenu";
import SplitButton from "../ui/SplitButton";
import PointerMenu from "../ui/PointerMenu";
import { centerPopupInViewport } from "../ui/positioning";
import { Dialog } from "../ui/Dialog";
import Popover from "../ui/Popover";
import "./files.css";
import { useLocale } from "../../hooks/useLocale";
import { errorMessage } from "../../lib/errors";
import OpenFolderLocations, { DirRow } from "./OpenFolderLocations";
import { isLogged, startOperation, startTracedOperation } from "../../lib/diagnostics";
import { showDeleteJobOutcome, showFileJobOutcome, showFsOpOutcome } from "./fsOpFeedback";
import {
  fsCopyJobStart,
  fsDragOut,
  fsMoveJobStart,
  fsDeleteJobStart,
  fsDeleteVerifiedDuplicates,
  projectFoldersList,
  fsStat,
  clipboardSequenceNow,
  clipboardReadFilesForPaste,
  shelfDownloadFileToFolder,
  dragPayloadCommitFolder,
  shelfDownloadImageToFolder,
  type FsOpReport,
  type VerifiedDuplicateDeleteGroup,
} from "../../lib/bridge";
import {
  finishFileJob,
  registerFileJob,
} from "../../lib/filesWorkspace/fileJobs";
import { FW_EVENT, type FwEventDetailMap } from "../../lib/filesWorkspace/events";
import { paneFilterActive } from "../../lib/filesWorkspace/paneSearch";
import { useMenuTransfer } from "./useMenuTransfer";
import {
  DirLoadAbortedError,
  DirLoadLimitError,
  SELECT_ALL_MAX_ENTRIES,
  getDirState,
  invalidateDirs,
  loadAllDir,
} from "../../lib/filesWorkspace/dirCache";
import {
  LAYOUT_PRESETS,
  MAX_TABS_PER_PANE,
  defaultTree,
  hasPane,
  paneIds,
  type SplitDirection,
  type SplitNode,
} from "../../lib/filesWorkspace/model";
import {
  cancelFwDrag,
  finishFwDrag,
  getFwDragState,
  isFwDragging,
  moveFwDrag,
  sameZone,
  subscribeFwDrag,
  getFwClipboard,
  setFwClipboard,
  stampFwClipboardSequence,
  clearFwClipboard,
  useFwClipboard,
  resolveEffect,
  type FwDropZone,
} from "../../lib/filesWorkspace/interactions";
import {
  bindSettingsStore,
  FILE_WORKSPACE_SETTING_KEY,
  GLOBAL_STATE_KEY,
  isOwnFilesWorkspaceState,
  normalizePersisted,
} from "../../lib/filesWorkspace/persist";
import { dropTargetAt, registerFileDropConsumer, discardOperation, type DropPayloadMeta, type FileDropPayloadHandler } from "../../lib/fileDrop";
import {
  canDropToDirectory,
  fileUrlOf,
  imageUrlOf,
  type DragPayloadView,
} from "../../lib/dragPayload";
import {
  useFilesWorkspaceStore,
  tabTitle,
  type ApplyTemplateResult,
} from "../../store/useFilesWorkspaceStore";
import { useTransferStore } from "../../store/useTransferStore";
import { resolvePathInputs } from "../../lib/crossTab/fileKinds";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { hasOverlay } from "../../lib/overlayStack";
import { useWorkbenchPageActive } from "../../lib/windowHost";
import type { OperationPreview, WorkspaceProject } from "../../lib/bridge";
import { parentOf, basename, normalizePath, samePath } from "../../lib/filesWorkspace/pathUtils";
import { classifyAddressInput } from "../../lib/filesWorkspace/addressInput";
import { pickFolder, validateFolderPath, type PickFolderResult } from "../../lib/filesWorkspace/folderPicker";
import { openDirInFilesWorkspace } from "../../lib/filesWorkspace/reveal";
import {
  detectTransferConflicts,
  checkSourcesExist,
  remainingSourcesAfterTransfer,
  filterTransferablePaths,
  pickAutomaticTarget,
  transferRefreshDirs,
  type ConflictStrategy,
  type TransferConflict,
  type TransferEffect,
  type TransferTarget,
} from "../../lib/filesWorkspace/transfer";

import OperationQueueBar from "./OperationQueueBar";
import BatchRenameDialog, { type BatchRenameRequest } from "./BatchRenameDialog";
import FolderCompareDialog, { type CompareRequest } from "./FolderCompareDialog";
import QuickPreviewDialog, { type PreviewRequest, type PreviewRequestDetail } from "./QuickPreviewDialog";
import type { FileEditorTarget } from "./editor/FileEditorDialog";
import { fileEditKind } from "./editor/fileEditKind";
import FilePreviewPane from "./FilePreviewPane";
import TrashDropTarget from "./TrashDropTarget";
import {
  buildPreviewSelection,
  emptyPreviewSelection,
  type FilePreviewTarget,
  type PreviewSelectionSnapshot,
} from "../../lib/filesWorkspace/previewSelection";
import {
  PREVIEW_LIST_MIN_WIDTH,
  PREVIEW_PANE_MAX_RATIO,
  type InspectorDirectoryOverview,
} from "../../lib/filesWorkspace/previewLayout";
import {
  PREVIEW_PANE_MAX_WIDTH,
  PREVIEW_PANE_MIN_WIDTH,
} from "../../lib/filesWorkspace/persist";
import WorkspaceSearchDialog from "./WorkspaceSearchDialog";
import { buildWorkspaceSearchSources } from "../../lib/filesWorkspace/searchSources";
import type { ProjectFolderBinding } from "../../lib/filesWorkspace/contracts";
import WorkspaceFoldersDialog from "./WorkspaceFoldersDialog";
import DuplicateFinderDialog, { type DuplicateDeleteOutcome } from "./DuplicateFinderDialog";
import OperationPreviewDialog from "./OperationPreviewDialog";
import {
  needsRecursivePreview,
  previewFileOperation,
  previewRequiresConfirmation,
} from "../../lib/filesWorkspace/operationPreview";
const RecycleWorkspaceView = lazy(() => import("./RecycleWorkspaceView"));
import { pruneScrollSessions } from "./FileList";

/** 最小窗格尺寸（CSS px）：分割比例按容器实测换算钳制。 */
const MIN_PANE_W = 220;
const MIN_PANE_H = 140;

/**
 * 检查器宽度的**硬上限**：同时受硬天花板（720）、「列表至少保留 340px」和
 * 「检查器最多占主体宽度 45%」三重约束。宽窗格不再允许检查器无限拉宽，
 * 避免文件列表在 1200/1440 下被压成窄条。
 * 没有实测宽度（`availableWidth = 0`，首帧 / jsdom）时只返回硬天花板。
 */
export function previewPaneMaxWidth(availableWidth: number): number {
  if (availableWidth <= 0) return PREVIEW_PANE_MAX_WIDTH;
  const ratioLimit = Math.floor(availableWidth * PREVIEW_PANE_MAX_RATIO);
  return Math.max(
    PREVIEW_PANE_MIN_WIDTH,
    Math.min(
      PREVIEW_PANE_MAX_WIDTH,
      availableWidth - PREVIEW_LIST_MIN_WIDTH,
      ratioLimit,
    ),
  );
}

/**
 * 检查器内联宽度：受持久化宽度、目录窗格实测宽度和「列表至少保留 340px」三重约束。
 * `availableWidth = 0` 表示尚未实测（首帧 / jsdom），此时退回持久化值，
 * 不把「暂时测不到宽度」当成窄窗格处理。
 */
export function fitPreviewPaneWidth(width: number, availableWidth: number): number {
  if (availableWidth <= 0) return width;
  const max = previewPaneMaxWidth(availableWidth);
  return Math.min(max, Math.max(PREVIEW_PANE_MIN_WIDTH, width));
}

// store 的串行写入链绑定设置存储（模块加载即绑定，幂等）。
bindSettingsStore(() => useSettingsStore.getState());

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

function SplitRender({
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

/** 触发点是否真实可见：offsetParent 为 null（display:none / 祖先隐藏）或矩形零尺寸都视为不可见。 */
function isElementVisible(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (el.offsetParent === null) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * 抽屉锚点解析（纯函数，便于回归）：优先打开时的触发点；它被隐藏后跟随另一可见
 * 按钮；两个都不可见返回 null，由 positionOverride 退化为视口居中，而不是落到原点。
 */
export function resolveDrawerAnchor(
  origin: "toolbar" | "more",
  layoutVisible: boolean,
  moreVisible: boolean,
): "layout" | "more" | null {
  if (origin === "more") return moreVisible ? "more" : layoutVisible ? "layout" : null;
  return layoutVisible ? "layout" : moreVisible ? "more" : null;
}

/** 锚点全部不可见时的视口居中退化位置；有锚点或抽屉未打开时返回 null。 */
export function drawerCenterOverride(
  open: boolean,
  anchor: "layout" | "more" | null,
  viewport: { width: number; height: number },
  size: { width: number; height: number } = { width: 280, height: 320 },
): { left: number; top: number } | null {
  if (!open || anchor !== null) return null;
  return centerPopupInViewport(size, viewport);
}

/**
 * 抽屉锚点可见性监听：窗口尺寸变化与**父容器**尺寸变化都要触发重算。
 * 返回取消订阅函数（组件卸载/抽屉关闭时调用）。
 */
export function watchAnchorResize(el: HTMLElement | null, onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  let observer: ResizeObserver | null = null;
  if (el && typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(onChange);
    observer.observe(el);
  }
  return () => {
    window.removeEventListener("resize", onChange);
    observer?.disconnect();
  };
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

// ── 主面板 ──────────────────────────────────────────────────────────────

/** 「打开文件夹」的落点语义：当前新标签 / 替换当前目录 / 四方向新分栏。 */
export type OpenFolderMode = "newTab" | "replace" | "left" | "right" | "top" | "bottom";

interface PanelProps {
  project: WorkspaceProject | null;
}

export default function FilesWorkspacePanel({ project }: PanelProps) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const pageActive = useWorkbenchPageActive() ?? true;

  const tree = useFilesWorkspaceStore((s) => s.tree);
  const panes = useFilesWorkspaceStore((s) => s.panes);
  const activePaneId = useFilesWorkspaceStore((s) => s.activePaneId);
  const maximizedPaneId = useFilesWorkspaceStore((s) => s.maximizedPaneId);
  const hydrated = useFilesWorkspaceStore((s) => s.hydrated);
  const layoutEditMode = useFilesWorkspaceStore((s) => s.layoutEditMode);
  const undoCount = useFilesWorkspaceStore((s) => s.layoutHistory.length);
  const redoCount = useFilesWorkspaceStore((s) => s.layoutFuture.length);
  const stashed = useFilesWorkspaceStore((s) => s.stashed);
  const recentDirs = useFilesWorkspaceStore((s) => s.recentDirs);
  const pinnedDirs = useFilesWorkspaceStore((s) => s.pinnedDirs);
  const workspaceFolders = useFilesWorkspaceStore((s) => s.workspaceFolders);
  const selectionMap = useFilesWorkspaceStore((s) => s.selection);
  const previewPaneOpen = useFilesWorkspaceStore((s) => s.previewPaneOpen);
  const previewPaneWidth = useFilesWorkspaceStore((s) => s.previewPaneWidth);
  const store = useFilesWorkspaceStore;

  const [dropHint, setDropHint] = useState<FwDropZone | null>(null);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const layoutBtnRef = useRef<HTMLButtonElement>(null);
  /** 窄内容区「模板/存为模板」按钮被收纳进更多菜单后，抽屉改锚到更多按钮，避免锚点隐藏后浮层落到视口原点。 */
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const [drawerAnchor, setDrawerAnchor] = useState<"toolbar" | "more">("toolbar");
  /** 抽屉打开期间窗口/布局尺寸变化时重算锚点可见性（触发按钮被收纳后换锚点或退化为居中）。 */
  const [anchorTick, setAnchorTick] = useState(0);
  const [openFolder, setOpenFolder] = useState<{ paneId: string; mode: OpenFolderMode } | null>(null);
  const [openFolderPath, setFolderPath] = useState("");
  const [inlineRecycleJobId, setInlineRecycleJobId] = useState<string | null>(null);
  const folderPane = openFolder ? panes[openFolder.paneId] : null;
  const folderTab = folderPane?.tabs.find((tab) => tab.tabId === folderPane.activeTabId);
  const [pickBusy, setPickBusy] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [settingsRevision, setSettingsRevision] = useState(0);
  /** 应用用户模板前的确认（替换整个工作现场，需明确提示并可先保存）。 */
  const [templatePending, setTemplatePending] = useState<{ id: string; name: string } | null>(null);
  /** 关闭其他区域时容量不足：收纳 or 取消（不得静默丢弃）。 */
  const [closeOthersBlocked, setCloseOthersBlocked] = useState<number | null>(null);
  const hoverZoneRef = useRef<FwDropZone | null>(null);
  const nativeDragOut = useRef(false);
  const hydrateGenRef = useRef(0);
  /** 已从持久化恢复过（true 后不再被「设置晚到补恢复」覆盖）。 */
  const savedHydratedRef = useRef(false);
  /** 键盘删除模式：Shift+Delete = 永久删除（独立确认语义）。 */
  /** 快速传输目标选择器（F5/F6 无明确目标、右键“复制到/移动到”）。 */
  const [transferPicker, setTransferPicker] = useState<{
    effect: TransferEffect;
    paths: string[];
    sourcePaneId: string;
    epoch: number;
  } | null>(null);
  /** 整批只弹一次；每个来源各自保留决策。 */
  const [conflictPending, setConflictPending] = useState<{
    effect: TransferEffect;
    paths: string[];
    targetDir: string;
    conflicts: TransferConflict[];
    after?: (report: FsOpReport | null) => void;
    validateContext?: () => boolean;
  } | null>(null);
  /** 大量复制/移动前的只读预演；确认后才进入冲突决策或执行。 */
  const [previewPending, setPreviewPending] = useState<{
    preview: OperationPreview;
    paths: string[];
    targetDir: string;
    effect: TransferEffect;
    after?: (report: FsOpReport | null) => void;
    validateContext?: () => boolean;
  } | null>(null);
  /** F5/F6 多窗格时优先复用上次目标（会话内）。 */
  const lastTransferTargetRef = useRef<string | null>(null);
  /** 批量重命名：预览/冲突拦截/后端逐项执行。 */
  const [batchRenameRequest, setBatchRenameRequest] = useState<BatchRenameRequest | null>(null);
  /** 文件夹对比：来源目录 + 其他窗格目标；哈希只在对话框内显式触发。 */
  const [compareRequest, setCompareRequest] = useState<CompareRequest | null>(null);
  /** 快速预览：同一目录的文件列表随请求携带，左右方向键切换。 */
  const [previewRequest, setPreviewRequest] = useState<PreviewRequest | null>(null);
  /** 异步交接只允许修改仍在显示的请求；事件内同步更新，避免等待 React 提交。 */
  const previewRequestRef = useRef<PreviewRequest | null>(null);
  const previewReturnSeq = useRef(0);
  /** 当前弹窗是否由右侧面板「在独立窗口中打开」发起：决定是否提供「返回面板预览」。 */
  const [previewFromPanel, setPreviewFromPanel] = useState(false);
  /** 预览请求序号：每次用户发起预览都生成新的请求身份（关闭后重开不复用位置）。 */
  const previewRequestSeq = useRef(0);
  /** 右侧检查器：活动窗格的选择快照（唯一来源仍是 store.selection）。 */
  const [previewSelection, setPreviewSelection] = useState<PreviewSelectionSnapshot | null>(null);
  /** 同步镜像：面板发起预览时读最近一次快照，不因 setState 延迟拿到旧列表。 */
  const previewSelectionRef = useRef(previewSelection);
  previewSelectionRef.current = previewSelection;
  /** 页面内容宽度：决定检查器是内联分栏还是窄窗抽屉。 */
  const [containerWidth, setContainerWidth] = useState(0);
  /**
   * Ctrl+A 全选整个目录（含未加载分页）的进度。`loaded` 是已并入目录缓存的
   * 可见条目数；后端不提供总数，因此只展示真实已加载量，不伪造百分比。
   */
  const [selectAllProgress, setSelectAllProgress] = useState<{
    path: string;
    loaded: number;
    pages: number;
    cancelling: boolean;
  } | null>(null);
  const selectAllAbortRef = useRef<AbortController | null>(null);
  const [workspaceSearchOpen, setWorkspaceSearchOpen] = useState(false);
  const [workspaceFoldersOpen, setWorkspaceFoldersOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [searchProjectFolders, setSearchProjectFolders] = useState<ProjectFolderBinding[]>([]);
  // 搜索来源包含 SQLite 注册目录：打开搜索时拉一次，避免只显示上次弹窗留下的旧列表。
  useEffect(() => {
    if (workspaceSearchOpen) void useFilesWorkspaceStore.getState().loadWorkspaceFolders();
  }, [workspaceSearchOpen]);
  // 项目绑定目录走 `project_folders` 最小 API；失败如实提示，不静默把项目来源缩成根目录。
  useEffect(() => {
    if (!workspaceSearchOpen || !project?.id) {
      setSearchProjectFolders([]);
      return;
    }
    let alive = true;
    projectFoldersList(project.id)
      .then((list) => {
        if (alive) setSearchProjectFolders(list);
      })
      .catch((error) => {
        if (!alive) return;
        setSearchProjectFolders([]);
        showToast(errorMessage(error), { kind: "error" });
      });
    return () => {
      alive = false;
    };
  }, [workspaceSearchOpen, project?.id, showToast]);
  /** 标题栏二级入口：files = 文件工作区；recycle = 文件回收站索引视图。
      两者共用同一外壳与虚拟列表语言，但操作权限完全隔离。 */
  const [source, setSource] = useState<"files" | "recycle">("files");
  const sourceRef = useRef(source);
  sourceRef.current = source;

  /**
   * 文件现场作用域：`project` 读写 `project:<id>` 现场；`global` 读写跨项目共用的
   * `global` 现场。它只决定「浏览现场」，不代表目录被项目拥有，也不改变顶栏项目选择。
   */
  const [viewScope, setViewScope] = useState<"project" | "global">(project?.id ? "project" : "global");
  /** 用户显式切过作用域后，项目切换不再改写它（全局现场在所有项目之间共用）。 */
  const scopeTouchedRef = useRef(false);

  // 未显式选择作用域时：有当前项目默认进项目现场，没有项目退到全局现场（不自动选项目）。
  useEffect(() => {
    if (scopeTouchedRef.current) return;
    setViewScope(project?.id ? "project" : "global");
  }, [project?.id]);

  const paneTargets = useMemo<TransferTarget[]>(() => {
    const ids = paneIds(tree);
    return ids
      .map((paneId) => {
        const pane = panes[paneId];
        const tab = pane?.tabs.find((item) => item.tabId === pane.activeTabId);
        return tab
          ? {
              paneId,
              label: tabTitle(tab),
              dir: tab.path,
              active: paneId === activePaneId,
            }
          : null;
      })
      .filter((item): item is TransferTarget => Boolean(item));
  }, [tree, panes, activePaneId]);

  const searchSources = useMemo(
    () => paneTargets.map((target) => ({ paneId: target.paneId, label: target.label, path: target.dir })),
    [paneTargets],
  );

  /**
   * 搜索对话框的额外范围：项目根、注册目录、固定目录与最近目录。
   * 只给搜索用；重复文件查找仍只扫描已打开窗格，避免默认扩大磁盘扫描。
   */
  const workspaceSearchSources = useMemo(
    () =>
      buildWorkspaceSearchSources({
        paneSources: searchSources,
        project: project ? { id: project.id, name: project.name, rootPath: project.rootPath } : null,
        projectFolders: searchProjectFolders,
        workspaceFolders,
        pinnedDirs,
        recentDirs,
      }),
    [searchSources, project, searchProjectFolders, workspaceFolders, pinnedDirs, recentDirs],
  );

  /**
   * 项目已选中且处于项目现场时，才读写 `project:<id>`；否则统一落到跨项目共用的
   * `global` 现场。作用域只影响浏览现场，不改变顶栏的项目选择。
   */
  const projectScoped = viewScope === "project" && Boolean(project?.id);
  const viewStateKey = projectScoped && project ? `project:${project.id}` : GLOBAL_STATE_KEY;
  const toolbarFolderScope = useRef(0);
  useLayoutEffect(() => () => {
    toolbarFolderScope.current += 1;
  }, [viewStateKey, pageActive, source]);
  const folderDialogRequest = useRef(0);
  useLayoutEffect(() => () => {
    folderDialogRequest.current += 1;
  }, [openFolder, openFolderPath, project?.id, viewStateKey]);
  /** 只有项目现场才把项目根当默认落点；全局现场对项目根目录的变化完全无感。 */
  const viewDefaultRoot = projectScoped ? (project?.rootPath ?? null) : null;

  // ── 现场 hydration（代际令牌防串位：项目切换与作用域切换共用同一通道）────
  useEffect(() => {
    const gen = ++hydrateGenRef.current;
    const persisted = normalizePersisted(
      (useSettingsStore.getState().settings as unknown as Record<string, unknown> | null)?.[
        FILE_WORKSPACE_SETTING_KEY
      ],
    );
    const saved = persisted.states[viewStateKey];
    if (saved) {
      savedHydratedRef.current = true;
      store.getState().hydrate(saved, viewStateKey);
    } else {
      // 无已存现场：单窗格空布局；仅项目现场且存在项目根目录时，第一窗格打开根目录。
      // 全局现场不自动打开当前项目根目录，避免把项目现场混进全局浏览。
      // （设置若尚未加载完成，下面的订阅会在设置到达后补一次恢复。）
      const freshTree = defaultTree();
      store.getState().hydrate({ tree: freshTree, panes: [], activePaneId: paneIds(freshTree)[0] }, viewStateKey);
      if (viewDefaultRoot) {
        store.getState().openInPane(paneIds(freshTree)[0], viewDefaultRoot, "newTab");
      }
    }
    if (gen === hydrateGenRef.current) {
      store.getState().setStateKey(viewStateKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewStateKey, projectScoped, viewDefaultRoot]);

  // 模板列表读取：设置变化时刷新（修订号触发）。
  const persisted = useMemo(
    () => normalizePersisted(
      (useSettingsStore.getState().settings as unknown as Record<string, unknown> | null)?.[
        FILE_WORKSPACE_SETTING_KEY
      ],
    ),
    // settingsRevision 作为依赖：设置写入后重建模板列表。
    [settingsRevision],
  );

  /**
   * 工具栏快捷模板：最近使用优先（过滤已删除模板），不足 2 个按模板顺序补齐；
   * 只取前 2 个，其余走紧凑菜单。无模板时整个入口不渲染。
   */
  const quickTemplates = useMemo(() => {
    const byId = new Map(persisted.templates.map((tpl) => [tpl.id, tpl]));
    const picked: Array<{ id: string; name: string }> = [];
    const seen = new Set<string>();
    for (const id of persisted.recentTemplates) {
      if (picked.length >= 2) break;
      const tpl = byId.get(id);
      if (!tpl || seen.has(id)) continue;
      seen.add(id);
      picked.push({ id: tpl.id, name: tpl.name });
    }
    for (const tpl of persisted.templates) {
      if (picked.length >= 2) break;
      if (seen.has(tpl.id)) continue;
      seen.add(tpl.id);
      picked.push({ id: tpl.id, name: tpl.name });
    }
    return picked;
  }, [persisted]);

  /** 未进入快捷按钮的模板：宽栏从下拉箭头进入，窄栏从「模板」图标菜单进入。 */
  const remainingTemplates = useMemo(() => {
    const quick = new Set(quickTemplates.map((tpl) => tpl.id));
    return persisted.templates.filter((tpl) => !quick.has(tpl.id));
  }, [persisted.templates, quickTemplates]);
  useEffect(() => {
    const unsub = useSettingsStore.subscribe(() => {
      setSettingsRevision((n) => n + 1);
      // P0 竞态：settings 异步加载晚于面板挂载时，首次 hydrate 用的是空设置——
      // 已存布局若不在此补恢复，用户一操作就会被空布局覆盖。
      if (!savedHydratedRef.current) {
        const settings = useSettingsStore.getState().settings;
        if (settings) {
          const stateKey = store.getState().stateKey;
          const normalized = normalizePersisted(
            (settings as unknown as Record<string, unknown> | null)?.[FILE_WORKSPACE_SETTING_KEY],
          );
          const saved = normalized.states[stateKey];
          if (saved && !isOwnFilesWorkspaceState(stateKey, saved)) {
            savedHydratedRef.current = true;
            store.getState().hydrate(saved, stateKey);
          }
        }
      }
    });
    return () => unsub();
  }, [store]);

  // 标签关闭/移出后立即释放对应滚动会话缓存（纯会话内内存，不落库）；
  // 收纳标签仍保留位置，标签彻底从所有窗格与收纳中消失才驱逐。
  useEffect(() => {
    const live = new Set<string>();
    for (const pane of Object.values(panes)) for (const tab of pane.tabs) live.add(tab.tabId);
    for (const tab of stashed) live.add(tab.tabId);
    pruneScrollSessions(live);
  }, [panes, stashed]);

  // 抽屉打开期间监听窗口与父容器尺寸变化：锚点按钮被容器查询收纳/恢复后，重算可见触发点。
  // 只监听 window.resize 会漏掉「窗口不变、面板/分栏变窄」导致的按钮隐藏。
  useEffect(() => {
    if (!layoutOpen) return;
    return watchAnchorResize(rootRef.current, () => setAnchorTick((n) => n + 1));
  }, [layoutOpen]);

  // 抽屉锚点退化：优先打开时的触发点；它被隐藏（display:none / 零尺寸）后跟随另一
  // 个可见按钮；两个都不可见时不锚到视口原点，改由 positionOverride 退化为视口居中。
  const layoutAnchorVisible = isElementVisible(layoutBtnRef.current);
  const moreAnchorVisible = isElementVisible(moreBtnRef.current);
  const drawerAnchorKind = resolveDrawerAnchor(drawerAnchor, layoutAnchorVisible, moreAnchorVisible);
  const drawerAnchorRef =
    drawerAnchorKind === "layout" ? layoutBtnRef : drawerAnchorKind === "more" ? moreBtnRef : null;
  const drawerPositionOverride = drawerCenterOverride(layoutOpen, drawerAnchorKind, {
    width: window.innerWidth,
    height: window.innerHeight,
  });
  void anchorTick;

  // 「打开文件夹」事件（空窗格 / 标签栏 + / 窗格菜单）
  useEffect(() => {
    const onOpen = (e: Event) => {
      const paneId = (e as CustomEvent<string>).detail;
      setFolderPath("");
      setPickError(null);
      setOpenFolder({ paneId, mode: "newTab" });
    };
    window.addEventListener(FW_EVENT.openFolder, onOpen);
    return () => window.removeEventListener(FW_EVENT.openFolder, onOpen);
  }, []);

  // 资源管理面板 / 其他入口：跳到回收站数据源（不新建窗口、不新增页面）。
  useEffect(() => {
    const onOpenRecycle = () => setSource("recycle");
    window.addEventListener(FW_EVENT.openRecycle, onOpenRecycle);
    return () => window.removeEventListener(FW_EVENT.openRecycle, onOpenRecycle);
  }, []);

  // 批量重命名：FilePane 右键/选中上下文只派发请求，对话框由面板统一持有。
  useEffect(() => {
    const onBatch = (e: Event) => {
      const detail = (e as CustomEvent<BatchRenameRequest>).detail;
      if (!detail?.paths || detail.paths.length < 2) return;
      setBatchRenameRequest({ paneId: detail.paneId, paths: [...detail.paths] });
    };
    window.addEventListener(FW_EVENT.batchRename, onBatch);
    return () => window.removeEventListener(FW_EVENT.batchRename, onBatch);
  }, []);

  // 文件夹对比：来源取当前目录（单选目录时取该目录），目标只列其他已打开窗格。
  useEffect(() => {
    const onCompare = (e: Event) => {
      const detail = (e as CustomEvent<{ paneId: string; paths: string[] }>).detail;
      if (!detail?.paneId) return;
      void (async () => {
        const s = store.getState();
        const pane = s.panes[detail.paneId];
        const tab = pane?.tabs.find((item) => item.tabId === pane.activeTabId);
        if (!tab) return;
        let sourceDir = tab.path;
        let sourceLabel = tabTitle(tab);
        if (detail.paths?.length === 1) {
          try {
            const [stat] = await fsStat([detail.paths[0]]);
            if (stat?.exists && stat.kind === "dir") {
              sourceDir = stat.path;
              sourceLabel = basename(stat.path);
            }
          } catch {
            // 选择项已失效时回退到当前目录，不阻断对比入口。
          }
        }
        const targets = paneTargets.filter(
          (item) => item.paneId !== detail.paneId && item.dir.toLocaleLowerCase() !== sourceDir.toLocaleLowerCase(),
        );
        if (!targets.length) {
          showToast(t("fw.compare.noTarget"), { kind: "warning" });
          return;
        }
        setCompareRequest({ sourceDir, sourceLabel, targets });
      })();
    };
    window.addEventListener(FW_EVENT.compare, onCompare);
    return () => window.removeEventListener(FW_EVENT.compare, onCompare);
  }, [paneTargets, showToast, store, t]);

  // 快速预览：FilePane 携带当前目录的可见文件列表，方向键可安全切换。
  // 请求身份在这里生成（唯一容器）：每次用户发起预览都是新 identity，
  // 关闭后重开同一文件不会复用上一次的浏览位置。
  useEffect(() => {
    const onPreview = (e: Event) => {
      const detail = (e as CustomEvent<PreviewRequestDetail>).detail;
      if (!detail?.path) return;
      previewRequestSeq.current += 1;
      setPreviewFromPanel(false);
      const request = {
        ...detail,
        entries: (detail.entries ?? []).map((entry) => ({ ...entry })),
        requestId: `fw-preview-${previewRequestSeq.current}-${Date.now()}`,
      };
      previewRequestRef.current = request;
      setPreviewRequest(request);
    };
    window.addEventListener(FW_EVENT.preview, onPreview);
    return () => {
      window.removeEventListener(FW_EVENT.preview, onPreview);
      previewRequestRef.current = null;
    };
  }, []);

  /**
   * 面板 → 独立预览弹窗：复用同一 `PreviewRequest` 契约与同一个弹窗容器，
   * 不复制预览系统。导航列表只取**来源窗格最近一次上报的可见列表**（排序/过滤/
   * 隐藏文件设置与窗格一致）；快照缺失或目标不在其中时退回单文件，
   * 不再用目录缓存另拼一份可能不符合当前视图的列表。
   */
  const openPreviewFromPanel = useCallback((target: FilePreviewTarget) => {
    const snapshot = previewSelectionRef.current;
    const entries = snapshot?.paneId === target.paneId && samePath(snapshot.dir, target.dir)
      ? snapshot.entries.map((entry) => ({ ...entry }))
      : [];
    previewRequestSeq.current += 1;
    setPreviewFromPanel(true);
    const request: PreviewRequest = {
      requestId: `fw-preview-${previewRequestSeq.current}-${Date.now()}`,
      paneId: target.paneId,
      path: target.path,
      dir: target.dir,
      entries,
    };
    previewRequestRef.current = request;
    setPreviewRequest(request);
  }, []);

  /**
   * 弹窗「在面板中预览」的交接入口（唯一写选择的地方）：
   * 校验来源窗格仍在、仍停在该目录 → 选中当前预览文件 → 关闭弹窗并恢复面板。
   * 来源窗格已关闭/目录已切换时只给提示并保留弹窗，不返回不相关的文件。
   */
  const returnPreviewToPanel = useCallback(
    async (target: FilePreviewTarget) => {
      const request = previewRequestRef.current;
      if (!request) return;
      const attempt = ++previewReturnSeq.current;
      const currentRequest = () =>
        previewRequestRef.current?.requestId === request.requestId && previewReturnSeq.current === attempt;
      const sourceAvailable = () => {
        const pane = useFilesWorkspaceStore.getState().panes[target.paneId];
        const tab = pane?.tabs.find((candidate) => candidate.tabId === pane.activeTabId);
        return Boolean(tab && samePath(tab.path, target.dir));
      };
      if (!sourceAvailable()) {
        showToast(t("fw.preview.returnFailed"), { kind: "warning" });
        return;
      }
      try {
        const stats = await fsStat([target.path]);
        if (!currentRequest()) return;
        if (!sourceAvailable()) {
          showToast(t("fw.preview.returnFailed"), { kind: "warning" });
          return;
        }
        const stat = stats.find((candidate) => samePath(candidate.path, target.path));
        if (!stat?.exists || stat.kind === "dir" || stat.kind === "missing") {
          showToast(t("fw.preview.refreshMissing"), { kind: "error" });
          return;
        }
      } catch (cause) {
        if (currentRequest()) {
          showToast(t("fw.preview.returnCheckFailed", { error: errorMessage(cause) }), { kind: "error" });
        }
        return;
      }
      const state = useFilesWorkspaceStore.getState();
      state.setActivePane(target.paneId);
      state.setSelection(target.paneId, [target.path], target.path);
      state.setPreviewPaneOpen(true);
      // FilePane 的选择上报要等一次渲染；先用同一纯函数构造一致快照，
      // 面板在弹窗关闭的同一帧就显示目标 B，而不是短暂闪回 A。
      const snapshot = previewSelectionRef.current;
      setPreviewSelection({
        ...buildPreviewSelection([target.path], [target.entry], target.paneId, target.dir),
        // 临时目标不能覆盖来源列表；返回原文件时 FilePane 的去重不会再次上报。
        entries: snapshot?.paneId === target.paneId && samePath(snapshot.dir, target.dir)
          ? snapshot.entries
          : request.entries,
      });
      previewRequestRef.current = null;
      setPreviewRequest(null);
      setPreviewFromPanel(false);
    },
    [showToast, t],
  );

  const closePreview = useCallback(() => {
    previewRequestRef.current = null;
    setPreviewRequest(null);
    setPreviewFromPanel(false);
  }, []);

  const editPreview = useCallback(async (target: FilePreviewTarget, files: FileEditorTarget[]) => {
    const request = previewRequestRef.current;
    const kind = fileEditKind(target.entry);
    if (!request || (kind !== "text" && kind !== "docx")) return;
    const stateKey = store.getState().stateKey;
    const currentRequest = () => previewRequestRef.current?.requestId === request.requestId;
    const sourceAvailable = () => {
      const state = store.getState();
      const pane = state.panes[target.paneId];
      const tab = pane?.tabs.find((candidate) => candidate.tabId === pane.activeTabId);
      return pageActive && !state.layoutEditMode && state.stateKey === stateKey
        && state.activePaneId === target.paneId && Boolean(tab && samePath(tab.path, target.dir));
    };
    if (!sourceAvailable()) {
      showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
      return;
    }
    try {
      const stats = await fsStat([target.path]);
      if (!currentRequest()) return;
      if (!sourceAvailable()) {
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      const stat = stats.find((candidate) => samePath(candidate.path, target.path));
      if (!stat?.exists || stat.kind !== "file") {
        showToast(t("fw.preview.refreshMissing"), { kind: "error" });
        return;
      }
    } catch (cause) {
      if (currentRequest()) showToast(errorMessage(cause), { kind: "error" });
      return;
    }
    const accepted = !window.dispatchEvent(new CustomEvent<FwEventDetailMap["requestEdit"]>(FW_EVENT.requestEdit, {
      cancelable: true,
      detail: { paneId: target.paneId, dir: target.dir, path: target.path, kind, files },
    }));
    if (accepted) closePreview();
    else showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
  }, [closePreview, pageActive, showToast, store, t]);

  // ── 右侧检查器：选择联动 ────────────────────────────────────────────
  /**
   * 只接受**当前活动窗格**的上报：旧窗格的晚到回调（或异步竞态）不得覆盖新选择。
   * 文件选择的权威仍是 store.selection，这里只缓存派生的预览目标。
   */
  const handlePreviewSelectionChange = useCallback((snapshot: PreviewSelectionSnapshot) => {
    if (snapshot.paneId !== useFilesWorkspaceStore.getState().activePaneId) return;
    setPreviewSelection(snapshot);
  }, []);

  /** 检查器开关：回收站数据源没有文件预览，明确提示而不是静默切换一个看不见的状态。 */
  const togglePreviewPane = useCallback(() => {
    if (sourceRef.current === "recycle") {
      showToast(t("fw.inspector.filesOnly"), { kind: "info" });
      return;
    }
    store.getState().setPreviewPaneOpen(!store.getState().previewPaneOpen);
  }, [showToast, store, t]);

  // 内容宽度：内联（分栏）↔ 窄窗抽屉的唯一切换依据。
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setContainerWidth(el.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const activePreviewSelection = useMemo(
    () =>
      previewSelection && previewSelection.paneId === activePaneId
        ? previewSelection
        : emptyPreviewSelection(activePaneId, ""),
    [previewSelection, activePaneId],
  );
  /**
   * 内嵌检查器渲染器：只交给活动窗格（`SplitRender`/`FilePane` 负责二次判定）。
   * 宽度按**窗格主体实测宽度**收敛，面板尚未实测时退回容器宽度，两者都没有时用持久化值。
   * 检查器始终作为窗格主体的右列内嵌，不再有浮层模式；宽度按既有 280 下限 / 720 上限
   * 与「列表优先 340px」收敛，窗格极窄时也不会浮起遮挡列表。
   */
  const renderInspector = useCallback(
    (availableWidth: number, directory?: InspectorDirectoryOverview, stacked = false) => {
      const basis = availableWidth > 0 ? availableWidth : containerWidth;
      return (
        <FilePreviewPane
          target={activePreviewSelection.target}
          summary={activePreviewSelection.summary}
          directory={directory}
          width={fitPreviewPaneWidth(previewPaneWidth, basis)}
          maxWidth={previewPaneMaxWidth(basis)}
          stacked={stacked}
          suspended={previewRequest !== null}
          pageActive={pageActive}
          onClose={() => store.getState().setPreviewPaneOpen(false)}
          onOpenWindow={openPreviewFromPanel}
          onCommitWidth={(width) => store.getState().setPreviewPaneWidth(width)}
          onNotice={(message, kind) => showToast(message, { kind: kind ?? "info" })}
        />
      );
    },
    [activePreviewSelection, containerWidth, pageActive, previewPaneWidth, previewRequest, showToast, store, openPreviewFromPanel],
  );
  /** 检查器只对「文件」数据源且开关打开时生效；回收站索引视图不挂检查器。 */
  const inspectorSlot = source === "files" && previewPaneOpen ? renderInspector : undefined;

  // A terminal event can carry the server's job ID before start IPC returns it.
  const unboundTransferStarts = useRef(0);
  const [, refreshTransferNotices] = useState(0);
  const activeTransferNotices = useRef(new Set<string>());
  const recentTransferNotices = useRef(new Set<string>());

  // ── 应用内拖拽/快速传输共用的真实文件操作 ────────────────────────────
  const applyFileDrop = useCallback(
    async (
      paths: string[],
      targetDir: string,
      effect: "copy" | "move",
      strategy: ConflictStrategy = "rename",
      decisions?: FsTransferDecision[],
    ): Promise<FsOpReport | null> => {
      // 操作 ID 与 trace 由前端生成、Rust 沿用：诊断与任务服务共享同一个 ID；
      // traceId 贯穿前端 operation → IPC → Rust 异步 worker 诊断事件，只做关联、不参与鉴权。
      const { operation: op, traceId } = startTracedOperation(
        "file",
        effect === "copy" ? "workspace_copy" : "workspace_move",
        {
          component: "文件工作区",
          metadata: { count: paths.length },
        },
      );
      let noticeId: string | undefined;
      try {
        op.stage("job");
        // 后端是标准 fsops 任务：状态、进度与取消全部来自 JobRegistry / 事件；
        // 外层不再套前端并发槽（它只约束 IPC 发起，约束不到真正在 worker 里执行的任务）。
        const start = effect === "copy" ? fsCopyJobStart : fsMoveJobStart;
        const initial = await (async () => {
          unboundTransferStarts.current += 1;
          try {
            const job = decisions
              ? await start(paths, targetDir, strategy, op.id, traceId, decisions)
              : await start(paths, targetDir, strategy, op.id, traceId);
            noticeId = job.id;
            activeTransferNotices.current.add(job.id);
            return job;
          } finally {
            unboundTransferStarts.current -= 1;
            if (unboundTransferStarts.current === 0) refreshTransferNotices((value) => value + 1);
          }
        })();
        // 即时快照只反映入队/预检结果：终态失败或取消如实归因；运行中不伪造成功或实时进度，
        // 业务终态由 Rust 按同一 operation_id 写入权威诊断。
        if (initial.status === "failed") {
          op.fail(
            {
              code: initial.failures[0]?.code ?? "FS_OP_JOB_FAILED",
              message: initial.message ?? undefined,
            },
            { stage: "job", metadata: { total: initial.total, failed: initial.failed } },
          );
        } else if (initial.status === "cancelled" || initial.status === "cancelling") {
          op.cancel(initial.message ?? undefined);
        }
        // 立即登记快照：终态任务（空选择/全部预检失败）不必等 2.5s 轮询。
        registerFileJob(initial);
        const { job: final, report } = await finishFileJob(initial.id);
        invalidateDirs(transferRefreshDirs(paths, targetDir));
        // 移动成功才清来源选择；取消/部分完成/报告缺失时源仍可能仍在，保留选择。
        if (effect === "move" && report) {
          const remaining = new Set(remainingSourcesAfterTransfer(report, paths));
          store
            .getState()
            .removePathsFromSelections(paths.filter((path) => !remaining.has(path)));
          // R10：目录移动后同步所有标签的 openedPath/path/history（含子路径）。
          // 一次批量更新 + 一次持久化；文件项无匹配时内部直接返回 0，无副作用。
          const movedDirs = report.entries
            .filter((e) => e.status === "ok" && e.target && e.target !== e.source)
            .map((e) => ({ from: e.source, to: e.target as string }));
          if (movedDirs.length > 0) store.getState().remapTabPathsBatch(movedDirs);
        }
        if (!final) {
          showFileJobOutcome({ effect, job: null, t, showToast });
          return null;
        }
        if (final.status === "cancelled" || final.status === "cancelling") {
          showFileJobOutcome({ effect, job: final, t, showToast });
          return report;
        }
        if (report) {
          // 业务终态由 Rust 写入诊断（同一 operation_id）；这里只把「失败了几项、
          // 主要原因是什么、下一步去哪里看」讲清楚，不重复上报同一故障。
          showFsOpOutcome({ effect, report, t, showToast });
          return report;
        }
        // 任务计数已确认，但逐项报告不可读：不得声称全部成功，也不清理任何源。
        showToast(t("fw.queue.reportUnavailable", {
          ok: final.ok,
          failed: final.failed,
          skipped: final.skipped,
          remaining: Math.max(0, final.total - final.done),
        }), { kind: "warning" });
        return null;
      } catch (e) {
        // IPC 抛错已由 invokeCommand 归属（含命令名/错误码）并 markLogged；
        // 只有未被归属的错误才补一条终态，不重复上报同一故障。
        if (!isLogged(e as object)) op.fail(e, { stage: "ipc" });
        showToast(errorMessage(e), { kind: "error" });
        return null;
      } finally {
        if (noticeId) {
          activeTransferNotices.current.delete(noticeId);
          recentTransferNotices.current.add(noticeId);
        }
        // Keep more than the queue's retained terminal history without an unbounded set.
        const recent = recentTransferNotices.current;
        while (recent.size > 128) {
          const oldest = recent.values().next();
          if (oldest.done) break;
          recent.delete(oldest.value);
        }
      }
    },
    [showToast, store, t],
  );

  /**
   * 统一入口：先检测同名冲突；有冲突只弹一次决策，再执行。
   * 冲突检测失败时中止（宁可不操作，也不静默按 rename 覆盖用户预期）。
   */
  const requestTransfer = useCallback(
    async (
      paths: string[],
      targetDir: string,
      effect: TransferEffect,
      after?: (report: FsOpReport | null) => void,
      validateContext?: () => boolean,
    ): Promise<FsOpReport | null> => {
      if (!paths.length) return null;
      const effective = filterTransferablePaths(paths, targetDir);
      if (!effective.length) {
        showToast(t("fw.quick.alreadyHere"), { kind: "info" });
        return null;
      }
      try {
        // 顶层数量只用于快速放行；含目录时必须先让 Rust 递归预演，避免
        // 「选择一个包含大量文件的目录」因 paths.length=1 绕过门禁。
        if (await needsRecursivePreview(effective, effect)) {
          const preview = await previewFileOperation({ paths: effective, targetDir, effect });
          if (previewRequiresConfirmation(preview, effect)) {
            if (validateContext && !validateContext()) return null;
            setPreviewPending({ preview, paths: effective, targetDir, effect, after, validateContext });
            return null;
          }
        }
        const conflicts = await detectTransferConflicts(effective, targetDir);
        if (validateContext && !validateContext()) return null;
        if (conflicts.length > 0) {
          setConflictPending({ effect, paths: effective, targetDir, conflicts, after, validateContext });
          return null;
        }
        const report = await applyFileDrop(effective, targetDir, effect);
        after?.(report);
        return report;
      } catch (e) {
        // 预演/冲突检测失败一律中止，不静默降级为直接执行。
        showToast(errorMessage(e), { kind: "error" });
        return null;
      }
    },
    [applyFileDrop, showToast, t],
  );

  /**
   * 网页图片 → 当前窗格目录。
   *
   * 浏览器拖 `<img>` 时常只给 HTML/URL（CDN 地址可能没有扩展名），没有本地文件
   * 可复制；用户显式拖进窗格即「保存到当前目录」，后端下载一次后按投递语义落盘
   * （复制 + 同名自动重命名），完成后只失效目标目录的缓存，不整窗格刷新。
   */
  const saveWebRemoteInto = useCallback(
    async (dir: string, url: string, kind: "image" | "file", onSaved?: (entries: { status: string; target?: string | null }[]) => void) => {
      // 下载有网络耗时：先给一次明确反馈，避免「拖进去没反应」。
      showToast(t(kind === "image" ? "fw.flash.imageSaving" : "fw.flash.fileSaving"), {
        kind: "info",
      });
      try {
        const report =
          kind === "image"
            ? await shelfDownloadImageToFolder(dir, url)
            : await shelfDownloadFileToFolder(dir, url);
        invalidateDirs([dir]);
        if (report.success > 0) {
          onSaved?.(report.entries ?? []);
          showToast(t(kind === "image" ? "fw.flash.imageSaved" : "fw.flash.fileSaved"), {
            kind: "success",
          });
          return;
        }
        const failed = report.entries?.find((e) => e.status !== "ok");
        if (failed?.reason) {
          showToast(t("fw.error.payloadDropFailed", { message: failed.reason }), {
            kind: "error",
          });
        }
      } catch (e) {
        showToast(
          t(kind === "image" ? "fw.error.imageSaveFailed" : "fw.error.fileSaveFailed", {
            message: errorMessage(e),
          }),
          { kind: "error" },
        );
      }
    },
    [showToast, t],
  );

  /**
   * 图片字节 / 虚拟文件 → 当前窗格目录（会话式，前端不持有字节）。
   * 会话由提交命令消费，成功后只失效目标目录缓存。
   */
  const commitPayloadInto = useCallback(
    async (dir: string, operationId: string, stagingSkipped: number, onSaved?: (entries: { status: string; target?: string | null }[]) => void) => {
      try {
        const report = await dragPayloadCommitFolder(operationId, dir);
        invalidateDirs([dir]);
        if (report.success > 0) onSaved?.(report.entries ?? []);
        if (stagingSkipped > 0) {
          // 未读到的条目不在提交回执内；不回显可能含有来源路径的失败详情。
          showToast(t("fw.report.dragStagingPartial", {
            count: report.success,
            stagingSkipped,
            failed: report.failed,
            partial: report.partial,
            skipped: report.skipped,
          }), { kind: "warning" });
          return;
        }
        if (report.success > 0) {
          showToast(t("fw.flash.payloadSaved", { count: report.success }), {
            kind: "success",
          });
        }
        if (report.failed > 0 || report.partial > 0) {
          const failed = report.entries?.find((e) => e.status !== "ok");
          showToast(
            failed?.reason
              ? t("fw.error.payloadDropFailed", { message: failed.reason })
              : t("fw.error.payloadDropFailedCount", {
                  count: report.failed + report.partial,
                }),
            { kind: "error" },
          );
        } else if (report.success === 0 && report.skipped > 0) {
          showToast(t("fw.report.withSkipped", { count: 0, skipped: report.skipped }), { kind: "info" });
        }
      } catch (e) {
        showToast(t("fw.error.payloadDropFailed", { message: errorMessage(e) }), {
          kind: "error",
        });
      }
    },
    [showToast, t],
  );

  /**
   * 预演确认（FW-OPS-003）：预演不是执行授权——确认瞬间重新验证磁盘状态，
   * 后端执行阶段还会再做一次路径与权限校验。
   * 1) 目标目录仍存在且是目录；2) 源条目仍存在（不完整预演只处理可访问项）；
   * 3) 重新检测同名冲突（预演时刻的冲突可能已消失/新增）；取消不产生写入。
   */
  const confirmPreview = useCallback(() => {
    const pending = previewPending;
    if (!pending) return;
    setPreviewPending(null);
    const stillCurrent = () => {
      if (!pending.validateContext || pending.validateContext()) return true;
      showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
      return false;
    };
    if (!stillCurrent()) return;
    void (async () => {
      try {
        const [targetStat] = await fsStat([pending.targetDir]);
        if (!stillCurrent()) return;
        if (!targetStat?.exists || targetStat.kind !== "dir") {
          showToast(t("fw.transfer.targetMissing", { path: pending.targetDir }), { kind: "error" });
          return;
        }
        let paths = pending.paths;
        if (!pending.preview.complete) {
          // 用户已勾选「只处理可访问项」：剔除预演时无法统计的源，绝不带上未知状态执行。
          const inaccessible = new Set(
            pending.preview.inaccessible.map((p) => normalizePath(p).toLowerCase()),
          );
          paths = paths.filter((p) => !inaccessible.has(normalizePath(p).toLowerCase()));
        }
        const { existing, vanished } = await checkSourcesExist(paths);
        if (!existing.length) {
          showToast(t("fw.transfer.sourcesVanishedAll"), { kind: "warning" });
          return;
        }
        if (vanished.length > 0) {
          showToast(t("fw.transfer.sourcesVanished", { count: vanished.length }), { kind: "warning" });
        }
        if (!stillCurrent()) return;
        const conflicts = await detectTransferConflicts(existing, pending.targetDir);
        if (!stillCurrent()) return;
        if (conflicts.length > 0) {
          setConflictPending({
            effect: pending.effect,
            paths: existing,
            targetDir: pending.targetDir,
            conflicts,
            after: pending.after,
            validateContext: pending.validateContext,
          });
          return;
        }
        const report = await applyFileDrop(existing, pending.targetDir, pending.effect);
        pending.after?.(report);
      } catch (e) {
        showToast(errorMessage(e), { kind: "error" });
      }
    })();
  }, [applyFileDrop, previewPending, showToast, t]);

  /**
   * 双来源粘贴统一入口（FW-FILE-005，架构 §2.5.1）：内部 fwClipboard 与系统 CF_HDROP
   * 做最近写入判断。返回是否确实发起了一次粘贴；无可粘贴时返回 false，
   * 键盘层据此不拦截默认行为。系统来源恒为复制语义（不读 Preferred DropEffect）。
   */
  const resolvePasteSource = useCallback(
    async (targetDir: string, validateContext?: () => boolean): Promise<boolean> => {
      if (!targetDir || (validateContext && !validateContext())) return false;
      const clip = getFwClipboard();
      // 系统侧只在用户主动粘贴时读取（无事件/无轮询）；读不到/非文件载荷/IPC 异常都按 null。
      let sys: Awaited<ReturnType<typeof clipboardReadFilesForPaste>> = null;
      try {
        sys = await clipboardReadFilesForPaste();
      } catch {
        sys = null;
      }
      if (validateContext && !validateContext()) return false;
      // 序列号未变（或未知/系统读不到）→ 内部优先；系统序列号已变且当前为
      // CF_HDROP → 系统新内容优先（已知窄窗口竞态已在架构 §2.5.1 登记）。
      const systemWins =
        sys !== null &&
        (!clip?.paths.length ||
          (clip.sysSeqAtSet !== undefined && sys.sequence !== clip.sysSeqAtSet));
      if (sys && systemWins) {
        await requestTransfer(sys.files, targetDir, "copy", undefined, validateContext);
        return true;
      }
      if (clip?.paths.length) {
        // 剪切语义（P0）：失败不静默清空；after 只保留未完成项，并继承同一 sysSeqAtSet
        // （载荷没变，序列号口径也不变）。
        const after =
          clip.mode === "cut"
            ? (report: FsOpReport | null) => {
                // 旧任务只可收尾原剪切板，不能清除后来的复制或剪切。
                if (getFwClipboard()?.paths !== clip.paths) return;
                const pending = remainingSourcesAfterTransfer(report, clip.paths);
                setFwClipboard(
                  pending.length
                    ? {
                        mode: "cut",
                        paths: pending,
                        sourcePaneId: clip.sourcePaneId,
                        sysSeqAtSet: clip.sysSeqAtSet,
                      }
                    : null,
                );
              }
            : undefined;
        await requestTransfer(clip.paths, targetDir, clip.mode === "copy" ? "copy" : "move", after, validateContext);
        return true;
      }
      return false;
    },
    [requestTransfer],
  );

  /**
   * Ctrl+V 粘贴目标（FW-FILE-003 扩展）：恰好选中一个文件夹 → 该文件夹完整路径；
   * 否则当前标签目录。不从未知多选推测目标。
   */
  const pasteTargetDir = useCallback(
    async (paneId: string, tabPath: string, selection: readonly string[]): Promise<string | null> => {
      if (selection.length === 1) {
        const path = selection[0];
        const snapshot = previewSelectionRef.current;
        const expectedDirectory = snapshot?.paneId === paneId && samePath(snapshot.dir, tabPath) &&
          snapshot.entries.some((entry) => entry.name === basename(path) && entry.kind === "dir");
        const [stat] = await fsStat([path]).catch(() => []);
        // 失效/不可读的选中项不能当成普通文件，尤其不能把剪切改投父目录。
        if (!stat?.exists || (expectedDirectory && stat.kind !== "dir")) return null;
        if (stat.kind === "dir") return path;
      }
      return tabPath;
    },
    [],
  );

  const fileActionContextEpoch = useRef(0);
  const dropScopeEpoch = useRef(0);
  const dropPaneEpochs = useRef(new Map<string, number>());
  const nextDropPaneEpoch = useRef(0);
  const openTransferPicker = useCallback((pending: { effect: TransferEffect; paths: string[]; sourcePaneId: string }) => {
    setTransferPicker({ ...pending, epoch: fileActionContextEpoch.current });
  }, []);

  // 窗格空白/文件夹「粘贴」只派发目标目录；来源决策、执行、进度与剪切板收尾
  // 统一留在面板，不让 FilePane 维护第二套复制/移动 IPC 流程。
  useEffect(() => {
    const onTransferTo = (e: Event) => {
      const detail = (e as CustomEvent<{ targetDir?: string }>).detail;
      if (!pageActive || !hydrated || !detail?.targetDir) return;
      const epoch = fileActionContextEpoch.current;
      void resolvePasteSource(detail.targetDir, () => fileActionContextEpoch.current === epoch);
    };
    window.addEventListener(FW_EVENT.transferTo, onTransferTo);
    return () => window.removeEventListener(FW_EVENT.transferTo, onTransferTo);
  }, [hydrated, pageActive, resolvePasteSource]);

  const revealSearchHit = useCallback(
    (paneId: string, dirPath: string, filePath: string) => {
      const s = store.getState();
      // 项目/收藏来源不是真实窗格：定位时落到当前活动窗格，绝不新建窗格或伪造 ID。
      const targetPaneId = hasPane(s.tree, paneId) ? paneId : s.activePaneId;
      s.setActivePane(targetPaneId);
      const opened = s.openInPane(targetPaneId, dirPath, "replace");
      if (opened) s.setSelection(targetPaneId, [filePath]);
      else showToast(t("fw.search.revealFailed"), { kind: "error" });
    },
    [showToast, store, t],
  );

  /** 重复文件对话框的删除出口：只在服务端重新哈希通过后走回收站。 */
  const deleteDuplicatePaths = useCallback(
    async (groups: VerifiedDuplicateDeleteGroup[]): Promise<DuplicateDeleteOutcome> => {
      const paths = groups.flatMap((group) => group.deletePaths);
      if (!paths.length) return { ok: 0, failed: 0, failedPaths: [] };
      const dirs = [...new Set(paths.map((path) => parentOf(path)).filter(Boolean))] as string[];
      const op = startOperation("file", "workspace_delete_duplicates", {
        component: "文件工作区",
        metadata: { groups: groups.length, count: paths.length },
      });
      try {
        op.stage("ipc");
        // 后端是标准 fsops 任务：唯一权威状态与逐项报告都来自 JobRegistry。
        // 不再写本地队列（否则同一任务会在任务条重复出现），也不再套前端并发槽。
        const snapshot = await fsDeleteVerifiedDuplicates(groups, op.id);
        registerFileJob(snapshot);
        const { job, report } = await finishFileJob(snapshot.id);
        invalidateDirs(dirs);
        // 与右键/键盘/垃圾桶同一结果语义：成功判定、失败原因与剩余项口径一致。
        const { outcome, succeeded } = showDeleteJobOutcome({
          effect: "deleteRecycle",
          job,
          report,
          requestedPaths: paths,
          t,
          showToast,
        });
        const failedPaths = paths.filter((path) => !succeeded.includes(path));
        if (outcome === "ok") op.success({ metadata: { total: snapshot.total } });
        else {
          op.fail(
            {
              code: job?.failures[0]?.code ?? "FS_OP_CANCELLED",
              message: t("fw.queue.unfinished"),
            },
            { stage: "job", severity: "WARN" },
          );
        }
        return { ok: succeeded.length, failed: failedPaths.length, failedPaths };
      } catch (e) {
        if (!isLogged(e as object)) op.fail(e, { stage: "ipc" });
        showToast(errorMessage(e), { kind: "error" });
        return { ok: 0, failed: paths.length, failedPaths: paths };
      }
    },
    [showToast, t],
  );

  /** F5/F6 与快速按钮共用：两窗格直接另一个；多窗格优先上次目标；否则弹选择器。 */
  const quickTransfer = useCallback(
    (effect: TransferEffect) => {
      const s = store.getState();
      const paneId = s.activePaneId;
      const selection = s.selection[paneId]?.paths ?? [];
      if (!selection.length) {
        showToast(t("fw.quick.noSelection"), { kind: "info" });
        return;
      }
      const targets = paneTargets.filter((target) => target.paneId !== paneId);
      if (!targets.length) {
        showToast(t("fw.quick.noTarget"), { kind: "info" });
        return;
      }
      const decided = pickAutomaticTarget({
        sourcePaneId: paneId,
        paneIds: targets.map((target) => target.paneId),
        lastTargetPaneId: lastTransferTargetRef.current,
      });
      if (decided.needsPicker || !decided.paneId) {
        openTransferPicker({ effect, paths: [...selection], sourcePaneId: paneId });
        return;
      }
      const target = targets.find((item) => item.paneId === decided.paneId);
      if (!target) {
        openTransferPicker({ effect, paths: [...selection], sourcePaneId: paneId });
        return;
      }
      const epoch = fileActionContextEpoch.current;
      const targetEpoch = dropPaneEpochs.current.get(target.paneId);
      const targetTabId = s.panes[target.paneId]?.activeTabId;
      const isCurrent = () => {
        const pane = store.getState().panes[target.paneId];
        const tab = pane?.tabs.find((item) => item.tabId === pane.activeTabId);
        return fileActionContextEpoch.current === epoch &&
          dropPaneEpochs.current.get(target.paneId) === targetEpoch &&
          Boolean(tab && tab.tabId === targetTabId && samePath(tab.path, target.dir));
      };
      if (!isCurrent()) return;
      lastTransferTargetRef.current = target.paneId;
      void requestTransfer(selection, target.dir, effect, undefined, isCurrent);
    },
    [openTransferPicker, paneTargets, requestTransfer, showToast, store, t],
  );

  /** 垃圾桶落点：与右键/工具栏删除同一任务服务，语义固定为「移入回收站」。 */
  const recycleDroppedFiles = useCallback(
    (paths: string[]) => {
      const unique = [...new Set(paths.filter(Boolean))];
      if (!unique.length) return;
      void (async () => {
        const op = startOperation("file", "workspace_delete", {
          component: "文件工作区",
          metadata: { count: unique.length, permanent: false, via: "trash-drop" },
        });
        try {
          op.stage("job");
          const job = await fsDeleteJobStart(unique, false, op.id);
          registerFileJob(job);
          const { job: final, report } = await finishFileJob(job.id);
          invalidateDirs([...new Set(unique.map((path) => parentOf(path)).filter(Boolean))] as string[]);
          const { outcome, succeeded } = showDeleteJobOutcome({
            effect: "deleteRecycle",
            job: final,
            report,
            requestedPaths: unique,
            t,
            showToast,
          });
          // 垃圾桶与右键/键盘同一收尾：取消、部分失败、报告缺失都保留失败项选择。
          store.getState().removePathsFromSelections(succeeded);
          if (outcome === "ok") op.success({ metadata: { total: job.total } });
          else {
            op.fail(
              {
                code: final?.failures[0]?.code ?? "FS_OP_CANCELLED",
                message: t("fw.queue.unfinished"),
              },
              { stage: "job", severity: "WARN" },
            );
          }
        } catch (e) {
          showToast(errorMessage(e), { kind: "error" });
          op.fail(e, { stage: "job", severity: "ERROR" });
        }
      })();
    },
    [showToast, store, t],
  );



  useEffect(() => {
    const clearHints = () => {
      hoverZoneRef.current = null;
      setDropHint(null);
    };
    const onMove = (e: PointerEvent) => {
      // WebView2 在松开左键前保留鼠标捕获，pointerleave 可能来得太晚。
      if (e.clientX < 0 || e.clientY < 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) {
        startNativeDragOut(e);
        return;
      }
      // 协调器唯一坐标入口（P0：旧实现坐标只在拖拽起点写入，hover 永远冻结）。
      moveFwDrag(e.clientX, e.clientY, e);
    };
    const onUp = () => {
      if (!isFwDragging()) return;
      const st = getFwDragState();
      const zone = st.hover;
      const payload = st.payload;
      finishFwDrag();
      clearHints();
      if (!zone || !payload) return;
      const s = store.getState();
      if (payload.kind === "pane") {
        // 布局编辑模式：区域交换就是两个叶节点换位置——不新建窗格、不搬标签、
        // 不触发任何文件系统操作（标签仍属于原窗格 ID，导航状态原样保留）。
        if (zone.type === "pane-swap" && zone.paneId !== payload.fromPaneId) {
          if (s.swapPanes(payload.fromPaneId, zone.paneId)) {
            showToast(t("fw.drag.swapped"), { kind: "success" });
          }
        }
        return;
      }
      if (payload.kind === "tabs") {
        if (zone.type === "edge") {
          // 四方向分栏：左/上 = 前侧插入（树顺序必须与视觉一致，P0）。
          const direction: SplitDirection = zone.edge === "left" || zone.edge === "right" ? "horizontal" : "vertical";
          const side = zone.edge === "left" || zone.edge === "top" ? "before" : "after";
          if (!s.extractTabToPane(payload.tabIds[0], payload.fromPaneId, zone.paneId, direction, side)) {
            showToast(t("fw.drag.failed"), { kind: "warning" });
          }
        } else if (zone.type === "center") {
          if (zone.paneId === payload.fromPaneId) return;
          s.moveTabToPane(payload.tabIds[0], payload.fromPaneId, zone.paneId);
        } else if (zone.type === "tabbar") {
          if (zone.paneId === payload.fromPaneId) {
            const tabs = s.panes[payload.fromPaneId]?.tabs ?? [];
            const curIdx = tabs.findIndex((x) => x.tabId === payload.tabIds[0]);
            let to = zone.index;
            if (curIdx >= 0 && to > curIdx) to -= 1;
            if (curIdx >= 0 && to !== curIdx) s.reorderTab(payload.fromPaneId, curIdx, to);
          } else {
            s.moveTabToPane(payload.tabIds[0], payload.fromPaneId, zone.paneId, zone.index);
          }
        }
        return;
      }
      // files：垃圾桶只接受文件拖拽，直接走回收站删除任务，不进入目录复制/移动。
      if (zone.type === "trash") {
        recycleDroppedFiles(payload.paths);
        return;
      }
      // files：center 自带 dir（组件层已按最新坐标解析）。
      const targetDir =
        zone.type === "folder"
          ? zone.path
          : zone.type === "center"
            ? zone.dir
            : null;
      if (!targetDir) return;
      const effect = resolveEffect(payload, targetDir, st.modifiers);
      void requestTransfer(payload.paths, targetDir, effect === "copy" ? "copy" : "move");
    };
    // 取消通道：Escape / pointercancel / 窗口失焦 / 卸载。
    // 取消绝不执行文件操作（P0：防误移动）。
    const onCancel = () => {
      if (!isFwDragging()) return;
      cancelFwDrag();
      clearHints();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isFwDragging()) {
        e.preventDefault();
        // 拖拽取消必须先消费 Escape：主键盘处理器还在同一 window 上监听，
        // 否则会继续执行「Escape 清空选择」，把取消拖拽误当成取消选择。
        e.stopImmediatePropagation();
        onCancel();
        return;
      }
      // 按住不动按 Ctrl/Shift 也要即时刷新效果（Explorer 语义）。
      if (isFwDragging() && (e.key === "Control" || e.key === "Shift")) {
        moveFwDrag(undefined, undefined, e);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isFwDragging() && (e.key === "Control" || e.key === "Shift")) {
        moveFwDrag(undefined, undefined, e);
      }
    };
    const startNativeDragOut = (e: PointerEvent) => {
      if (!isFwDragging()) return;
      const { payload } = getFwDragState();
      onCancel();
      if (payload?.kind !== "files" || e.pointerType !== "mouse" || !(e.buttons & 1) || nativeDragOut.current) return;
      nativeDragOut.current = true;
      void fsDragOut(payload.paths)
        .catch((error) => showToast(errorMessage(error), { kind: "error" }))
        .finally(() => { nativeDragOut.current = false; });
    };
    const onLeaveDoc = (e: PointerEvent) => {
      if (!e.relatedTarget) startNativeDragOut(e);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    document.addEventListener("pointerleave", onLeaveDoc);
    return () => {
      if (isFwDragging()) cancelFwDrag();
      clearHints();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("pointerleave", onLeaveDoc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recycleDroppedFiles, requestTransfer, store]);

  // hover zone 上报（来自各 Pane）：仅变化时 setState（拖拽中每帧 emit 不再牵动整树）。
  const onHoverZone = useCallback((zone: FwDropZone | null) => {
    if (sameZone(zone, hoverZoneRef.current)) return;
    hoverZoneRef.current = zone;
    setDropHint(zone);
  }, []);

  /** 目录校验失败 → 同一份可读文案（对话框行内与 toast 共用，R2 增加分类原因）。 */
  const pickFailureText = useCallback((result: Extract<PickFolderResult, { status: "invalid" }>): string => {
    switch (result.reason) {
      case "notFound":
        return t("fw.pick.notFound", { path: result.path });
      case "notDir":
        return t("fw.pick.notDir", { path: result.path });
      case "denied":
        return t("fw.pick.denied", { path: result.path });
      case "unreachable":
        return t("fw.pick.unreachable", { path: result.path });
      case "invalid":
        return t("fw.pick.invalidPath", { path: result.path });
      default:
        return t("fw.pick.unreadable", { path: result.path, error: result.message ?? "" });
    }
  }, [t]);

  // ── 外部 OS 拖入（fileDrop 仲裁认领）────────────────────────────────
  useEffect(() => {
    /**
     * 命中窗格 + 鼠标下的目标目录。
     *
     * 外部 OS 拖入不经过 `interactions`，所以子文件夹行要在这里自己命中：
     * `[data-fw-path]` + `data-fw-kind="dir"` 与内部拖拽完全同一套标记，
     * 命不中才退回窗格当前目录（空窗格 dir 为 null）。
     */
    type ExternalDropHit = {
      paneId: string; tabId: string | null; dir: string | null; folder: string | null; stateKey: string;
      addressBar: boolean;
      addressDraft?: string;
    };
    const hitPane = (
      point: { x: number; y: number } | null,
    ): ExternalDropHit | null => {
      if (!point) return null;
      const paneId = dropTargetAt(point, "data-fw-pane-id");
      if (!paneId) return null;
      const s = store.getState();
      const pane = s.panes[paneId];
      const tab = pane?.tabs.find((x) => x.tabId === pane.activeTabId);
      const dir = tab?.path ?? null;
      const el =
        typeof document.elementFromPoint === "function"
          ? document.elementFromPoint(point.x, point.y)
          : null;
      const row = el?.closest?.("[data-fw-path]") as HTMLElement | null;
      const folder = row?.dataset.fwKind === "dir" ? row.dataset.fwPath ?? null : null;
      const addressBar = el?.closest?.("[data-fw-address-drop]");
      const addressInput = addressBar?.querySelector<HTMLInputElement>("input.fw-path-input");
      return {
        paneId, tabId: tab?.tabId ?? null, dir, folder: folder || null, stateKey: s.stateKey,
        addressBar: Boolean(addressBar), addressDraft: addressInput?.value,
      };
    };
    /** 最终落点目录：鼠标下的子文件夹优先于窗格当前目录。 */
    const hitDirOf = (hit: { dir: string | null; folder: string | null }): string | null =>
      hit.folder ?? hit.dir;
    /** 外部拖入的悬停提示：命中子文件夹就高亮该行，否则高亮窗格中心。 */
    const hoverZoneOf = (
      hit: ExternalDropHit | null,
    ): FwDropZone | null => {
      if (!hit) return null;
      if (hit.addressBar && hit.dir) {
        const draft = hit.addressDraft;
        if (draft === undefined) return { type: "center", paneId: hit.paneId, dir: hit.dir, addressBar: true };
        const intent = classifyAddressInput(draft, hit.dir);
        return intent.kind === "navigate"
          ? { type: "center", paneId: hit.paneId, dir: intent.path, addressBar: true }
          : null;
      }
      if (hit.folder) return { type: "folder", paneId: hit.paneId, path: hit.folder };
      return hit.dir ? { type: "center", paneId: hit.paneId, dir: hit.dir } : null;
    };
    /**
     * 空窗格 + 单个目录 = 「拖入文件夹打开它」；空窗格 + 文件 = 无效（没有目标目录）。
     * 两种语义按 §4.4 区分，绝不把目录当文件复制。
     */
    const openFolderIntoEmptyPane = async (hit: ExternalDropHit, path: string): Promise<"opened" | "invalid" | "stale"> => {
      if (!consuming || !dropContextValid(hit)) return "stale";
      if (hit.dir) return "invalid";
      let contextChanged = false;
      const stopWatching = store.subscribe(() => { contextChanged ||= !dropContextValid(hit); });
      const isStale = () => !consuming || contextChanged || !dropContextValid(hit);
      try {
        const [stat] = await fsStat([path]);
        if (isStale()) return "stale";
        if (!stat || stat.kind !== "dir") return "invalid";
        const s = store.getState();
        if (!s.openInPane(hit.paneId, stat.path, "newTab")) return "invalid";
        s.recordRecentDir(stat.path);
        return "opened";
      } catch {
        return isStale() ? "stale" : "invalid";
      } finally {
        stopWatching();
      }
    };
    const dropContextValid = (hit: ExternalDropHit) => {
      const state = store.getState();
      const pane = state.panes[hit.paneId];
      if (!pane || state.stateKey !== hit.stateKey) return false;
      const tab = pane.tabs.find((item) => item.tabId === pane.activeTabId);
      return hit.tabId === null ? pane.tabs.length === 0 :
        Boolean(tab && tab.tabId === hit.tabId && hit.dir && samePath(tab.path, hit.dir));
    };
    let consuming = true;
    // A draft is a drop destination only, never a terminal instruction or an implicit fallback.
    const resolveAddressDrop = async (hit: ExternalDropHit): Promise<ExternalDropHit | null> => {
      if (!hit.dir || hit.addressDraft === undefined || !consuming || !dropContextValid(hit)) return null;
      const intent = classifyAddressInput(hit.addressDraft, hit.dir);
      if (intent.kind !== "navigate") {
        showToast(t("fw.address.error.invalidPath"), { kind: "warning" });
        return null;
      }
      let contextChanged = false;
      const stopWatching = store.subscribe(() => { contextChanged ||= !dropContextValid(hit); });
      const target = await validateFolderPath(intent.path).finally(stopWatching);
      if (!consuming) return null;
      if (contextChanged || !dropContextValid(hit)) {
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return null;
      }
      if (target.status !== "ok") {
        if (target.status === "invalid") showToast(pickFailureText(target), { kind: "warning" });
        return null;
      }
      return { ...hit, addressDraft: undefined, folder: target.path };
    };
    const captureDropContext = (hit: ExternalDropHit) => {
      const scopeEpoch = dropScopeEpoch.current;
      const paneEpoch = dropPaneEpochs.current.get(hit.paneId);
      return () => consuming && dropScopeEpoch.current === scopeEpoch &&
        dropPaneEpochs.current.get(hit.paneId) === paneEpoch && dropContextValid(hit);
    };
    const copyExternalFiles = (paths: string[], hit: ExternalDropHit, dir: string) => {
      // Keep the navigation versions through confirmation and job completion.
      const isCurrent = captureDropContext(hit);
      return requestTransfer(paths, dir, "copy", (report) => {
        if (isCurrent()) revealSaved(hit, dir, report?.entries ?? []);
      }, isCurrent);
    };
    const revealSaved = (hit: ExternalDropHit, dir: string, entries: { status: string; target?: string | null }[]) => {
      if (!consuming || !hit.tabId || !dropContextValid(hit)) return;
      const paths = entries.flatMap((entry) =>
        entry.status === "ok" && entry.target && samePath(parentOf(entry.target) ?? "", dir) ? [entry.target] : [],
      );
      if (!paths.length) return;
      // 放到子文件夹时进入实际目标，但异步期间已改动窗格则不抢回导航。
      if (hit.dir && !samePath(hit.dir, dir) && !store.getState().openInPane(hit.paneId, dir, "replace")) return;
      window.dispatchEvent(new CustomEvent<FwEventDetailMap["dropSaved"]>(FW_EVENT.dropSaved, {
        detail: { paneId: hit.paneId, tabId: hit.tabId, dir, paths },
      }));
    };
    type OnDropSaved = (entries: { status: string; target?: string | null }[]) => void;
    const saveWithDropReveal = (hit: ExternalDropHit, dir: string, save: (onSaved: OnDropSaved) => Promise<void>) => {
      // The save can finish after leaving the pane, but must not take over navigation.
      let contextChanged = false;
      const stopWatching = store.subscribe(() => { contextChanged ||= !dropContextValid(hit); });
      return save((entries) => {
        if (!contextChanged) revealSaved(hit, dir, entries);
      }).finally(stopWatching);
    };
    const consumer = {
      id: "files-workspace",
      priority: 20,
      claim: () => pageActive && !nativeDragOut.current,
      onEnter: (point: { x: number; y: number } | null) => {
        // 悬停就命中子文件夹行：用户能在松手前看到「会放进哪个目录」。
        onHoverZone(hoverZoneOf(point ? hitPane(point) : null));
      },
      onOver: (point: { x: number; y: number } | null) => {
        onHoverZone(hoverZoneOf(point ? hitPane(point) : null));
      },
      onLeave: () => onHoverZone(null),
      onDrop: (paths: string[], point: { x: number; y: number } | null) => {
        onHoverZone(null);
        const hit = hitPane(point);
        if (!hit || paths.length === 0) {
          if (paths.length > 0) showToast(t("fw.error.dropOutside"), { kind: "warning" });
          return;
        }
        if (hit.addressDraft !== undefined) {
          void resolveAddressDrop(hit).then((target) => {
            if (target?.folder) void copyExternalFiles(paths, target, target.folder);
          });
          return;
        }
        // 子文件夹行优先：拖进列表里的目录就是「放进这个目录」。
        const dir = hitDirOf(hit);
        if (!dir) {
          if (paths.length === 1) {
            void openFolderIntoEmptyPane(hit, paths[0]).then((result) => {
              if (result === "invalid") showToast(t("fw.error.dropOutside"), { kind: "warning" });
            });
          } else {
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
          }
          return;
        }
        void copyExternalFiles(paths, hit, dir);
      },
      capturePayload: (_probe: unknown, point: { x: number; y: number } | null): FileDropPayloadHandler => {
        const hit = hitPane(point);
        onHoverZone(null);
        const isAcceptedContextCurrent = hit ? captureDropContext(hit) : undefined;
        return (payload, payloadPoint, meta) => consumer.onPayload(payload, payloadPoint, meta, hit, isAcceptedContextCurrent);
      },
      onPayload: (payload: DragPayloadView, point: { x: number; y: number } | null, meta: Pick<DropPayloadMeta, "operationId"> & Partial<DropPayloadMeta>, acceptedHit?: ExternalDropHit | null, isAcceptedContextCurrent?: () => boolean): void => {
        onHoverZone(null);
        // 旧直接调用仍即时命中；原生会话由capturePayload冻结目标，不再命中新DOM。
        const hit = acceptedHit === undefined ? hitPane(point) : acceptedHit;
        if (acceptedHit && !(isAcceptedContextCurrent?.() ?? dropContextValid(acceptedHit))) {
          void discardOperation(meta.operationId, "files-workspace-context-changed");
          showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
          return;
        }
        if (hit?.addressDraft !== undefined) {
          void resolveAddressDrop(hit).then((target) => {
            if (target) consumer.onPayload(payload, point, meta, target);
            else void discardOperation(meta.operationId, "files-workspace-invalid-address");
          });
          return;
        }
        // 最终目录：鼠标下的子文件夹 > 窗格当前目录；都没有时才是「没有落点」。
        const dir = hit ? hitDirOf(hit) : null;
        // 网页图片：浏览器只给 HTML/URL，没有本地文件；拖进窗格即保存到该目录。
        const imageUrl = imageUrlOf(payload);
        if (imageUrl) {
          if (!hit || !dir) {
            void discardOperation(meta.operationId, "files-workspace-no-pane");
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
            return;
          }
          void discardOperation(meta.operationId, "files-workspace-image-url");
          void saveWithDropReveal(hit, dir, (onSaved) => saveWebRemoteInto(dir, imageUrl, "image", onSaved));
          return;
        }
        // 明确带文件后缀的链接（pdf/zip/docx…）：下载后落盘到该目录。
        const fileUrl = fileUrlOf(payload);
        if (fileUrl) {
          if (!hit || !dir) {
            void discardOperation(meta.operationId, "files-workspace-no-pane");
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
            return;
          }
          void discardOperation(meta.operationId, "files-workspace-file-url");
          void saveWithDropReveal(hit, dir, (onSaved) => saveWebRemoteInto(dir, fileUrl, "file", onSaved));
          return;
        }
        if (payload.kind === "local-files" && payload.paths.length) {
          if (!hit) {
            void discardOperation(meta.operationId, "files-workspace-no-pane");
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
            return;
          }
          if (!dir) {
            if (payload.paths.length === 1) {
              void openFolderIntoEmptyPane(hit, payload.paths[0]).then((result) => {
                if (result === "invalid") showToast(t("fw.error.dropOutside"), { kind: "warning" });
                void discardOperation(meta.operationId, `files-workspace-empty-pane-${result}`);
              });
            } else {
              void discardOperation(meta.operationId, "files-workspace-empty-pane-files");
              showToast(t("fw.error.dropOutside"), { kind: "warning" });
            }
            return;
          }
          // 外部来源恒为复制语义：绝不删用户源文件；消费后释放后端会话。
          void copyExternalFiles(payload.paths, hit, dir).then(() =>
            discardOperation(meta.operationId, "files-workspace-committed"),
          );
          return;
        }
        // 图片字节 / 虚拟文件 / 混合载荷里的文件分项：内容已在后端暂存区，
        // 前端只传 operationId，写进当前窗格目录（复制 + 同名自动重命名）。
        if (canDropToDirectory(payload)) {
          if (!hit || !dir) {
            void discardOperation(meta.operationId, "files-workspace-no-pane");
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
            return;
          }
          // 后端的 skipped 已包含有明细的读取失败。只在缺少计数时回退到失败明细数。
          const stagingSkipped = payload.kind === "mixed"
            ? (meta.skipped && meta.skipped > 0 ? meta.skipped : (meta.failures?.length ?? 0))
            : 0;
          void saveWithDropReveal(hit, dir, (onSaved) => commitPayloadInto(dir, meta.operationId, stagingSkipped, onSaved));
          return;
        }
        void discardOperation(meta.operationId, "files-workspace-unsupported-kind");
        showToast(t("fw.error.unsupportedDrop", { kind: payload.kind }), { kind: "warning" });
      },
    };
    const unregister = registerFileDropConsumer(consumer);
    return () => {
      consuming = false;
      unregister();
    };
  }, [commitPayloadInto, onHoverZone, pageActive, pickFailureText, requestTransfer, saveWebRemoteInto, showToast, store, t]);

  /**
   * Ctrl+A：选择整个目录（Windows 资源管理器语义），不是“只选缓存已加载部分”。
   * 缓存与分页共用完整性和条数校验；需要读取时显示真实进度，超过上限则中止
   * 且不改变原选择。所有路径由 `joinPath` 生成，与 FileList 行键一致。
   */
  const selectAllInDir = useCallback(
    async (paneId: string, tabId: string, dirPath: string, showHidden: boolean) => {
      if (!dirPath || selectAllAbortRef.current) return;
      const cached = getDirState(dirPath, showHidden);

      const controller = new AbortController();
      const stateKey = store.getState().stateKey;
      const stopWatching = store.subscribe((state) => {
        const tab = state.panes[paneId]?.tabs.find((item) => item.tabId === tabId);
        if (state.stateKey !== stateKey || state.activePaneId !== paneId ||
            state.panes[paneId]?.activeTabId !== tabId || !tab ||
            !samePath(tab.path, dirPath) || tab.showHidden !== showHidden || tab.groupField ||
            paneFilterActive({ query: tab.search, filter: tab.filter ?? "all" })) controller.abort();
      });
      selectAllAbortRef.current = controller;
      if (!cached.listing || cached.hasMore || cached.truncated || cached.loading || cached.error) {
        setSelectAllProgress({
          path: dirPath,
          loaded: cached.listing?.length ?? 0,
          pages: 0,
          cancelling: false,
        });
      }
      try {
        const result = await loadAllDir(dirPath, showHidden, {
          signal: controller.signal,
          maxEntries: SELECT_ALL_MAX_ENTRIES,
          onProgress: ({ loaded, pages }) =>
            setSelectAllProgress((prev) =>
              prev && !prev.cancelling
                ? { ...prev, loaded, pages }
                : prev,
            ),
        });
        if (controller.signal.aborted) throw new DirLoadAbortedError();
        store.getState().setSelection(paneId, result.paths, result.paths[0] ?? null);
        showToast(t("fw.selectAll.done", { count: result.paths.length }), { kind: "success" });
      } catch (error) {
        if (error instanceof DirLoadAbortedError) {
          showToast(t("fw.selectAll.cancelled"), { kind: "info" });
        } else if (error instanceof DirLoadLimitError) {
          showToast(t("fw.selectAll.limit", { max: error.maxEntries }), { kind: "warning" });
        } else {
          showToast(t("fw.selectAll.failed", { message: errorMessage(error) }), {
            kind: "error",
          });
        }
      } finally {
        stopWatching();
        if (selectAllAbortRef.current === controller) selectAllAbortRef.current = null;
        setSelectAllProgress(null);
      }
    },
    [showToast, store, t],
  );
  useEffect(() => () => { selectAllAbortRef.current?.abort(); }, [pageActive, source, project?.id]);

  // 记录操作上下文的变更，连切走又切回也不复用旧请求。
  useLayoutEffect(() => {
    const unsubscribe = store.subscribe((next, prev) => {
      if (next.stateKey !== prev.stateKey) dropScopeEpoch.current += 1;
      for (const paneId of new Set([...Object.keys(prev.panes), ...Object.keys(next.panes)])) {
        const previous = prev.panes[paneId];
        const current = next.panes[paneId];
        if (!current) {
          dropPaneEpochs.current.delete(paneId);
          continue;
        }
        const oldPath = previous?.tabs.find((tab) => tab.tabId === previous.activeTabId)?.path;
        const newPath = current.tabs.find((tab) => tab.tabId === current.activeTabId)?.path;
        if (!previous || previous.activeTabId !== current.activeTabId || !samePath(oldPath ?? "", newPath ?? "")) {
          dropPaneEpochs.current.set(paneId, ++nextDropPaneEpoch.current);
        }
      }
      const before = prev.panes[prev.activePaneId];
      const after = next.panes[next.activePaneId];
      const beforePath = before?.tabs.find((tab) => tab.tabId === before.activeTabId)?.path;
      const afterPath = after?.tabs.find((tab) => tab.tabId === after.activeTabId)?.path;
      if (next.stateKey !== prev.stateKey || next.activePaneId !== prev.activePaneId ||
          before?.activeTabId !== after?.activeTabId || beforePath !== afterPath) {
        fileActionContextEpoch.current += 1;
      }
    });
    return () => {
      unsubscribe();
      fileActionContextEpoch.current += 1;
      dropScopeEpoch.current += 1;
      dropPaneEpochs.current.clear();
    };
  }, [store, pageActive, source, project?.id]);

  // ── 键盘快捷键（活动窗格）───────────────────────────────────────────
  useEffect(() => {
    if (!pageActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || (e.target instanceof Element && e.target.closest('[role="menu"]'))) return;
      const target = e.target as HTMLElement | null;
      const inEditor =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (inEditor) return;
      if (!hydrated) return;
      // 回收站视图有自己的选择/快捷键语义；普通文件快捷键不得作用于索引条目。
      if (sourceRef.current === "recycle") return;
      if (previewRequest || hasOverlay("dialog")) return;
      const mod = e.ctrlKey || e.metaKey;
      // Windows 文件管理器习惯：Alt+Left/Right/Up 在活动窗格内前进/后退/上一级。
      // 必须在布局撤销之前处理，避免 Alt 组合被 Ctrl/Cmd 分支吞掉。
      if (e.altKey && !mod && !e.shiftKey) {
        const active = store.getState().activePaneId;
        // Alt+P：预览检查器开关（与工具栏按钮同一动作；不改选择、不读文件）。
        if (e.code === "KeyP" || e.key.toLowerCase() === "p") {
          e.preventDefault();
          togglePreviewPane();
          return;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          store.getState().navigate(active, "back");
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          store.getState().navigate(active, "forward");
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          store.getState().navigate(active, "up");
          return;
        }
      }
      // 当前目录有可撤销的删除时优先处理，布局编辑仍沿用布局历史。
      if (mod && (e.key === "z" || e.key === "Z") && !e.shiftKey) {
        e.preventDefault();
        const paneId = store.getState().activePaneId;
        const unhandled = window.dispatchEvent(new CustomEvent(FW_EVENT.undoDelete, { detail: paneId, cancelable: true }));
        if (!unhandled) return;
        if (!store.getState().undoLayout()) showToast(t("fw.layout.nothingToUndo"), { kind: "info" });
        return;
      }
      if (mod && ((e.key === "y" || e.key === "Y") || ((e.key === "z" || e.key === "Z") && e.shiftKey))) {
        e.preventDefault();
        if (!store.getState().redoLayout()) showToast(t("fw.layout.nothingToRedo"), { kind: "info" });
        return;
      }
      if (e.key === "Escape" && store.getState().layoutEditMode) {
        e.preventDefault();
        store.getState().setLayoutEditMode(false);
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        quickTransfer("copy");
        return;
      }
      if (e.key === "F6") {
        e.preventDefault();
        quickTransfer("move");
        return;
      }
      if (e.key === "F7") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(FW_EVENT.newFolder, { detail: store.getState().activePaneId }));
        return;
      }
      if (e.key === "F2") {
        const s0 = store.getState();
        const current = s0.selection[s0.activePaneId]?.paths ?? [];
        if (current.length === 1) {
          e.preventDefault();
          window.dispatchEvent(
            new CustomEvent(FW_EVENT.rename, { detail: { paneId: s0.activePaneId, path: current[0] } }),
          );
          return;
        }
      }
      if (e.ctrlKey && (e.key === "Tab" || e.key === "l" || e.key === "L")) {
        e.preventDefault();
        const s0 = store.getState();
        const pane = s0.panes[s0.activePaneId];
        if (e.key === "Tab" && pane && pane.tabs.length > 0) {
          const idx = pane.tabs.findIndex((tab) => tab.tabId === pane.activeTabId);
          const step = e.shiftKey ? -1 : 1;
          const next = pane.tabs[(idx + step + pane.tabs.length) % pane.tabs.length];
          if (next) s0.setActiveTab(s0.activePaneId, next.tabId);
        } else if (e.key === "l" || e.key === "L") {
          window.dispatchEvent(new CustomEvent(FW_EVENT.focusPath, { detail: s0.activePaneId }));
        }
        return;
      }
      if (e.code === "Space" && !(target instanceof Element && target.closest('button, [role="button"]'))) {
        const s0 = store.getState();
        const current = s0.selection[s0.activePaneId]?.paths ?? [];
        if (current.length === 1) {
          e.preventDefault();
          // 由持有可见条目的 FilePane 补齐 entries 后再打开预览；面板本身不持有目录列表。
          window.dispatchEvent(
            new CustomEvent(FW_EVENT.previewRequest, {
              detail: { paneId: s0.activePaneId, path: current[0] },
            }),
          );
          return;
        }
      }
      const s = store.getState();
      const paneId = s.activePaneId;
      const pane = s.panes[paneId];
      const tab = pane?.tabs.find((x) => x.tabId === pane?.activeTabId);
      if (!tab) return;
      const selection = (s.selection[paneId]?.paths ?? []).filter((p) => samePath(parentOf(p) ?? "", tab.path));
      if (mod && (e.key === "a" || e.key === "A")) {
        e.preventDefault();
        if (tab.groupField || paneFilterActive({ query: tab.search, filter: tab.filter ?? "all" })) {
          window.dispatchEvent(new CustomEvent<FwEventDetailMap["selectAllVisible"]>(FW_EVENT.selectAllVisible, {
            detail: { paneId, tabId: tab.tabId, dir: tab.path },
          }));
        } else {
          // 普通目录仍跨分页全选；搜索、筛选和分组不允许降级为整目录全选。
          void selectAllInDir(paneId, tab.tabId, tab.path, tab.showHidden);
        }
      } else if (mod && /^[cx]$/i.test(e.key) && selection.length) {
        e.preventDefault();
        const mode = e.key.toLowerCase() === "x" ? "cut" : "copy";
        // 同步提交用户意图；异步读取的系统序列号只能补记到该批次。
        setFwClipboard({ mode, paths: selection, sourcePaneId: paneId });
        const paths = getFwClipboard()?.paths;
        if (paths) void clipboardSequenceNow().then((seq) => {
          if (seq != null) stampFwClipboardSequence(paths, seq);
        }).catch(() => {});
        showToast(t(mode === "cut" ? "fw.report.clipCut" : "fw.report.clipCopy",
          { count: selection.length }), { kind: "info" });
      } else if (mod && (e.key === "v" || e.key === "V")) {
        // 可编辑目标（重命名输入等）不接管 Ctrl+V。
        if (inEditor) return;
        const clip = getFwClipboard();
        // 拦截决策必须同步做出：内部剪贴板非空才 preventDefault；纯系统来源是
        // 异步探测，无内部载荷时不拦截默认行为（FW-FILE-005 ⑫）。
        if (clip?.paths.length) e.preventDefault();
        const epoch = fileActionContextEpoch.current;
        const isCurrent = () => {
          const current = (store.getState().selection[paneId]?.paths ?? [])
            .filter((p) => samePath(parentOf(p) ?? "", tab.path));
          return fileActionContextEpoch.current === epoch &&
            current.length === selection.length && current.every((p, i) => p === selection[i]);
        };
        void (async () => {
          const target = await pasteTargetDir(paneId, tab.path, selection);
          if (!isCurrent()) return;
          if (!target) {
            showToast(t("fw.paste.selectionUnavailable"), { kind: "warning" });
            return;
          }
          await resolvePasteSource(target, isCurrent);
        })();
      } else if (e.key === "Delete" && selection.length && !mod && !e.altKey && !s.layoutEditMode) {
        e.preventDefault();
        // 单次意图自带操作模式；鼠标和快捷键进入同一个窗格确认/撤销链路。
        window.dispatchEvent(new CustomEvent<FwEventDetailMap["requestDelete"]>(FW_EVENT.requestDelete, {
          detail: { paneId, paths: [...selection], permanent: e.shiftKey },
        }));
      } else if (e.key === "F2" && selection.length === 1) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(FW_EVENT.rename, { detail: { paneId, path: selection[0] } }));
      } else if (e.key === "Backspace" && !inEditor) {
        e.preventDefault();
        s.navigate(paneId, "up");
      } else if (e.key === "Escape" && selection.length) {
        s.clearSelection(paneId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageActive, hydrated, activePaneId, requestTransfer, resolvePasteSource, pasteTargetDir, quickTransfer, previewRequest, togglePreviewPane, selectAllInDir]);

  // F2 重命名由 FilePane 直接监听 taskdock-fw-rename 打开对话框（不用
  // window.prompt：WebView2 禁用脚本对话框时静默返回 null，且不符组件层规范）。

  // 项目切换/卸载前落盘待写状态（P0 竞态：旧定时器晚 fire 会把新状态写进新键）。
  useEffect(() => {
    const onPageHide = () => {
      void store.getState().flushPending().catch(() => {});
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      void store.getState().flushPending().catch(() => {});
    };
  }, [store]);

  // 持久化写入失败可见反馈（P0：不得静默吞掉）。
  useEffect(() => {
    const unsub = useFilesWorkspaceStore.subscribe((s, prev) => {
      if (s.persistError && s.persistError !== prev.persistError) {
        showToast(t("fw.persist.failed", { error: s.persistError }), { kind: "error" });
      }
    });
    return unsub;
  }, [showToast, t]);

  // 暂存架 → 文件工作区投递接收端（发送侧在暂存架 UI，其他会话所有，不并行重造）：
  // window.dispatchEvent(new CustomEvent(FW_EVENT.deliver, { detail: { paths, mode } }))
  // mode 缺省恒为 copy（外部来源绝不删用户源文件）；move 仅在发送端明确声明时执行。
  useEffect(() => {
    const onDeliver = (e: Event) => {
      const detail = (e as CustomEvent<{ paths?: string[]; mode?: "copy" | "move" }>).detail;
      const paths = Array.isArray(detail?.paths) ? detail.paths : [];
      if (!paths.length) return;
      const s = store.getState();
      const pane = s.panes[s.activePaneId];
      const dir = pane?.tabs.find((x) => x.tabId === pane.activeTabId)?.path;
      if (!dir) {
        showToast(t("fw.error.dropOutside"), { kind: "warning" });
        return;
      }
      void requestTransfer(paths, dir, detail.mode === "move" ? "move" : "copy");
    };
    window.addEventListener(FW_EVENT.deliver, onDeliver);
    return () => window.removeEventListener(FW_EVENT.deliver, onDeliver);
  }, [requestTransfer, showToast, store, t]);

  // ── 布局动作 ────────────────────────────────────────────────────────
  /**
   * 应用布局预设：**保留全部已打开目录**（先收集标签 → 生成目标布局 → 稳定重分配），
   * 容量不足时阻止并给出明确反馈，绝不截断标签。
   */
  const applyLayoutPreset = (presetId: string) => {
    const result = store.getState().applyLayoutPresetPreservingTabs(presetId);
    if (!result.ok) {
      if (result.reason === "capacity") {
        showToast(t("fw.layout.capacityBlocked", { count: result.overflow }), { kind: "warning" });
      } else {
        showToast(t("fw.layout.unknownPreset"), { kind: "error" });
      }
      return;
    }
    if (!result.unchanged && result.stashedCount > 0) {
      showToast(t("fw.layout.stashed", { count: result.stashedCount }), { kind: "info" });
    }
    setLayoutOpen(false);
  };

  /**
   * 应用模板（快捷入口与模板抽屉共用同一实现）：按 store 返回结果反馈。
   * persist-failed 明确「已应用但未保存」，绝不显示成功；missing 刷新模板列表。
   */
  const applyCustomTemplate = async (templateId: string) => {
    const templates = persisted.templates.map((tpl) => ({ id: tpl.id, tree: tpl.tree, panes: tpl.panes }));
    // R13: store 已返回结构化结果并在内部完成持久化；失败必须在结果里显式说明。
    const result: ApplyTemplateResult = await store.getState().applyTemplate(templateId, templates);
    setTemplatePending(null);
    setLayoutOpen(false);
    if (!result.ok) {
      if (result.reason === "missing") {
        showToast("模板不存在或已被删除，已刷新模板列表", { kind: "warning" });
        setSettingsRevision((n) => n + 1);
        return;
      }
      showToast(`已应用模板，但${t("fw.persist.failed", { error: result.error ?? "" })}`, { kind: "error" });
      return;
    }
    // 应用会改变最近使用顺序（recentTemplates），重建列表让快捷入口跟随新顺序。
    setSettingsRevision((n) => n + 1);
    showToast(t("fw.template.applied"), { kind: "success" });
  };

  const saveCurrentTemplate = async (name: string) => {
    await store.getState().saveCurrentAsTemplate(name);
    setSettingsRevision((n) => n + 1);
  };

  const submitSaveTemplate = async () => {
    const name = templateName.trim();
    if (!name) return;
    try {
      await saveCurrentTemplate(name);
      showToast(t("fw.template.saved", { name }), { kind: "success" });
      setSaveTemplateOpen(false);
      setTemplateName("");
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
    }
  };

  /** 模板确认：先保存当前现场再应用（用户不丢失当前工作区）。 */
  const saveThenApplyTemplate = async () => {
    if (!templatePending) return;
    const name = `${t("fw.template.autoPrefix")} ${new Date().toLocaleString()}`;
    try {
      await saveCurrentTemplate(name);
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
      return;
    }
    await applyCustomTemplate(templatePending.id);
  };

  // ── 打开文件夹（原生选择器 + 多种落点）────────────────────────────────
  useMenuTransfer(pageActive && source === "files", project?.id, openTransferPicker, requestTransfer, pickFailureText);

  const reportPickFailure = (result: Extract<PickFolderResult, { status: "invalid" }>) => {
    setPickError(pickFailureText(result));
  };

  const openFolderAt = (
    paneId: string,
    path: string,
    mode: OpenFolderMode,
    onError = (message: string) => showToast(message, { kind: "warning" }),
  ): boolean => {
    const s = store.getState();
    if (mode === "replace" || mode === "newTab") {
      const ok = s.openInPane(paneId, path, mode);
      if (!ok) onError(t("fw.pane.tabLimit", { max: MAX_TABS_PER_PANE }));
      return ok;
    }
    const direction: SplitDirection = mode === "left" || mode === "right" ? "horizontal" : "vertical";
    const side = mode === "left" || mode === "top" ? "before" : "after";
    if (s.splitPane(paneId, direction, path, side)) return true;
    onError(t("fw.pick.splitFailed"));
    return false;
  };

  const openFolderFromDialog = (path: string) => {
    if (!openFolder || !openFolderAt(openFolder.paneId, path, openFolder.mode, setPickError)) return;
    setFolderPath("");
    setPickError(null);
    setOpenFolder(null);
  };

  const browseFolder = async (paneId: string, mode: OpenFolderMode, fromDialog = false) => {
    if (pickBusy) return;
    setPickBusy(true);
    setPickError(null);
    const stateKey = store.getState().stateKey;
    const dialogRequest = fromDialog ? ++folderDialogRequest.current : null;
    const toolbarScope = toolbarFolderScope.current;
    try {
      const current =
        store.getState().panes[paneId]?.tabs.find(
          (x) => x.tabId === store.getState().panes[paneId]?.activeTabId,
        )?.path ?? "";
      const result = await pickFolder({ title: t("fw.dialog.openFolder"), defaultPath: current || project?.rootPath || undefined });
      if (store.getState().stateKey !== stateKey) return;
      if (dialogRequest !== null
        ? dialogRequest !== folderDialogRequest.current
        : toolbarScope !== toolbarFolderScope.current) return;
      if (result.status === "cancelled") return; // 取消：保持当前标签与布局不变
      if (result.status === "invalid") {
        reportPickFailure(result);
        showToast(pickFailureText(result), { kind: "error" });
        return;
      }
      if (fromDialog) openFolderFromDialog(result.path);
      else openFolderAt(paneId, result.path, mode);
    } finally {
      setPickBusy(false);
    }
  };

  const submitOpenFolder = async () => {
    if (!openFolder) return;
    const typed = openFolderPath.trim();
    if (!typed) return;
    const stateKey = store.getState().stateKey;
    const request = ++folderDialogRequest.current;
    const result = await validateFolderPath(typed);
    if (request !== folderDialogRequest.current || store.getState().stateKey !== stateKey) return;
    if (result.status === "invalid") {
      reportPickFailure(result);
      return;
    }
    if (result.status !== "ok") return;
    openFolderFromDialog(result.path);
  };

  const closeOtherPanes = (keepPaneId: string) => {
    const result = store.getState().closeOtherPanes(keepPaneId);
    if (result.status === "closed") return;
    if (result.reason === "capacity") {
      setCloseOthersBlocked(result.tabs.length);
      return;
    }
    showToast(t("fw.pane.closeFailed"), { kind: "warning" });
  };

  const paneCount = paneIds(tree).length;
  // 空窗格数量：用于布局菜单「关闭所有空窗格」的禁用判定。
  const emptyPaneCount = paneIds(tree).filter((id) => (panes[id]?.tabs.length ?? 0) === 0).length;
  const activeDir =
    panes[activePaneId]?.tabs.find((x) => x.tabId === panes[activePaneId]?.activeTabId)?.path ?? "";
  void activeDir;
  const selectedPaths = selectionMap[activePaneId]?.paths ?? [];

  /** 把当前窗格选中的文件/目录引用加入工作篮（不复制文件内容）。 */
  async function addSelectedToTray() {
    if (selectedPaths.length === 0) return;
    try {
      // 真实形态识别：目录 → directory、文件 → file、失效路径 → rejected，
      // 不能一律标成 file（否则发送时会用「复制文件」处理目录）。
      const resolved = await resolvePathInputs(selectedPaths, fsStat, "files");
      const report = resolved.inputs.length
        ? await useTransferStore.getState().add(resolved.inputs)
        : { added: 0, duplicates: 0, rejected: [], items: [] };
      const rejected = [...resolved.rejected, ...report.rejected];
      if (report.added === 0) {
        const first = rejected[0];
        showToast(
          first
            ? `加入工作篮失败：${first.title}：${first.message}`
            : "所选内容已全部在工作篮中",
          { kind: "error" },
        );
        return;
      }
      if (rejected.length > 0 || report.duplicates > 0) {
        showToast(
          `已加入 ${report.added} 项，${report.duplicates} 项重复，${rejected.length} 项被拒绝`,
          { kind: "warning" },
        );
      } else {
        showToast(`已加入工作篮 ${report.added} 项`, { kind: "success" });
      }
      useTransferStore.getState().openPanel();
    } catch (e) {
      showToast(`加入工作篮失败：${errorMessage(e)}`, { kind: "error" });
    }
  }

  const moreItems: DropdownMenuItem[] = [
    {
      // 窄内容区工具栏按钮被收纳后，预览检查器仍可从更多菜单开关。
      key: "previewPane",
      label: previewPaneOpen ? t("fw.inspector.hide") : t("fw.inspector.show"),
      icon: <Eye size={13} />,
      onSelect: togglePreviewPane,
    },
    {
      key: "editLayout",
      label: layoutEditMode ? t("fw.layout.exitEdit") : t("fw.layout.edit"),
      icon: layoutEditMode ? <Check size={13} /> : <PenLine size={13} />,
      onSelect: () => store.getState().setLayoutEditMode(!layoutEditMode),
    },
    {
      // 窄内容区工具栏按钮被收纳后，模板抽屉仍可从这里打开（功能不丢）。
      key: "templates",
      label: t("fw.toolbar.templates"),
      icon: <LayoutPanelTop size={13} />,
      onSelect: () => {
        setDrawerAnchor("more");
        setLayoutOpen((v) => !v);
      },
    },
    {
      key: "saveLayout",
      label: t("fw.toolbar.saveLayout"),
      icon: <Save size={13} />,
      onSelect: () => setSaveTemplateOpen(true),
    },
    {
      key: "undo",
      label: t("fw.layout.undo"),
      icon: <Undo2 size={13} />,
      disabled: undoCount === 0,
      onSelect: () => {
        if (!store.getState().undoLayout()) showToast(t("fw.layout.nothingToUndo"), { kind: "info" });
      },
    },
    {
      key: "redo",
      label: t("fw.layout.redo"),
      icon: <Redo2 size={13} />,
      disabled: redoCount === 0,
      onSelect: () => {
        if (!store.getState().redoLayout()) showToast(t("fw.layout.nothingToRedo"), { kind: "info" });
      },
    },
    { key: "sep-history", separator: true },
    {
      key: "path",
      label: t("fw.layout.openByPath"),
      icon: <FolderSearch size={13} />,
      onSelect: () => {
        setFolderPath("");
        setPickError(null);
        setOpenFolder({ paneId: activePaneId, mode: "newTab" });
      },
    },
    { key: "maximize", label: maximizedPaneId ? t("fw.layout.restoreMax") : t("fw.layout.maximize"), icon: maximizedPaneId ? <Minimize2 size={13} /> : <Maximize2 size={13} />, disabled: paneCount <= 1, onSelect: () => store.getState().toggleMaximize(activePaneId) },
    { key: "closeOthers", label: t("fw.layout.closeOthers"), disabled: paneCount <= 1, onSelect: () => closeOtherPanes(activePaneId) },
    {
      // 空窗格批量清理：至少留一个窗格由 store 内部保证；无可清理时禁用。
      key: "closeEmptyPanes",
      label: t("fw.layout.closeEmptyPanes"),
      disabled: emptyPaneCount < 1 || paneCount <= 1,
      onSelect: () => {
        const n = store.getState().closeAllEmptyPanes();
        if (n > 0) showToast(t("fw.layout.closeEmptyPanesDone", { count: n }), { kind: "success" });
      },
    },
    { key: "sep-tools", separator: true },
    { key: "workspaceSearch", label: t("fw.search.workspace"), icon: <Search size={13} />, onSelect: () => setWorkspaceSearchOpen(true) },
    { key: "duplicates", label: t("fw.duplicates.find"), icon: <Files size={13} />, onSelect: () => setDuplicateOpen(true) },
    { key: "reset", label: t("fw.layout.resetDefault"), onSelect: () => applyLayoutPreset("single") },
    { key: "refreshAll", label: t("fw.layout.refreshAll"), onSelect: () => invalidateDirs(paneIds(tree).map((id) => panes[id]?.tabs.find((x) => x.tabId === panes[id]?.activeTabId)?.path ?? "").filter(Boolean)) },
  ];

  /** 模板菜单项：与快捷按钮、抽屉共用同一应用前确认入口（setTemplatePending）。 */
  const templateMenuItem = (tpl: { id: string; name: string }): DropdownMenuItem => ({
    key: tpl.id,
    label: tpl.name,
    icon: <LayoutGrid size={13} />,
    onSelect: () => setTemplatePending({ id: tpl.id, name: tpl.name }),
  });

  if (!hydrated) {
    return <div className="fw-root fw-root-boot" role="status" aria-label={t("nav.loading")} />;
  }

  return (
    <div className={`fw-root${source === "recycle" ? " is-recycle-source" : ""}`} ref={rootRef}>
      {/* 顶部工具栏（不重复 Shell 既有功能） */}
      <FilesWorkspaceToolbar source={source} project={project} projectScoped={projectScoped} onSource={setSource}
        onScope={(scope) => {
          scopeTouchedRef.current = true;
          setViewScope(scope);
        }}>
        {/* 垃圾桶拖放落点紧邻「文件/回收站」导航（架构 §2.5.4）；打开回收站
            由上面的 Tabs 负责，组件只承担拖放删除语义。回收站数据源下没有文件拖拽。 */}
        {source === "files" && <TrashDropTarget enabled />}

        {/* 已保存布局模板的快捷入口：紧邻「文件 / 回收站」切换右侧，不新增工具栏行。
            最近使用优先取前 2 个；其余走紧凑菜单；无模板时整块不渲染（无空白占位）。 */}
        {persisted.templates.length > 0 && (
          <div className="fw-quick-templates" role="group" aria-label={t("fw.toolbar.templates")}>
            {quickTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="btn sm fw-quick-template"
                data-tip={tpl.name}
                onClick={() => setTemplatePending({ id: tpl.id, name: tpl.name })}
              >
                <LayoutGrid size={13} aria-hidden="true" />
                <span className="fw-quick-template-name">{tpl.name}</span>
              </button>
            ))}
            {remainingTemplates.length > 0 && (
              <DropdownMenu
                menuLabel={t("fw.toolbar.templates")}
                placement="bottom-start"
                trigger={({ ref, expanded, onClick, onKeyDown }) => (
                  <button
                    ref={ref}
                    type="button"
                    className="fw-icon-btn fw-quick-template-more"
                    aria-haspopup="menu"
                    aria-expanded={expanded}
                    aria-label={t("fw.toolbar.templates")}
                    data-tip={t("fw.toolbar.templates")}
                    onClick={onClick}
                    onKeyDown={onKeyDown}
                  >
                    <ChevronDown size={14} aria-hidden="true" />
                  </button>
                )}
                items={remainingTemplates.map(templateMenuItem)}
              />
            )}
            {/* 窄内容区：快捷按钮与其余菜单收纳为单个「模板」图标菜单（CSS 控制显隐）。 */}
            <DropdownMenu
              menuLabel={t("fw.toolbar.templates")}
              placement="bottom-start"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="fw-icon-btn fw-quick-template-compact"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("fw.toolbar.templates")}
                  data-tip={t("fw.toolbar.templates")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <LayoutPanelTop size={14} aria-hidden="true" />
                </button>
              )}
              items={persisted.templates.map(templateMenuItem)}
            />
          </div>
        )}

        <div className="fw-toolbar-actions">
          {/* 文件操作组：打开文件夹 / 加入工作篮 / 撤销 / 重做 */}
          <div className="fw-toolbar-group fw-toolbar-group--files">
          {/* 主操作：系统文件夹选择器 → 当前窗格新标签；右侧菜单切换打开方式。
              统一使用全局 SplitButton，与其它工具栏的主操作 + 更多菜单保持同构。 */}
          <SplitButton
            label={t("fw.toolbar.addFolder")}
            icon={<FolderPlus size={13} aria-hidden="true" />}
            quickAriaLabel={t("fw.toolbar.addFolder")}
            quickTip={t("fw.toolbar.addFolder")}
            onQuickAction={() => void browseFolder(activePaneId, "newTab")}
            disabled={pickBusy}
            menuItems={[
              { key: "replace", label: t("fw.openMode.replace"), onSelect: () => void browseFolder(activePaneId, "replace") },
              { key: "left", label: t("fw.openMode.left"), onSelect: () => void browseFolder(activePaneId, "left") },
              { key: "right", label: t("fw.openMode.right"), onSelect: () => void browseFolder(activePaneId, "right") },
              { key: "top", label: t("fw.openMode.top"), onSelect: () => void browseFolder(activePaneId, "top") },
              { key: "bottom", label: t("fw.openMode.bottom"), onSelect: () => void browseFolder(activePaneId, "bottom") },
              { key: "sep", separator: true },
              {
                key: "path",
                label: t("fw.openMode.byPath"),
                onSelect: () => {
                  setFolderPath("");
                  setPickError(null);
                  setOpenFolder({ paneId: activePaneId, mode: "newTab" });
                },
              },
            ]}
            menuAriaLabel={t("fw.toolbar.openMode")}
            menuLabel={t("fw.toolbar.openMode")}
            menuTip={t("fw.toolbar.openMode")}
            menuPlacement="bottom-start"
            labelClassName="fw-btn-label"
          />

          <button
            type="button"
            className="btn sm"
            data-tip={t("fw.folders.subtitle")}
            onClick={() => setWorkspaceFoldersOpen(true)}
          >
            <FolderTree size={13} aria-hidden="true" />
            <span className="fw-btn-label">{t("fw.folders.title")}</span>
          </button>

          {/* 跨模块入口：把当前选中项作为引用加入工作篮，不复制文件。 */}
          <button
            type="button"
            className="btn sm"
            disabled={selectedPaths.length === 0}
            data-tip="把当前窗格选中的文件/目录引用加入全局工作篮"
            onClick={() => void addSelectedToTray()}
          >
            <Archive size={13} aria-hidden="true" />
            <span className="fw-btn-label">加入工作篮</span>
          </button>

          {/* 布局撤销/重做常驻约 60px，且无历史时两个按钮都 disabled；统一收进「更多」菜单
              （菜单项保留 `undoCount/redoCount` 禁用态），工具栏不再保留空占位。 */}
          </div>

          {/* 布局操作组：当前布局 / 布局模板；「保存为布局模板」只在更多菜单和抽屉内，
              避免宽窗也重复占一条工具栏。 */}
          <div className="fw-toolbar-group fw-toolbar-group--layout" role="group" aria-label={t("fw.toolbar.layout")}>
          <DropdownMenu
            menuLabel={t("fw.layout.menu")}
            placement="bottom-start"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="btn sm"
                aria-label={t("fw.toolbar.layout")}
                data-tip={t("fw.toolbar.layout")}
                aria-haspopup="menu"
                aria-expanded={expanded}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <LayoutGrid size={13} aria-hidden="true" />
                <span className="fw-btn-label">{t("fw.toolbar.layout")}</span>
              </button>
            )}
            items={[
              { key: "single", label: t("fw.preset.single"), icon: <Square size={13} />, onSelect: () => applyLayoutPreset("single") },
              { key: "leftRight", label: t("fw.preset.leftRight"), icon: <Columns2 size={13} />, onSelect: () => applyLayoutPreset("leftRight") },
              { key: "topBottom", label: t("fw.preset.topBottom"), icon: <Rows2 size={13} />, onSelect: () => applyLayoutPreset("topBottom") },
              { key: "threeLeft", label: t("fw.preset.three"), icon: <Columns3 size={13} />, onSelect: () => applyLayoutPreset("threeLeft") },
              { key: "quad", label: t("fw.preset.quad"), icon: <LayoutGrid size={13} />, onSelect: () => applyLayoutPreset("quad") },
            ]}
          />

          <button
            ref={layoutBtnRef}
            type="button"
            className={`btn sm fw-hide-narrow${layoutOpen ? " is-on" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={layoutOpen}
            onClick={(e) => {
              e.stopPropagation();
              setDrawerAnchor("toolbar");
              setLayoutOpen((v) => !v);
            }}
          >
            <LayoutPanelTop size={13} aria-hidden="true" />
            {t("fw.toolbar.templates")}
          </button>

          {/* 右侧文件检查器（预览 / 详细信息）：与 Alt+P 同一动作。 */}
          <button
            type="button"
            className={`btn sm fw-preview-toggle${previewPaneOpen ? " is-on" : ""}`}
            aria-pressed={previewPaneOpen}
            aria-controls={previewPaneOpen ? "fw-preview-pane" : undefined}
            data-tip={t("fw.inspector.toggleTip")}
            onClick={togglePreviewPane}
          >
            <Eye size={13} aria-hidden="true" />
            <span className="fw-btn-label">{t("fw.inspector.toggle")}</span>
          </button>
          </div>

          {/* 其他组：低频操作；窄窗被收纳的模板/存为模板/撤销重做在此兜底 */}
          <div className="fw-toolbar-group fw-toolbar-group--more">
          <DropdownMenu
            menuLabel={t("fw.toolbar.more")}
            placement="bottom-end"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={(el) => {
                  ref(el);
                  moreBtnRef.current = el as HTMLButtonElement | null;
                }}
                type="button"
                className="fw-icon-btn"
                aria-haspopup="menu"
                aria-expanded={expanded}
                aria-label={t("fw.toolbar.more")}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <MoreHorizontal size={15} aria-hidden="true" />
              </button>
            )}
            items={moreItems}
          />
          </div>
        </div>
      </FilesWorkspaceToolbar>

      {/* 布局编辑模式：只在编辑期间占用一条窄提示栏，退出即恢复普通浏览 */}
      {layoutEditMode && (
        <div className="fw-edit-banner" role="status">
          <PenLine size={13} aria-hidden="true" />
          <span>{t("fw.edit.banner")}</span>
          <button type="button" className="btn sm" onClick={() => store.getState().setLayoutEditMode(false)}>
            {t("fw.edit.exit")}
          </button>
        </div>
      )}

      {/* 主区域：普通文件分割树 / 回收站数据源（同一外壳，独立权限）。
          预览检查器不再占用工作区右侧的独立列，改为嵌进活动目录窗格（见 renderInspector）。 */}
      <div className="fw-workarea">
        <div className="fw-workarea-main">
        {source === "recycle" ? (
          <Suspense fallback={<div className="fw-pane-loading" role="status" />}>
            <RecycleWorkspaceView onInlineJobChange={setInlineRecycleJobId} />
          </Suspense>
        ) : maximizedPaneId && panes[maximizedPaneId] ? (
          <SplitRender
            node={{ type: "pane", paneId: maximizedPaneId }}
            pageActive={pageActive}
            maximizedPaneId={maximizedPaneId}
            dropHintPane={dropHint?.paneId ?? null}
            dropHint={dropHint}
            onHoverZone={onHoverZone}
            layoutEditMode={false}
            projectRoot={viewDefaultRoot}
            projectId={project?.id}
            onPreviewSelectionChange={handlePreviewSelectionChange}
            renderInspector={inspectorSlot}
          />
        ) : (
          <SplitRender
            node={tree}
            pageActive={pageActive}
            maximizedPaneId={null}
            dropHintPane={dropHint?.paneId ?? null}
            dropHint={dropHint}
            onHoverZone={onHoverZone}
            layoutEditMode={layoutEditMode}
            projectRoot={viewDefaultRoot}
            projectId={project?.id}
            onPreviewSelectionChange={handlePreviewSelectionChange}
            renderInspector={inspectorSlot}
          />
        )}
        </div>
      </div>

      {/* 布局抽屉（非侵入 Popover） */}
      <Popover
        open={layoutOpen}
        onOpenChange={setLayoutOpen}
        anchorRef={drawerAnchorRef ?? layoutBtnRef}
        positionOverride={drawerPositionOverride}
        placement="bottom-end"
        className="fw-layout-pop"
        role="dialog"
      >
        <div className="fw-layout-drawer" onPointerDown={(e) => e.stopPropagation()}>
          <div className="fw-drawer-section">
            <h3 className="fw-drawer-title">{t("fw.layout.presets")}</h3>
            <p className="fw-drawer-hint">{t("fw.layout.presetsHint")}</p>
            <div className="fw-preset-grid">
              {Object.values(LAYOUT_PRESETS).map((preset) => (
                <button key={preset.id} type="button" className="fw-preset-item" onClick={() => applyLayoutPreset(preset.id)}>
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="fw-drawer-section">
            <h3 className="fw-drawer-title">{t("fw.layout.editSection")}</h3>
            <p className="fw-drawer-hint">{t("fw.layout.editHint")}</p>
            <div className="fw-drawer-actions">
              <button
                type="button"
                className={`btn sm${layoutEditMode ? " primary" : ""}`}
                onClick={() => store.getState().setLayoutEditMode(!layoutEditMode)}
              >
                {layoutEditMode ? <Check size={12} aria-hidden="true" /> : <PenLine size={12} aria-hidden="true" />}
                {layoutEditMode ? t("fw.layout.exitEdit") : t("fw.layout.edit")}
              </button>
              <button type="button" className="btn sm" disabled={undoCount === 0} onClick={() => store.getState().undoLayout()}>
                <Undo2 size={12} aria-hidden="true" />
                {t("fw.layout.undo")}
              </button>
              <button type="button" className="btn sm" disabled={redoCount === 0} onClick={() => store.getState().redoLayout()}>
                <Redo2 size={12} aria-hidden="true" />
                {t("fw.layout.redo")}
              </button>
            </div>
          </div>

          {stashed.length > 0 && (
            <div className="fw-drawer-section">
              <h3 className="fw-drawer-title">
                {t("fw.layout.stashTitle")} · {stashed.length}
              </h3>
              <p className="fw-drawer-hint">{t("fw.layout.stashHint")}</p>
              <div className="fw-template-list">
                {stashed.map((item) => (
                  <button
                    key={item.tabId}
                    type="button"
                    className="fw-template-item"
                    title={item.path}
                    onClick={() => {
                      const ok = store.getState().restoreStashedTab(item.tabId);
                      if (!ok) showToast(t("fw.layout.stashFull"), { kind: "warning" });
                    }}
                  >
                    <FolderOpen size={13} aria-hidden="true" />
                    <span className="fw-template-name">{basename(item.path) || item.path}</span>
                    <span className="fw-stash-restore">{t("fw.layout.stashRestore")}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {persisted.templates.length > 0 && (
            <div className="fw-drawer-section">
              <h3 className="fw-drawer-title">{t("fw.layout.myTemplates")}</h3>
              <p className="fw-drawer-hint">{t("fw.layout.templatesHint")}</p>
              <div className="fw-template-list">
                {persisted.templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="fw-template-item"
                    onClick={() => setTemplatePending({ id: tpl.id, name: tpl.name })}
                  >
                    <LayoutGrid size={14} aria-hidden="true" />
                    <span className="fw-template-name">{tpl.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="fw-drawer-foot">
            <button type="button" className="btn sm primary" onClick={() => setSaveTemplateOpen(true)}>
              <Plus size={12} aria-hidden="true" />
              {t("fw.layout.saveCurrent")}
            </button>
          </div>
        </div>
      </Popover>

      {/* 打开文件夹对话框：路径输入内嵌系统选择器为主操作，最近/固定/常用位置为辅 */}
      <Dialog
        open={openFolder !== null}
        onClose={() => setOpenFolder(null)}
        title={t("fw.dialog.openFolder")}
        size="lg"
        ariaLabel={t("fw.dialog.openFolder")}
        footer={
          <>
            <button
              type="button"
              className="btn primary"
              disabled={!openFolderPath.trim()}
              onClick={() => void submitOpenFolder()}
            >
              {t("fw.dialog.openByPath")}
            </button>
            <button type="button" className="btn" onClick={() => setOpenFolder(null)}>
              {t("common.cancel")}
            </button>
          </>
        }
      >
        <div className="fw-open-folder">
          <div className="fw-open-folder-controls">
          <div className="fw-open-modes" role="radiogroup" aria-label={t("fw.toolbar.openMode")}>
            {(
              [
                ["newTab", t("fw.openMode.newTab")],
                ["replace", t("fw.openMode.replace")],
                ["left", t("fw.openMode.left")],
                ["right", t("fw.openMode.right")],
                ["top", t("fw.openMode.top")],
                ["bottom", t("fw.openMode.bottom")],
              ] as Array<[OpenFolderMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={openFolder?.mode === mode}
                className={`fw-mode-chip${openFolder?.mode === mode ? " is-on" : ""}`}
                onClick={() => setOpenFolder((prev) => (prev ? { ...prev, mode } : prev))}
              >
                {label}
              </button>
            ))}
          </div>

          {/* 目录路径与「浏览文件夹」合成同一个输入框：按钮是输入框内的后缀动作，
              左侧仍是完整可键入的绝对路径输入区（回车直接打开）。 */}
          <div className="fw-dialog-field">
            <span id="fw-open-folder-path-label">{t("fw.dialog.folderPath")}</span>
            <div className="fw-path-field">
              <input
                className="fw-path-input"
                aria-labelledby="fw-open-folder-path-label"
                value={openFolderPath}
                placeholder={t("fw.dialog.folderPlaceholder")}
                onChange={(e) => {
                  setFolderPath(e.target.value);
                  setPickError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitOpenFolder();
                }}
              />
              <button
                type="button"
                className="fw-path-browse"
                disabled={pickBusy || !openFolder}
                onClick={() => openFolder && void browseFolder(openFolder.paneId, openFolder.mode, true)}
              >
                <FolderSearch size={12} aria-hidden="true" />
                {pickBusy ? t("fw.dialog.browsing") : t("fw.dialog.browse")}
              </button>
            </div>
          </div>

          {pickError && (
            <p className="fw-pick-error" role="alert">
              <AlertTriangle size={12} aria-hidden="true" />
              {pickError}
            </p>
          )}
          </div>

          <div className="fw-open-folder-content">
          <OpenFolderLocations
            key={JSON.stringify([viewStateKey, project?.id, openFolder?.paneId])}
            pinnedDirs={pinnedDirs}
            onOpen={openFolderFromDialog}
            onPin={(path) => store.getState().togglePinnedDir(path)}
            browser={{
              initialPath: folderTab?.path || viewDefaultRoot || "",
              showHidden: folderTab?.showHidden ?? false,
              draftPath: openFolderPath,
              onPick: (path) => {
                setFolderPath(path);
                setPickError(null);
              },
            }}
          >
            {recentDirs.length > 0 && (
              <div className="fw-dir-section">
                <span className="fw-empty-label">{t("fw.pane.recentDirs")}</span>
                {recentDirs.map((path) => (
                  <DirRow
                    key={path}
                    path={path}
                    pinned={pinnedDirs.some((pinnedPath) => samePath(pinnedPath, path))}
                    onOpen={() => openFolderFromDialog(path)}
                    onPin={() => store.getState().togglePinnedDir(path)}
                  />
                ))}
              </div>
            )}

            {pinnedDirs.length > 0 && (
              <div className="fw-dir-section">
                <span className="fw-empty-label">{t("fw.pane.pinnedDirs")}</span>
                {pinnedDirs.map((path) => (
                  <DirRow
                    key={path}
                    path={path}
                    pinned
                    onOpen={() => openFolderFromDialog(path)}
                    onPin={() => store.getState().togglePinnedDir(path)}
                  />
                ))}
              </div>
            )}

            {project?.rootPath && (
              <div className="fw-dir-section">
                <span className="fw-empty-label">{t("fw.pane.projectRoot")}</span>
                <DirRow
                  path={project.rootPath}
                  name={project.name}
                  pinned={pinnedDirs.some((pinnedPath) => samePath(pinnedPath, project.rootPath!))}
                  onOpen={() => openFolderFromDialog(project.rootPath!)}
                  onPin={() => store.getState().togglePinnedDir(project.rootPath!)}
                />
              </div>
            )}
          </OpenFolderLocations>
          </div>
        </div>
      </Dialog>

      {/* 保存模板 */}
      <Dialog
        open={saveTemplateOpen}
        onClose={() => setSaveTemplateOpen(false)}
        title={t("fw.template.saveTitle")}
        size="sm"
        ariaLabel={t("fw.template.saveTitle")}
        footer={
          <>
            <button type="button" className="btn primary" disabled={!templateName.trim()} onClick={() => void submitSaveTemplate()}>
              {t("common.confirm")}
            </button>
            <button type="button" className="btn" onClick={() => setSaveTemplateOpen(false)}>
              {t("common.cancel")}
            </button>
          </>
        }
      >
        <label className="fw-dialog-field">
          <span>{t("fw.template.name")}</span>
          <input
            className="ws-input"
            value={templateName}
            autoFocus
            placeholder={t("fw.template.namePlaceholder")}
            onChange={(e) => setTemplateName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submitSaveTemplate();
            }}
          />
        </label>
        <p className="fw-template-hint">{t("fw.template.saveHint")}</p>
      </Dialog>

      {/* Ctrl+A 全目录加载：不伪造百分比，只显示真实已加载量，可在页边界取消 */}
      <Dialog
        open={selectAllProgress !== null}
        onClose={() => {
          selectAllAbortRef.current?.abort();
          setSelectAllProgress((prev) => (prev ? { ...prev, cancelling: true } : prev));
        }}
        title={t("fw.selectAll.title")}
        size="sm"
        dismissOnScrim={false}
        footer={
          <button
            type="button"
            className="btn"
            disabled={selectAllProgress?.cancelling}
            onClick={() => {
              selectAllAbortRef.current?.abort();
              setSelectAllProgress((prev) => (prev ? { ...prev, cancelling: true } : prev));
            }}
          >
            {selectAllProgress?.cancelling ? t("fw.selectAll.cancelling") : t("fw.selectAll.cancel")}
          </button>
        }
      >
        <div className="fw-select-all-progress" role="status" aria-live="polite">
          <p className="fw-select-all-path" data-tip={selectAllProgress?.path ?? ""}>
            {selectAllProgress?.path}
          </p>
          <p>
            {t("fw.selectAll.loaded", {
              count: selectAllProgress?.loaded ?? 0,
              pages: selectAllProgress?.pages ?? 0,
            })}
          </p>
          <div className="fw-select-all-spinner" aria-hidden="true">
            <span />
          </div>
          <p className="fw-select-all-hint">{t("fw.selectAll.hint")}</p>
        </div>
      </Dialog>

      {/* 应用工作区模板：明确说明会替换当前工作现场，并允许先保存当前状态 */}
      <Dialog
        open={templatePending !== null}
        onClose={() => setTemplatePending(null)}
        title={t("fw.template.applyTitle", { name: templatePending?.name ?? "" })}
        size="sm"
        ariaLabel={t("fw.template.applyTitle", { name: templatePending?.name ?? "" })}
        footer={
          <>
            <button type="button" className="btn" onClick={() => void saveThenApplyTemplate()}>
              {t("fw.template.saveThenApply")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                if (templatePending) void applyCustomTemplate(templatePending.id);
              }}
            >
              {t("fw.template.applyConfirm")}
            </button>
            <button type="button" className="btn" onClick={() => setTemplatePending(null)}>
              {t("common.cancel")}
            </button>
          </>
        }
      >
        <p>{t("fw.template.applyBody")}</p>
        <p className="fw-template-hint">{t("fw.template.applyUndoHint")}</p>
      </Dialog>

      {/* 关闭其他区域容量不足：明确选择收纳或取消（不得静默丢弃） */}
      <Dialog
        open={closeOthersBlocked !== null}
        onClose={() => setCloseOthersBlocked(null)}
        title={t("fw.dialog.closeOthersBlockedTitle")}
        size="sm"
        ariaLabel={t("fw.dialog.closeOthersBlockedTitle")}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setCloseOthersBlocked(null)}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const result = store.getState().closeOtherPanes(activePaneId, { mode: "stash" });
                setCloseOthersBlocked(null);
                if (result.status === "closed") {
                  showToast(t("fw.pane.closeStashed", { count: result.stashedTabs }), { kind: "info" });
                } else {
                  showToast(t("fw.pane.closeFailed"), { kind: "error" });
                }
              }}
            >
              {t("fw.dialog.closePaneStash", { count: closeOthersBlocked ?? 0 })}
            </button>
          </>
        }
      >
        <p>{t("fw.dialog.closeOthersBlockedBody", { count: closeOthersBlocked ?? 0 })}</p>
      </Dialog>

      {/* 传输目标选择器：列出已打开窗格（名称/目录/是否活动），单窗格不显示入口 */}
      <Dialog
        open={transferPicker !== null}
        onClose={() => setTransferPicker(null)}
        title={
          transferPicker?.effect === "move"
            ? t("fw.quick.pickerMoveTitle")
            : t("fw.quick.pickerCopyTitle")
        }
        size="md"
        ariaLabel={t("fw.quick.pickerAria")}
        footer={
          <button type="button" className="btn" onClick={() => setTransferPicker(null)}>
            {t("common.cancel")}
          </button>
        }
      >
        {transferPicker && (
          <>
            <p className="fw-transfer-summary">
              {transferPicker.effect === "move"
                ? t("fw.quick.moveSummary", { count: transferPicker.paths.length })
                : t("fw.quick.copySummary", { count: transferPicker.paths.length })}
            </p>
            <div className="fw-transfer-targets">
              {paneTargets
                .filter((target) => target.paneId !== transferPicker.sourcePaneId)
                .map((target) => (
                  <button
                    key={target.paneId}
                    type="button"
                    className={`fw-transfer-target${target.active ? " is-active" : ""}`}
                    onClick={() => {
                      const pending = transferPicker;
                      setTransferPicker(null);
                      const isCurrent = () => {
                        const pane = store.getState().panes[target.paneId];
                        const tab = pane?.tabs.find((item) => item.tabId === pane.activeTabId);
                        return fileActionContextEpoch.current === pending.epoch &&
                          Boolean(tab && samePath(tab.path, target.dir));
                      };
                      if (!isCurrent()) {
                        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
                        return;
                      }
                      lastTransferTargetRef.current = target.paneId;
                      void requestTransfer(pending.paths, target.dir, pending.effect, undefined, isCurrent);
                    }}
                  >
                    <span className="fw-transfer-target-icon" aria-hidden="true">
                      {transferPicker.effect === "move" ? <Move size={16} /> : <Copy size={16} />}
                    </span>
                    <span className="fw-transfer-target-main">
                      <span className="fw-transfer-target-name">
                        {target.label}
                        {target.active && <span className="fw-transfer-active">{t("fw.quick.activePane")}</span>}
                      </span>
                      <span className="fw-transfer-target-path" title={target.dir}>
                        {target.dir}
                      </span>
                    </span>
                  </button>
                ))}
            </div>
          </>
        )}
      </Dialog>

      {conflictPending && (
        <TransferConflictDialog
          targetDir={conflictPending.targetDir}
          conflicts={conflictPending.conflicts}
          t={t}
          onCancel={() => setConflictPending(null)}
          onConfirm={(decisions) => {
            const pending = conflictPending;
            setConflictPending(null);
            if (pending.validateContext && !pending.validateContext()) {
              showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
              return;
            }
            void applyFileDrop(pending.paths, pending.targetDir, pending.effect, "rename", decisions)
              .then(report => pending.after?.(report));
          }}
        />
      )}

      <OperationPreviewDialog
        request={
          previewPending
            ? {
                preview: previewPending.preview,
                onConfirm: confirmPreview,
                onCancel: () => setPreviewPending(null),
              }
            : null
        }
      />
      <BatchRenameDialog request={batchRenameRequest} onClose={() => setBatchRenameRequest(null)} />
      <FolderCompareDialog
        request={compareRequest}
        onClose={() => setCompareRequest(null)}
        onCopy={(paths, targetDir) => applyFileDrop(paths, targetDir, "copy", "skip")}
      />
      <QuickPreviewDialog
        request={previewRequest}
        onClose={closePreview}
        onEdit={editPreview}
        onReturnToPanel={previewFromPanel ? returnPreviewToPanel : undefined}
      />
      <WorkspaceSearchDialog
        open={workspaceSearchOpen}
        sources={workspaceSearchSources}
        onClose={() => setWorkspaceSearchOpen(false)}
        onReveal={revealSearchHit}
      />
      <WorkspaceFoldersDialog
        open={workspaceFoldersOpen}
        currentPath={activeDir}
        onClose={() => setWorkspaceFoldersOpen(false)}
        onOpenPath={(path) => openFolderAt(activePaneId, path, "newTab")}
        onNotice={(message, kind) => showToast(message, { kind: kind ?? "info" })}
      />
      <DuplicateFinderDialog
        open={duplicateOpen}
        sources={searchSources}
        onClose={() => setDuplicateOpen(false)}
        onReveal={revealSearchHit}
        onDelete={deleteDuplicatePaths}
      />
      <OperationQueueBar
        inlineEmptyJobId={source === "recycle" ? inlineRecycleJobId : null}
        deferJobResultNotice={(job) =>
          activeTransferNotices.current.has(job.id) ||
          recentTransferNotices.current.has(job.id) ||
          (unboundTransferStarts.current > 0 && (job.kind === "copy" || job.kind === "move"))
        }
        onNotice={(message, kind) => showToast(message, { kind })}
      />
      {source === "files" && <FwCutBanner />}
      <FwDragGhost />
    </div>
  );
}

/** 拖拽 ghost：显示操作类型/数量/允许与否，独立订阅拖拽状态（不牵动面板树）。 */
function FwDragGhost() {
  const { t } = useLocale();
  const [st, setSt] = useState(() => getFwDragState());
  useEffect(() => subscribeFwDrag(setSt), []);
  if (!st.payload) return null;
  const paneLabel = (paneId: string): string => {
    const s = useFilesWorkspaceStore.getState();
    const pane = s.panes[paneId];
    const tab = pane?.tabs.find((x) => x.tabId === pane.activeTabId);
    return tab ? tabTitle(tab) : t("fw.drag.emptyPane");
  };
  const firstTabLabel = (): string => {
    const payload = st.payload;
    if (payload?.kind !== "tabs") return "";
    const s = useFilesWorkspaceStore.getState();
    const pane = s.panes[payload.fromPaneId];
    const tab = pane?.tabs.find((x) => x.tabId === payload.tabIds[0]);
    return tab ? tabTitle(tab) : "";
  };

  let text = "";
  let denied = false;
  if (st.payload.kind === "pane") {
    const target = st.hover?.type === "pane-swap" ? st.hover.paneId : null;
    denied = !target || target === st.payload.fromPaneId;
    text = target && !denied
      ? t("fw.drag.paneSwap", { from: paneLabel(st.payload.fromPaneId), to: paneLabel(target) })
      : t("fw.drag.paneHint");
  } else if (st.payload.kind === "tabs") {
    const zone = st.hover;
    denied = !zone;
    if (!zone) {
      text = t("fw.drag.tabDenied", { name: firstTabLabel() });
    } else if (zone.type === "edge") {
      const zoneName =
        zone.edge === "left" ? t("fw.drag.zoneLeft")
          : zone.edge === "right" ? t("fw.drag.zoneRight")
            : zone.edge === "top" ? t("fw.drag.zoneTop")
              : t("fw.drag.zoneBottom");
      text = t("fw.drag.tabSplit", { name: firstTabLabel(), zone: zoneName });
    } else if (zone.type === "tabbar" && zone.paneId === st.payload.fromPaneId) {
      text = t("fw.drag.tabReorder", { name: firstTabLabel() });
    } else {
      text = t("fw.drag.tabMerge", { name: firstTabLabel(), target: paneLabel(zone.paneId) });
    }
  } else {
    denied = !st.hover;
    if (st.hover?.type === "trash") {
      // 垃圾桶不是目录：不能沿用 targetDir 校验，否则正确悬停也会显示「无法投递」。
      denied = false;
      text = t("fw.drag.trashCount", { count: st.payload.paths.length });
    } else {
      const targetDir =
        st.hover?.type === "folder"
          ? st.hover.path
          : st.hover?.type === "center"
            ? st.hover.dir
            : null;
      const targetPaneId =
        st.hover?.type === "folder" || st.hover?.type === "center" ? st.hover.paneId : null;
      if (!targetDir || !targetPaneId) {
        text = t("fw.drag.fileDenied", { count: st.payload.paths.length });
        denied = true;
      } else {
        text =
          st.effect === "copy"
            ? t("fw.drag.copyTo", {
                count: st.payload.paths.length,
                target: basename(targetDir),
                pane: paneLabel(targetPaneId),
              })
            : t("fw.drag.moveTo", {
                count: st.payload.paths.length,
                target: basename(targetDir),
                pane: paneLabel(targetPaneId),
              });
      }
    }
  }
  return (
    <div
      className={`fw-drag-ghost${st.payload.kind !== "files" ? " is-tabs" : ""}${denied ? " is-denied" : ""}`}
      style={{ left: st.x, top: st.y }}
      aria-hidden="true"
    >
      {text}
    </div>
  );
}

/** 其他模块 / 未来 Agent 的显式入口：在活动窗格打开指定目录（新标签，不切页）。 */
export function openFilesWorkspacePath(path: string): void {
  openDirInFilesWorkspace(path, false);
}

/**
 * 剪切状态横幅（FW-FILE-004）：剪切后全局可见的「已剪切 N 项 + 取消剪切」入口。
 * 只展示与清理 TaskDock 内部剪贴板——不触碰真实文件，也不写系统剪贴板；
 * 订阅 interactions.ts 的唯一剪贴板状态（useFwClipboard），不建第二份。
 */
function FwCutBanner() {
  const { t } = useLocale();
  const clipboard = useFwClipboard();
  if (!clipboard || clipboard.mode !== "cut") return null;
  return (
    <div className="fw-cut-banner" role="status">
      <Scissors size={13} aria-hidden="true" />
      <span>{t("fw.cut.banner", { count: clipboard.paths.length })}</span>
      <button
        type="button"
        className="btn sm"
        onClick={() => clearFwClipboard()}
        aria-label={t("fw.cut.clear")}
        data-tip={t("fw.cut.clear")}
      >
        {t("fw.cut.clear")}
      </button>
    </div>
  );
}

/**
 * 文件工作区上下文（§9.4 Agent 接口预留）：只暴露活动窗格目录与用户选择，
 * 不读取任何文件夹内容；写入/删除类操作必须走既有授权与确认 UI。
 */
export function getFilesWorkspaceContext(): {
  activePaneId: string;
  activeDir: string | null;
  selection: string[];
} {
  const s = useFilesWorkspaceStore.getState();
  const pane = s.panes[s.activePaneId];
  const dir = pane?.tabs.find((x) => x.tabId === pane.activeTabId)?.path ?? null;
  return {
    activePaneId: s.activePaneId,
    activeDir: dir,
    selection: s.selection[s.activePaneId]?.paths ?? [],
  };
}
