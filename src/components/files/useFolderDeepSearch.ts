//! 打开文件夹对话框的深度检索：在几个已选根目录下递归找目录，有深度/目录数/时间上限。
//!
//! 边界：
//! - 复用 `searchWorkspace`（基于 `fs_list_dir` 分页遍历），不新增后端命令；
//! - 只搜目录：文件交给窗格搜索，对话框要的是「能打开的文件夹」；
//! - 换词、关闭对话框或卸载时取消调度并丢弃旧代次结果（IPC 单次调用不可抢占，
//!   但旧结果绝不写回 UI）；
//! - 达到目录/命中上限或时间预算时如实返回 `truncated`，由界面说明「结果可能不完整」，
//!   不静默截断；
//! - 遍历本身由 `scanFolders` 承担（不依赖 React），对话框与验收脚本走同一条路径。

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
/**
 * 扫描时间预算：真实磁盘上「桌面 / 项目根」可能挂在 OneDrive 或超大盘上，
 * 列一个目录就要几百毫秒；到点收工，把已找到的命中按「可能不完整」返回，
 * 不让对话框在后台无期限扫描。
 */
export const FOLDER_SEARCH_DEADLINE_MS = 6000;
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

/** 根目录去重（大小写不敏感）并去掉空值。 */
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

export interface FolderScanOptions {
  /** 外部取消（换词/卸载）；中止后结果仍会返回，由调用方决定是否采用。 */
  signal?: AbortSignal;
  /** 时间预算，默认 `FOLDER_SEARCH_DEADLINE_MS`；测试可注入更短的值。 */
  deadlineMs?: number;
}

/**
 * 真正跑一次目录检索：深度扫描 + 语义排序。到点中止时把已读到的命中照常返回，
 * 并把 `truncated` 置为真（界面据此提示「结果可能不完整」）。
 */
export async function scanFolders(
  query: string,
  roots: readonly string[],
  options: FolderScanOptions = {},
): Promise<FolderDeepSearchState> {
  const trimmed = query.trim();
  const normalizedRoots = normalizeSearchRoots(roots);
  if (!trimmed) return IDLE;
  if (!normalizedRoots.length) return { ...IDLE, query: trimmed, status: "done" };

  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", forwardAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), options.deadlineMs ?? FOLDER_SEARCH_DEADLINE_MS);

  try {
    const matcher = buildFolderNameMatcher(trimmed);
    const result = await searchWorkspace(
      normalizedRoots.map((path, index) => ({
        paneId: `folder-search:${index}`,
        label: basename(path) || path,
        path,
      })),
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
    );
    const hits = rankFolderCandidates(
      result.hits.map((hit) => ({ path: hit.path, name: hit.entry.name })),
      trimmed,
      12,
    );
    return {
      query: trimmed,
      hits,
      status: "done",
      scannedDirs: result.dirsVisited,
      failedDirs: result.failedDirs,
      // 外部取消也走同一条返回路径：调用方按代次决定是否采用。
      truncated: result.truncated || result.cancelled,
    };
  } catch {
    return { query: trimmed, hits: [], status: "done", scannedDirs: 0, failedDirs: 1, truncated: false };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", forwardAbort);
  }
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
    setState((previous) => ({ ...previous, query: trimmed, status: "scanning" }));
    const timer = setTimeout(() => {
      void scanFolders(trimmed, rootKey ? rootKey.split("\n") : [], { signal: controller.signal }).then(
        (next) => {
          // 换词或卸载后到的结果直接丢弃（时间预算到点属内部中止，外部 signal 仍为未中止）。
          if (!alive.current || controller.signal.aborted) return;
          setState(next);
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