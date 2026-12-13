//! 面板 → 独立预览弹窗的发起、返回与编辑交接。
//! 请求身份（requestId）在面板唯一生成：关闭后重开同一文件不复用上次浏览位置；
//! 「在面板中预览」是唯一写选择的地方，来源窗格失效时只提示、不返回不相关文件。

import { useCallback } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { fsStat } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { FW_EVENT, type FwEventDetailMap } from "../../../lib/filesWorkspace/events";
import { samePath } from "../../../lib/filesWorkspace/pathUtils";
import {
  buildPreviewSelection,
  type FilePreviewTarget,
  type PreviewSelectionSnapshot,
} from "../../../lib/filesWorkspace/previewSelection";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import type { FileEditorTarget } from "../editor/FileEditorDialog";
import { fileEditKind } from "../editor/fileEditKind";
import type { PreviewRequest } from "../QuickPreviewDialog";

export interface PanelPreviewDeps {
  previewSelectionRef: { current: PreviewSelectionSnapshot | null };
  previewRequestSeq: { current: number };
  previewRequestRef: { current: PreviewRequest | null };
  previewReturnSeq: { current: number };
  setPreviewFromPanel: (value: boolean) => void;
  setPreviewRequest: (value: PreviewRequest | null) => void;
  setPreviewSelection: (value: PreviewSelectionSnapshot | null) => void;
  pageActive: boolean;
}

export function usePanelPreview({
  previewSelectionRef,
  previewRequestSeq,
  previewRequestRef,
  previewReturnSeq,
  setPreviewFromPanel,
  setPreviewRequest,
  setPreviewSelection,
  pageActive,
}: PanelPreviewDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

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

  return { openPreviewFromPanel, returnPreviewToPanel, closePreview, editPreview };
}
