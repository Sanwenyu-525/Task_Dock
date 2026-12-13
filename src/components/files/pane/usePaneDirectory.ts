import { useCallback, useEffect, useRef, useState } from "react";
import {
  ensureDir,
  getDirState,
  reloadIfChanged,
  refreshDir,
  subscribeDir,
  type DirState,
} from "../../../lib/filesWorkspace/dirCache";
import { invalidateThumbnailDir } from "../preview/thumbnails";
import { POLL_INTERVAL_MS } from "./paneTypes";

export type PaneRefreshNote = { kind: "updated" } | { kind: "error"; error: string } | null;

type UsePaneDirectoryArgs = {
  dirPath: string;
  showHidden: boolean;
  pageActive: boolean;
};

/**
 * 目录列表加载 / 订阅 / 轮询，以及本窗格的手动刷新编排。
 *
 * - 订阅按 `dirPath + showHidden` 建立，切换即重订阅，不保留旧目录状态。
 * - `refreshActiveDir` 是工具栏/右键/分页/错误重试的唯一入口，并发由 dirCache 合并，
 *   旧请求晚到由自增序号裁决；刷新期间保留旧列表，失败只在行内提示。
 * - 页面隐藏时跳过轮询（WebView 定时器不会自动停），重新可见时立即补一次。
 * - 页面重新激活（false→true）强制重列一次：目录 mtime 反映不到文件内容原地改写。
 */
export function usePaneDirectory({ dirPath, showHidden, pageActive }: UsePaneDirectoryArgs) {
  const [dirState, setDirState] = useState<DirState | null>(null);
  /** 手动刷新中（只表示本窗格当前目录，不影响其他窗格/标签）。 */
  const [refreshing, setRefreshing] = useState(false);
  /** 手动刷新成功后的缩略图显式失效代次（覆盖 mtime+size 未变的内容替换）。 */
  const [thumbEpoch, setThumbEpoch] = useState(0);
  /** 手动刷新收尾提示：成功短暂显示「已更新」，失败保留列表并给出可重试错误条。 */
  const [refreshNote, setRefreshNote] = useState<PaneRefreshNote>(null);
  const refreshSeqRef = useRef(0);
  const refreshNoteTimer = useRef<number | null>(null);
  const pageWasActiveRef = useRef(pageActive);

  useEffect(() => {
    if (!dirPath) {
      setDirState(null);
      return;
    }
    ensureDir(dirPath, showHidden);
    const unsub = subscribeDir(dirPath, showHidden, (state) => setDirState({ ...state }));
    setDirState({ ...getDirState(dirPath, showHidden) });
    return unsub;
  }, [dirPath, showHidden]);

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
    if (!pageActive || !dirPath) return;
    const timer = window.setInterval(() => {
      // 页面不可见（窗口最小化/隐藏/切到其他应用）时不轮询：WebView 的定时器
      // 不会因为不可见而停，多分栏叠加就是纯浪费的 IPC 与磁盘 metadata 探测。
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      reloadIfChanged(dirPath, showHidden);
    }, POLL_INTERVAL_MS);
    // 重新可见时立即补一次，避免等了半轮才更新。
    const onVisibility = () => {
      if (document.visibilityState === "visible") reloadIfChanged(dirPath, showHidden);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pageActive, dirPath, showHidden]);

  useEffect(() => {
    const wasActive = pageWasActiveRef.current;
    pageWasActiveRef.current = pageActive;
    if (!pageActive || wasActive || !dirPath) return;
    void refreshDir(dirPath, showHidden, true);
  }, [pageActive, dirPath, showHidden]);

  return { dirState, refreshing, refreshNote, thumbEpoch, refreshActiveDir };
}
