//! 多目录联合搜索与重复文件查找：只在用户明确选择的窗格目录内扫描，
//! 有深度/数量上限，可中途停止（前端停止调度；IPC 单次目录不可抢占）。

import { fsHashFiles, type FsEntry } from "../bridge";
import { readDirPage } from "./dirCache";
import { joinPath } from "./pathUtils";
import type {
  SearchHit,
  SearchOptions,
  SearchProgress,
  SearchResult,
  SearchSource,
} from "./contracts";

// 类型事实源在 contracts.ts（bridge 不能再反向依赖本模块，否则形成静态环）；
// 这里保留 re-export，既有调用方无需改 import。
export type { SearchHit, SearchOptions, SearchProgress, SearchResult, SearchSource };

export const DEFAULT_SEARCH_OPTIONS: SearchOptions = {
  query: "",
  extensions: [],
  category: null,
  modifiedWithinDays: null,
  minSize: null,
  maxSize: null,
  includeHidden: false,
  maxDepth: 2,
  maxResults: 500,
  maxDirs: 200,
};

function matchesHit(entry: FsEntry, options: SearchOptions): boolean {
  if (!options.includeHidden && entry.hidden) return false;
  const sizeMatches = (size: number | null): boolean => {
    if (size === null) return true;
    if (options.minSize != null && size < options.minSize) return false;
    if (options.maxSize != null && size > options.maxSize) return false;
    return true;
  };
  // 与窗格本地筛选保持同一折叠规则，不受系统区域设置影响。
  if (options.query && !entry.name.toLowerCase().includes(options.query.toLowerCase())) return false;
  if (entry.kind !== "file" && entry.kind !== "link") {
    // 文件夹是联合搜索的一等结果：名称、分类、修改时间都参与筛选。
    // 文件夹没有扩展名，扩展名筛选只对文件生效，不能因此把文件夹排除。
    if (options.category && options.category !== "folder") return false;
    if (options.extensions.length) return false;
    if (options.modifiedWithinDays !== null) {
      const cutoff = Date.now() - options.modifiedWithinDays * 24 * 60 * 60 * 1000;
      if ((entry.modifiedMs ?? 0) < cutoff) return false;
    }
    // 文件夹大小未知（目录不递归统计），不参与大小过滤。
    return true;
  }
  if (options.category && entry.category !== options.category) return false;
  if (options.extensions.length && !options.extensions.includes(entry.ext.toLowerCase())) return false;
  if (options.modifiedWithinDays !== null) {
    const cutoff = Date.now() - options.modifiedWithinDays * 24 * 60 * 60 * 1000;
    if ((entry.modifiedMs ?? 0) < cutoff) return false;
  }
  return sizeMatches(entry.size);
}

/** 递归搜索选定目录；目录/结果达到上限即停止，并在结果中标记 truncated。 */
export async function searchWorkspace(
  sources: SearchSource[],
  options: SearchOptions,
  onProgress?: (progress: SearchProgress) => void,
  signal?: AbortSignal,
  acceptEntry?: (entry: FsEntry) => boolean,
): Promise<SearchResult> {
  const queue: Array<{ dir: string; depth: number; pane: SearchSource }> = sources.map((pane) => ({
    dir: pane.path,
    depth: 0,
    pane,
  }));
  const hits: SearchHit[] = [];
  /** 已入结果的完整路径：重叠根/重复翻页不产生同路径重复命中。 */
  const seenPaths = new Set<string>();
  let dirsVisited = 0;
  let filesScanned = 0;
  let failedDirs = 0;
  let truncated = false;
  let cancelled = false;
  /** 分页停滞：hasMore=true 但 nextOffset 未推进，属真实不完整，不重复请求同一页。 */
  let stalled = false;

  while (queue.length) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    if (dirsVisited >= options.maxDirs || hits.length >= options.maxResults) {
      truncated = true;
      break;
    }
    const item = queue.shift()!;
    dirsVisited += 1;
    let readFailed = false;
    try {
      // 目录内按后端 nextOffset 契约续拉分页：offset 取上一页 nextOffset（绝对磁盘序），
      // 只在本次目录读取内检查精确名称；其他选中来源可合法返回相同路径。
      const seenNames = new Set<string>();
      let offset = 0;
      for (;;) {
        if (signal?.aborted) {
          cancelled = true;
          break;
        }
        const listing = await readDirPage(item.dir, options.includeHidden ?? false, offset);
        if (signal?.aborted) {
          cancelled = true;
          break;
        }
        // 漏读不等于达到扫描上限：仍处理本页和后续页，最终按目录报告不完整。
        readFailed ||= (listing.skippedUnreadable ?? 0) > 0;
        let overlapping = false;
        for (const [index, entry] of listing.entries.entries()) {
          filesScanned += 1;
          if (seenNames.has(entry.name)) {
            overlapping = true;
            readFailed = true;
            continue;
          }
          seenNames.add(entry.name);
          const path = joinPath(item.dir, entry.name);
          if (entry.kind === "dir" && item.depth < options.maxDepth) {
            queue.push({ dir: path, depth: item.depth + 1, pane: item.pane });
          }
          if (matchesHit(entry, options) && (acceptEntry?.(entry) ?? true)) {
            if (!seenPaths.has(path)) {
              seenPaths.add(path);
              hits.push({ paneId: item.pane.paneId, paneLabel: item.pane.label, dirPath: item.dir, entry, path });
            }
            if (hits.length >= options.maxResults) {
              // 恰好读完最后一页和最后一个目录，不算截断；不为验证上限额外读取目录。
              truncated = index + 1 < listing.entries.length || listing.hasMore || queue.length > 0;
              break;
            }
          }
        }
        if (cancelled || truncated || overlapping) break;
        // 停滞保护：还有更多但偏移未推进 → 保留本页条目，停止本目录翻页，标记不完整。
        if (listing.hasMore && listing.nextOffset <= offset) {
          stalled = true;
          break;
        }
        if (!listing.hasMore) break;
        offset = listing.nextOffset;
      }
    } catch {
      readFailed = true;
    }
    if (readFailed) failedDirs += 1;
    onProgress?.({ dirsVisited, filesScanned, hits: hits.length, currentDir: item.dir });
    if (hits.length >= options.maxResults) break;
  }

  const complete = !truncated && !cancelled && failedDirs === 0 && !stalled;
  return { hits, dirsVisited, filesScanned, truncated: truncated || stalled, failedDirs, cancelled, complete };
}

export interface DuplicateFile {
  path: string;
  dirPath: string;
  paneId: string;
  paneLabel: string;
  name: string;
  size: number;
}

export interface DuplicateGroup {
  size: number;
  files: DuplicateFile[];
  /** 未做哈希时为 null；哈希确认后只有同哈希文件。 */
  hash: string | null;
}

/** 收集文件（不跟随符号链接），用于重复查找；目录同样受上限约束。 */
export async function collectWorkspaceFiles(
  sources: SearchSource[],
  maxDepth: number,
  onProgress?: (progress: SearchProgress) => void,
  signal?: AbortSignal,
  maxDirs = 200,
): Promise<{ files: DuplicateFile[]; truncated: boolean; failedDirs?: number; cancelled: boolean; complete: boolean }> {
  const result = await searchWorkspace(
    sources,
    { ...DEFAULT_SEARCH_OPTIONS, query: "", extensions: [], category: null, modifiedWithinDays: null, maxDepth, maxResults: 8000, maxDirs },
    onProgress,
    signal,
    (entry) => entry.kind === "file" && entry.size !== null,
  );
  const files = result.hits
    .filter((hit) => hit.entry.kind === "file" && hit.entry.size !== null)
    .map((hit) => ({
      path: hit.path,
      dirPath: hit.dirPath,
      paneId: hit.paneId,
      paneLabel: hit.paneLabel,
      name: hit.entry.name,
      size: hit.entry.size ?? 0,
    }));
  return { files, truncated: result.truncated, failedDirs: result.failedDirs, cancelled: result.cancelled, complete: result.complete };
}

/** 按大小预筛：零字节文件也可成为候选；同大小至少 2 个文件才进入哈希确认。 */
export function sizeGroups(files: DuplicateFile[]): DuplicateGroup[] {
  const bySize = new Map<number, DuplicateFile[]>();
  for (const file of files) {
    if (file.size < 0 || !Number.isFinite(file.size)) continue;
    const group = bySize.get(file.size) ?? [];
    group.push(file);
    bySize.set(file.size, group);
  }
  return [...bySize.entries()]
    .filter(([, group]) => group.length >= 2)
    .map(([size, group]) => ({ size, files: group.sort((a, b) => a.path.localeCompare(b.path)), hash: null }))
    .sort((a, b) => b.size - a.size);
}

/** 对大小候选组做 SHA-256 确认；同组内按哈希再聚合，只保留真正重复的组。 */
export async function hashDuplicateGroups(
  groups: DuplicateGroup[],
  signal?: AbortSignal,
): Promise<{ groups: DuplicateGroup[]; totalGroups: number }> {
  const out: DuplicateGroup[] = [];
  const candidates = groups.flatMap((group) => group.files);
  const byPath = new Map<string, string | null>();
  for (let index = 0; index < candidates.length; index += 100) {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    const chunk = candidates.slice(index, index + 100);
    const entries = await fsHashFiles(chunk.map((file) => file.path));
    for (const entry of entries) byPath.set(entry.path, entry.hash ?? null);
  }
  for (const group of groups) {
    const byHash = new Map<string, DuplicateFile[]>();
    for (const file of group.files) {
      const hash = byPath.get(file.path);
      if (!hash) continue;
      const bucket = byHash.get(hash) ?? [];
      bucket.push(file);
      byHash.set(hash, bucket);
    }
    for (const [hash, files] of byHash) {
      if (files.length >= 2) out.push({ size: group.size, files, hash });
    }
  }
  return { groups: out.sort((a, b) => b.size - a.size).slice(0, 300), totalGroups: out.length };
}

export function parseExtensions(raw: string): string[] {
  return [...new Set(
    raw
      .split(/[\s,;]+/)
      .map((item) => item.trim().replace(/^\./, "").toLowerCase())
      .filter(Boolean),
  )].slice(0, 20);
}
