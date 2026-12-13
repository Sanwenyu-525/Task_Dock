//! 面板级事件订阅：把 FilePane 与其他入口派发的请求转成面板状态。
//! 面板是这些对话框/预览的唯一容器，事件只承载请求细节，不携带任何目录数据。

import { useEffect } from "react";
import { fsStat } from "../../../lib/bridge";
import { FW_EVENT } from "../../../lib/filesWorkspace/events";
import type { TransferTarget } from "../../../lib/filesWorkspace/transfer";
import { useFilesWorkspaceStore, tabTitle } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import { useLocale } from "../../../hooks/useLocale";
import { basename } from "../../../lib/filesWorkspace/pathUtils";
import type { BatchRenameRequest } from "../BatchRenameDialog";
import type { CompareRequest } from "../FolderCompareDialog";
import type { PreviewRequest, PreviewRequestDetail } from "../QuickPreviewDialog";
import type { OpenFolderMode } from "./panelTypes";

export interface PanelEventsDeps {
  setFolderPath: (value: string) => void;
  setPickError: (value: string | null) => void;
  setOpenFolder: (value: { paneId: string; mode: OpenFolderMode } | null) => void;
  setSource: (value: "files" | "recycle") => void;
  setBatchRenameRequest: (value: BatchRenameRequest | null) => void;
  setCompareRequest: (value: CompareRequest | null) => void;
  setPreviewFromPanel: (value: boolean) => void;
  setPreviewRequest: (value: PreviewRequest | null) => void;
  paneTargets: TransferTarget[];
  previewRequestSeq: { current: number };
  previewRequestRef: { current: PreviewRequest | null };
}

export function usePanelEvents({
  setFolderPath,
  setPickError,
  setOpenFolder,
  setSource,
  setBatchRenameRequest,
  setCompareRequest,
  setPreviewFromPanel,
  setPreviewRequest,
  paneTargets,
  previewRequestSeq,
  previewRequestRef,
}: PanelEventsDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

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
}
