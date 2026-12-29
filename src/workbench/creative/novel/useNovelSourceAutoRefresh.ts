//! 自动扫描完成后的列表刷新编排：预览或导入计划打开时暂缓，关闭后再统一刷新。
//! 自动扫描保持安静，不经过手动扫描的全局提示回调。

import { useCallback, useEffect, useRef } from "react";

import type { NovelSourceScanRun } from "../../../lib/contracts/models/novel-sources";

interface Options {
  open: boolean;
  blocked: boolean;
  loadRoots: () => Promise<void>;
  loadFiles: () => Promise<void>;
  loadConflicts: () => Promise<void>;
}

export function useNovelSourceAutoRefresh({
  open,
  blocked,
  loadRoots,
  loadFiles,
  loadConflicts,
}: Options) {
  const pending = useRef(false);
  const state = useRef({ open, blocked });
  state.current = { open, blocked };

  const onAutoSettled = useCallback((_scan: NovelSourceScanRun) => {
    void loadRoots();
    if (!state.current.open) return;
    if (state.current.blocked) {
      pending.current = true;
      return;
    }
    void loadFiles();
    void loadConflicts();
  }, [loadConflicts, loadFiles, loadRoots]);

  useEffect(() => {
    if (!open) {
      pending.current = false;
      return;
    }
    if (blocked || !pending.current) return;
    pending.current = false;
    void loadFiles();
    void loadConflicts();
  }, [blocked, loadConflicts, loadFiles, open]);

  return onAutoSettled;
}