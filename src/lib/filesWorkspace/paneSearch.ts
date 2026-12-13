//! 窗格内搜索的完整目录语义（2026-12-01 专项）。
//!
//! 职责边界：
//! - `dirCache` 只负责目录分页缓存，不做搜索；
//! - 本模块把窗格的「搜索词 + 筛选」映射为统一搜索选项，复用 `searchWorkspace`
//!   （基于 `fs_list_dir` 的分页遍历）覆盖**完整目录**，不新建搜索引擎；
//! - `FilePane` 只决定展示哪一份结果，过滤判据由 `matchesPaneEntry` 单点提供，
//!   避免「本地过滤」与「完整搜索」两套语义漂移。

import type { FsEntry } from "../bridge";
import { FileSearchSessionController } from "./fileSearchSession";
import { DEFAULT_SEARCH_OPTIONS, type SearchOptions } from "./workspaceSearch";

/**
 * 窗格完整搜索的结果上限：达到即标记 `truncated`，UI 必须显示「结果不完整」，
 * 禁止静默截断。与普通目录 100,000 条加载上限相互独立。
 */
export const PANE_SEARCH_MAX_RESULTS = 20_000;

const LARGE_FILE_BYTES = 50 * 1024 * 1024;
const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface PaneFilterInput {
  /** 窗格搜索框原文（可含首尾空白）。 */
  query: string;
  /** `FolderTab.filter` 原始值：all | large | recent | <category>。 */
  filter: string;
}

/** 搜索词或筛选生效：此时结果必须覆盖完整目录，而不只是已加载分页。 */
export function paneFilterActive(input: PaneFilterInput): boolean {
  return input.query.trim().length > 0 || (input.filter ?? "all") !== "all";
}

/**
 * 单条目过滤判据（本地过滤与完整搜索共用）：
 * 与 `FilePane` 既有语义一致——名称包含、类别相等、大文件按 ≥50MB、
 * 最近按 7 天内修改；文件夹参与名称/类别/时间筛选，不参与大小筛选。
 */
export function matchesPaneEntry(
  entry: FsEntry,
  input: PaneFilterInput,
  now = Date.now(),
): boolean {
  const query = input.query.trim().toLowerCase();
  if (query && !entry.name.toLowerCase().includes(query)) return false;
  const filter = input.filter ?? "all";
  if (filter === "all") return true;
  if (filter === "large") return entry.kind === "file" && (entry.size ?? 0) >= LARGE_FILE_BYTES;
  if (filter === "recent") return (entry.modifiedMs ?? 0) >= now - RECENT_WINDOW_MS;
  return entry.category === filter;
}

/** 窗格筛选 → 统一搜索选项（遍历条件；最终仍以 `matchesPaneEntry` 收口）。 */
export function buildPaneSearchOptions(input: PaneFilterInput, showHidden: boolean): SearchOptions {
  const filter = input.filter ?? "all";
  const isPreset = filter === "all" || filter === "large" || filter === "recent";
  return {
    ...DEFAULT_SEARCH_OPTIONS,
    query: input.query.trim(),
    // 预设筛选用后置判据精确收口；类别筛选直接下推给遍历器。
    category: isPreset ? null : filter,
    modifiedWithinDays: filter === "recent" ? 7 : null,
    minSize: filter === "large" ? LARGE_FILE_BYTES : null,
    includeHidden: showHidden,
    // 只搜索当前目录：不下钻子目录，与窗格标题「在本目录中搜索」一致。
    maxDepth: 0,
    maxDirs: 1,
    maxResults: PANE_SEARCH_MAX_RESULTS,
  };
}

export interface PaneSearchInput extends PaneFilterInput {
  path: string;
  showHidden: boolean;
  onProgress?: (progress: { scanned: number; hits: number }) => void;
}

export interface PaneSearchResult {
  entries: FsEntry[];
  scanned: number;
  hitCount: number;
  truncated: boolean;
  failedDirs: number;
  cancelled: boolean;
  /** 完整读取且未截断：结果即「整个目录确实没有匹配」的可信依据。 */
  complete: boolean;
}

/**
 * 搜索当前目录的**全部**条目。
 *
 * `searchWorkspace` 自身按后端 `nextOffset` 分页遍历，单页处理完即丢弃，
 * 不会把整个目录一次性堆进 React 主线程内存。
 *
 * 传入 `session` 时由它管理代次与取消：被更新请求取代时返回 `null`，
 * 调用方不得把旧代次结果写回 UI。
 */
export async function searchPaneDirectory(
  input: PaneSearchInput,
  session: FileSearchSessionController = new FileSearchSessionController(),
): Promise<PaneSearchResult | null> {
  const now = Date.now();
  const options = buildPaneSearchOptions(input, input.showHidden);
  const recent = input.filter === "recent";
  // 固定最近筛选的时间边界；分页耗时不能让同一次搜索逐页改变判据。
  const acceptEntry = (entry: FsEntry) => matchesPaneEntry(entry, input, now);
  const result = await session.start({
    sources: [{ paneId: "pane-search", label: input.path, path: input.path }],
    options: recent ? { ...options, modifiedWithinDays: null } : options,
    acceptEntry: recent || input.filter === "large" ? acceptEntry : undefined,
    onProgress: input.onProgress
      ? (progress) => input.onProgress?.({ scanned: progress.filesScanned, hits: progress.hits })
      : undefined,
  });
  if (!result) return null;
  const entries = result.hits
    .map((hit) => hit.entry)
    .filter(acceptEntry);
  return {
    entries,
    scanned: result.filesScanned,
    hitCount: entries.length,
    truncated: result.truncated,
    failedDirs: result.failedDirs,
    cancelled: result.cancelled,
    complete: result.complete,
  };
}
