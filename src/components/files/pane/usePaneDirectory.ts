import { useCallback, useEffect, useRef, useState } from "react";
import {
  getDirState,
  refreshDir,
  type DirState,
} from "../../../lib/filesWorkspace/dirCache";
import { invalidateThumbnailDir } from "../preview/thumbnails";
import { useDirListing } from "../browse/useDirListing";

export type PaneRefreshNote = { kind: "updated" } | { kind: "error"; error: string } | null;

type UsePaneDirectoryArgs = {
  dirPath: string;
  showHidden: boolean;
  pageActive: boolean;
};

/**
 * 目录列表加载 / 订阅 / 实时兜底，以及本窗格的手动刷新编排。
 *
 * - 目录态镜像、订阅、轮询与可见性 / 焦点兜底全部收敛到共享内核 `useDirListing`；
 * - `refreshActiveDir` 是工具栏/右键/分页/错误重试的唯一入口，并发由 dirCache 合并，
 *   旧请求晚到由自增序号裁决；刷新期间保留旧列表，失败只在行内提示；
 * - 页面重新激活（false→true）强制重列一次：目录 mtime 反映不到文件内容原地改写。
 */
export function usePaneDirectory({ dirPath, showHidden, pageActive }: UsePaneDirectoryArgs) {
  const listing = useDirListing({
    path: dirPath || null,
    showHidden,
    active: pageActive,
  });
  const dirState = listing.state;

  /** 手动刷新中（只表示本窗格当前目录，不影响其他窗格/标签）。 */
  const [refreshing, setRefreshing] = useState(false);
  /** 手动刷新成功后的缩略图显式失效代次（覆盖 mtime+size 未变的内容替换）。 */
  const [thumbEpoch, setThumbEpoch] = useState(0);
  /** 手动刷新收尾提示：成功短暂显示「已更新」，失败保留列表并给出可重试错误条。 */
  const [refreshNote, setRefreshNote] = useState<PaneRefreshNote>(null);
  const refreshSeqRef = useRef(0);
  const refreshNoteTimer = useRef<number | null>(null);
  const pageWasActiveRef = useRef(pageActive);

  const refreshActiveDir = useCallback(async (): Promise<void> => {
    if (!dirPath) return;
    const seq = ++refreshSeqRef.current;
    if (refreshNoteTimer.current !== null) {
      window.clearTimeout(refreshNoteTimer.current);
      refreshNoteTimer.current = null;
    }
    setRefreshing(true);
    setRefreshNote(null);
    const targetPath = dirPath;
    const targetHidden = showHidden;
    // 非 force：同一目录并发刷新合并为同一个 Promise（连续点击 / 工具栏与右键同时触发）。
    const ok = await refreshDir(targetPath, targetHidden);
    // 切换目录 / 关闭标签 / 又点了一次刷新：旧结果不再驱动 UI。
    if (seq !== refreshSeqRef.current) return;
    setRefreshing(false);
    if (ok) {
      // 手动刷新是用户显式要求「以磁盘为准」：即使 mtime+size 未变也重解码缩略图。
      invalidateThumbnailDir(targetPath);
      setThumbEpoch((value) => value + 1);
      setRefreshNote({ kind: "updated" });
      refreshNoteTimer.current = window.setTimeout(() => {
        refreshNoteTimer.current = null;
        setRefreshNote((current) => (current?.kind === "updated" ? null : current));
      }, 2200);
      return;
    }
    const message = getDirState(targetPath, targetHidden).error;
    if (message) setRefreshNote({ kind: "error", error: message });
  }, [dirPath, showHidden]);

  // 目录切换 / 卸载：作废在途刷新的 UI 回调，清理提示定时器（不影响其他窗格）。
  useEffect(() => {
    return () => {
      refreshSeqRef.current += 1;
      if (refreshNoteTimer.current !== null) {
        window.clearTimeout(refreshNoteTimer.current);
        refreshNoteTimer.current = null;
      }
      setRefreshing(false);
      setRefreshNote(null);
    };
  }, [dirPath, showHidden]);

  useEffect(() => {
    const wasActive = pageWasActiveRef.current;
    pageWasActiveRef.current = pageActive;
    if (!pageActive || wasActive || !dirPath) return;
    void refreshDir(dirPath, showHidden, true);
  }, [pageActive, dirPath, showHidden]);

  return { dirState, refreshing, refreshNote, thumbEpoch, refreshActiveDir };
}

export type { DirState };
