import { useEffect, useRef, useState } from "react";
import { searchPaneDirectory } from "../../../lib/filesWorkspace/paneSearch";
import { FileSearchSessionController } from "../../../lib/filesWorkspace/fileSearchSession";
import { errorMessage } from "../../../lib/errors";
import type { FileFilter } from "../../../store/useFilesWorkspaceStore";
import { IDLE_PANE_SEARCH, type PaneSearchUiState } from "./paneTypes";

type UsePaneFullDirSearchArgs = {
  dirPath: string;
  showHidden: boolean;
  searchText: string;
  activeFilter: FileFilter;
  needsFullDirSearch: boolean;
  workspaceScope: string | null;
  projectIdentity: string | null;
  activeTabId: string | null;
  fetchedAt: number | undefined;
};

/**
 * 完整目录搜索会话：目录未读完但已开始筛选时，按页把整个目录扫一遍。
 *
 * - 请求身份由 `paneSearchKey` 限定（范围/项目/标签/目录/隐藏/搜索词/筛选/目录代次/重试），
 *   渲染时就丢弃不属于当前身份的结果，不等 effect 清理。
 * - 180ms 防抖：连续输入只跑最后一次；已发出的单页 IPC 不可抢占，
 *   AbortSignal 让构建器在页边界停止，晚到结果按代次丢弃。
 */
export function usePaneFullDirSearch({
  dirPath,
  showHidden,
  searchText,
  activeFilter,
  needsFullDirSearch,
  workspaceScope,
  projectIdentity,
  activeTabId,
  fetchedAt,
}: UsePaneFullDirSearchArgs) {
  const [paneSearchSnapshot, setPaneSearch] = useState<PaneSearchUiState>(IDLE_PANE_SEARCH);
  const [paneSearchRetry, setPaneSearchRetry] = useState(0);
  const paneSearchKey = needsFullDirSearch
    ? JSON.stringify([workspaceScope, projectIdentity, activeTabId, dirPath, showHidden, searchText,
      activeFilter, fetchedAt, paneSearchRetry])
    : null;
  // 先在渲染时限定结果身份，不能等 effect 清理才移除不属于当前目录/搜索的条目。
  const paneSearch = paneSearchSnapshot.requestKey === paneSearchKey ? paneSearchSnapshot : IDLE_PANE_SEARCH;
  const paneSearchRef = useRef<FileSearchSessionController | null>(null);

  useEffect(() => {
    if (!dirPath || !paneSearchKey) {
      paneSearchRef.current?.cancel();
      paneSearchRef.current = null;
      setPaneSearch(IDLE_PANE_SEARCH);
      return;
    }
    let disposed = false;
    const controller = new FileSearchSessionController();
    paneSearchRef.current?.cancel();
    paneSearchRef.current = controller;
    setPaneSearch({ ...IDLE_PANE_SEARCH, requestKey: paneSearchKey, status: "running" });
    // 180ms 防抖：连续输入只跑最后一次；已发出的单页 IPC 不可抢占，
    // 但 AbortSignal 会让构建器在页边界停止，晚到结果按代次丢弃。
    const timer = window.setTimeout(() => {
      void searchPaneDirectory(
        {
          path: dirPath,
          showHidden,
          query: searchText,
          filter: activeFilter,
          onProgress: (progress) => {
            if (disposed) return;
            setPaneSearch((current) =>
              current.requestKey === paneSearchKey && current.status === "running"
                ? { ...current, scanned: progress.scanned, hitCount: progress.hits }
                : current,
            );
          },
        },
        controller,
      )
        .then((result) => {
          if (disposed || !result || result.cancelled) return;
          setPaneSearch({
            requestKey: paneSearchKey,
            status: "completed",
            entries: result.entries,
            scanned: result.scanned,
            hitCount: result.hitCount,
            truncated: result.truncated,
            failedDirs: result.failedDirs,
            error: null,
          });
        })
        .catch((error) => {
          if (disposed) return;
          setPaneSearch({
            ...IDLE_PANE_SEARCH,
            requestKey: paneSearchKey,
            status: "failed",
            error: errorMessage(error),
          });
        });
    }, 180);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      controller.cancel();
      if (paneSearchRef.current === controller) paneSearchRef.current = null;
    };
  }, [
    dirPath,
    showHidden,
    paneSearchKey,
    searchText,
    activeFilter,
  ]);

  return { paneSearch, paneSearchRetry, setPaneSearchRetry };
}
