//! 右侧检查器（内嵌预览）的选择联动与渲染器装配。
//! 选择权威仍是 store.selection；这里只缓存派生目标、维护容器宽度与渲染器。

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale } from "../../../hooks/useLocale";
import type { InspectorDirectoryOverview } from "../../../lib/filesWorkspace/previewLayout";
import {
  emptyPreviewSelection,
  type FilePreviewTarget,
  type PreviewSelectionSnapshot,
} from "../../../lib/filesWorkspace/previewSelection";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import FilePreviewPane from "../FilePreviewPane";
import { fitPreviewPaneWidth, previewPaneMaxWidth } from "./panelLayout";

export interface PanelInspectorDeps {
  /** 当前数据源：回收站索引视图不挂检查器。 */
  source: "files" | "recycle";
  sourceRef: { current: "files" | "recycle" };
  previewSelection: PreviewSelectionSnapshot | null;
  setPreviewSelection: (value: PreviewSelectionSnapshot | null) => void;
  activePaneId: string;
  previewPaneOpen: boolean;
  previewPaneWidth: number;
  previewRequest: unknown;
  pageActive: boolean;
  rootRef: { current: HTMLDivElement | null };
  openPreviewFromPanel: (target: FilePreviewTarget) => void;
}

export function usePanelInspector(deps: PanelInspectorDeps) {
  const {
    source,
    sourceRef,
    previewSelection,
    setPreviewSelection,
    activePaneId,
    previewPaneOpen,
    previewPaneWidth,
    previewRequest,
    pageActive,
    rootRef,
    openPreviewFromPanel,
  } = deps;
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const [containerWidth, setContainerWidth] = useState(0);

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
  return {
    handlePreviewSelectionChange,
    togglePreviewPane,
    renderInspector,
    inspectorSlot,
  };
}
