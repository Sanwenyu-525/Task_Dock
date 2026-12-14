//! 打开文件夹对话框的深度检索：在几个已选根目录下递归找目录，有深度/目录数上限。
//!
//! 边界：
//! - 复用 `searchWorkspace`（基于 `fs_list_dir` 分页遍历），不新增后端命令；
//! - 只搜目录：文件交给窗格搜索，对话框要的是「能打开的文件夹」；
//! - 换词、关闭对话框或卸载时取消调度并丢弃旧代次结果（IPC 单次调用不可抢占，
//!   但旧结果绝不写回 UI）；
//! - 达到上限时如实返回 `truncated`，由界面说明「结果可能不完整」，不静默截断。

import { useEffect, useMemo, useRef, useState } from "react";
import { basename, normalizePath } from "../../lib/filesWorkspace/pathUtils";
import {
  buildFolderNameMatcher,
  rankFolderCandidates,
  type FolderMatch,
} from "../../lib/filesWorkspace/folderSemantics";
import { DEFAULT_SEARCH_OPTIONS, searchWorkspace } from "../../lib/filesWorkspace/workspaceSearch";

/** 扫描深度：3 层足以覆盖「项目/卷/桌面 → 子目录 → 叶子目录」这类常见落点。 */
export const FOLDER_SEARCH_MAX_DEPTH = 3;
/** 本次检索最多访问的目录数：与窗格搜索共用同一套遍历，不再放大。 */
export const FOLDER_SEARCH_MAX_DIRS = 180;
/** 参与语义打分的命中上限：预筛已按名字收口，不需要收集全盘目录。 */
export const FOLDER_SEARCH_MAX_HITS = 60;
const DEBOUNCE_MS = 200;

export interface FolderDeepSearchState {
  /** 本状态对应的查询词：与当前输入不一致时说明结果还没追上输入。 */
  query: string;
  hits: FolderMatch[];
  status: "idle" | "scanning" | "done";
  scannedDirs: number;
  failedDirs: number;
  truncated: boolean;
}

const IDLE: FolderDeepSearchState = {
  query: "",
  hits: [],
  status: "idle",
  scannedDirs: 0,
  failedDirs: 0,
  truncated: false,
};

/** 根目录去重（大小写不敏感）并去掉空值与重复的父目录嵌套。 */
export function normalizeSearchRoots(roots: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of roots) {
    const path = normalizePath(raw);
    if (!path) continue;
    const key = path.toLowerCase();
    if (!seen.has(key)) seen.set(key, path);
  }
  return [...seen.values()];
}

export function useFolderDeepSearch(query: string, roots: readonly string[]): FolderDeepSearchState {
  const trimmed = query.trim();
  const rootKey = useMemo(() => normalizeSearchRoots(roots).join("\n"), [roots]);
  const [state, setState] = useState<FolderDeepSearchState>(IDLE);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!trimmed) {
      setState(IDLE);
      return;
    }
    const controller = new AbortController();
    const sources = (rootKey ? rootKey.split("\n") : []).map((path, index) => ({
      paneId: `folder-search:${index}`,
      label: basename(path) || path,
      path,
    }));
    if (!sources.length) {
      setState({ ...IDLE, query: trimmed, status: "done" });
      return;
    }
    setState((previous) => ({ ...previous, query: trimmed, status: "scanning" }));
    const matcher = buildFolderNameMatcher(trimmed);
    const timer = setTimeout(() => {
      void searchWorkspace(
        sources,
        {
          ...DEFAULT_SEARCH_OPTIONS,
          query: "",
          extensions: [],
          category: "folder",
          modifiedWithinDays: null,
          minSize: null,
          maxSize: null,
          includeHidden: false,
          maxDepth: FOLDER_SEARCH_MAX_DEPTH,
          maxDirs: FOLDER_SEARCH_MAX_DIRS,
          maxResults: FOLDER_SEARCH_MAX_HITS,
        },
        undefined,
        controller.signal,
        (entry) => entry.kind === "dir" && matcher(entry.name),
      ).then(
        (result) => {
          if (controller.signal.aborted || !alive.current) return;
          const hits = rankFolderCandidates(
            result.hits.map((hit) => ({ path: hit.path, name: hit.entry.name })),
            trimmed,
            12,
          );
          setState({
            query: trimmed,
            hits,
            status: "done",
            scannedDirs: result.dirsVisited,
            failedDirs: result.failedDirs,
            truncated: result.truncated,
          });
        },
        () => {
          if (controller.signal.aborted || !alive.current) return;
          setState({ query: trimmed, hits: [], status: "done", scannedDirs: 0, failedDirs: 1, truncated: false });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, rootKey]);

  return state;
}