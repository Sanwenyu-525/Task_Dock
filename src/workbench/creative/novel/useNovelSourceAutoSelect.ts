//! 首次拿到来源根完整列表时预选正文候选；每个来源根只执行一次，不覆盖用户后续选择。

import { useEffect, useRef } from "react";

import type { NovelSourceFile, NovelSourceMaterialKind, NovelSourceParseStatus } from "../../../lib/contracts/models/novel-sources";
import { MAX_SELECTED_SOURCE_FILES } from "./useNovelSourceFileSelection";

interface Params {
  open: boolean;
  archived: boolean;
  projectId: string;
  activeRootId: string | null;
  loadingFiles: boolean;
  changingFiles: boolean;
  statusFilter: NovelSourceParseStatus | "";
  kindFilter: NovelSourceMaterialKind | "";
  debouncedQuery: string;
  files: NovelSourceFile[];
  selectChapterCandidates: (files: NovelSourceFile[]) => { truncated: boolean };
  onNotice: (tone: "info", message: string) => void;
}

export function useNovelSourceAutoSelect({
  open,
  archived,
  projectId,
  activeRootId,
  loadingFiles,
  changingFiles,
  statusFilter,
  kindFilter,
  debouncedQuery,
  files,
  selectChapterCandidates,
  onNotice,
}: Params) {
  const autoSelectKey = useRef("");
  useEffect(() => {
    if (!open || archived || !activeRootId || loadingFiles || changingFiles || statusFilter || kindFilter ||
      debouncedQuery || files.length === 0) return;
    const key = JSON.stringify([projectId, activeRootId]);
    if (autoSelectKey.current === key) return;
    autoSelectKey.current = key;
    const outcome = selectChapterCandidates(files);
    if (outcome.truncated) {
      onNotice("info", `已默认勾选前 ${MAX_SELECTED_SOURCE_FILES} 个正文候选，其余请筛选后手动选择。`);
    }
    // 每个来源根首次拿到文件列表时只自动预选一次；后续扫描或筛选不覆盖用户选择。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, archived, activeRootId, loadingFiles, changingFiles, statusFilter, kindFilter, debouncedQuery, files]);
}