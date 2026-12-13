//! 「全选当前目录（含未加载分页）」：只按真实读回的完整列表写入选择。
//!
//! 目录仍在加载、目录不可读或读满上限时不改原选择；筛选、搜索、隐藏项设置或活动标签
//! 任一变化都中止本次读取。进度与取消句柄由调用方持有，这里只回报真实已加载量。

import { useCallback } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";

import { errorMessage } from "../../../lib/errors";
import { paneFilterActive } from "../../../lib/filesWorkspace/paneSearch";
import { samePath } from "../../../lib/filesWorkspace/pathUtils";
import {
  DirLoadAbortedError,
  DirLoadLimitError,
  SELECT_ALL_MAX_ENTRIES,
  getDirState,
  loadAllDir,
} from "../../../lib/filesWorkspace/dirCache";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import type { useUiStore } from "../../../store/useUiStore";

export interface SelectAllProgress {
  path: string;
  loaded: number;
  pages: number;
  cancelling: boolean;
}

type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

export interface SelectAllInDirOptions {
  abortRef: MutableRefObject<AbortController | null>;
  setProgress: Dispatch<SetStateAction<SelectAllProgress | null>>;
  showToast: ShowToast;
  t: UseLocaleResult["t"];
}

export function useSelectAllInDir({ abortRef, setProgress, showToast, t }: SelectAllInDirOptions) {
  const store = useFilesWorkspaceStore;

  return useCallback(
    async (paneId: string, tabId: string, dirPath: string, showHidden: boolean) => {
    if (!dirPath || abortRef.current) return;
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
    abortRef.current = controller;
    if (!cached.listing || cached.hasMore || cached.truncated || cached.loading || cached.error) {
      setProgress({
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
          setProgress((prev) =>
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
      if (abortRef.current === controller) abortRef.current = null;
      setProgress(null);
    }
    },
    [abortRef, setProgress, showToast, t, store],
  );
}
