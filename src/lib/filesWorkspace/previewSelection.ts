//! 选择 → 右侧预览目标的纯函数（不读文件、不写 Store）。
//!
//! 权威来源仍是 `useFilesWorkspaceStore.selection`：这里只把「当前窗格选中的
//! 路径」映射成预览目标。多选 / 无选择返回 `null`（由检查器显示统计或空态），
//! 不对第一个文件做隐式预览。

import type { FsEntry } from "../bridge";
import { joinPath, normalizePath, samePath } from "./pathUtils";
import { revisionOf, type PreviewRevision } from "./previewRevision";
import { summarizeSelection } from "./selectionSummary";

export interface FilePreviewTarget {
  paneId: string;
  path: string;
  dir: string;
  name: string;
  size: number | null;
  /** 选中文件在目录列表中的版本标识：外部改写后 size / mtime 变化即触发重新读取。 */
  revision: PreviewRevision;
  entry: FsEntry;
}

export interface PreviewSelectionSummary {
  /** 选中项总数（含被筛选隐藏的项，这是用户真实选择）。 */
  count: number;
  files: number;
  dirs: number;
  /** 可见选中项中**已知**文件大小合计；未知大小不按 0 计入。 */
  bytes: number;
  /** 可见选中项中大小未知的文件数；>0 时 `bytes` 不是完整合计。 */
  unknownSizeCount: number;
  /** 单选文件夹时给出身份信息（不递归统计子目录内容）。 */
  folder: { path: string; name: string; entry: FsEntry } | null;
}

export interface PreviewSelectionSnapshot {
  paneId: string;
  dir: string;
  target: FilePreviewTarget | null;
  summary: PreviewSelectionSummary;
  /**
   * 来源窗格**当次**可见文件的有序列表（排序/过滤/隐藏文件设置已生效，目录也在内，
   * 由预览容器统一排除）。右侧面板据此生成与窗格完全一致的快速预览导航快照，
   * 不再从目录缓存另拼一份。只读引用，调用方不得原地修改。
   */
  entries: readonly FsEntry[];
}

const EMPTY_SUMMARY: PreviewSelectionSummary = {
  count: 0,
  files: 0,
  dirs: 0,
  bytes: 0,
  unknownSizeCount: 0,
  folder: null,
};

/**
 * 单选文件 → 预览目标；多选、无选择、选中的是文件夹、或选中项已被筛选隐藏
 * 时返回 `null`。路径比较走 `samePath`（Windows 大小写不敏感）。
 */
export function resolvePreviewSelection(
  selectedPaths: readonly string[],
  visibleEntries: readonly FsEntry[],
  paneId: string,
  dirPath: string,
): FilePreviewTarget | null {
  if (selectedPaths.length !== 1) return null;
  const wanted = selectedPaths[0];
  const entry = visibleEntries.find(
    (candidate) => candidate.kind !== "dir" && samePath(joinPath(dirPath, candidate.name), wanted),
  );
  if (!entry) return null;
  const path = joinPath(dirPath, entry.name);
  return {
    paneId,
    path,
    dir: dirPath,
    name: entry.name,
    size: entry.size,
    revision: revisionOf(path, entry),
    entry,
  };
}

/** 选择统计：多选摘要与「单选文件夹」身份都从这里取。 */
export function summarizePreviewSelection(
  selectedPaths: readonly string[],
  visibleEntries: readonly FsEntry[],
  dirPath: string,
): PreviewSelectionSummary {
  if (selectedPaths.length === 0) return EMPTY_SUMMARY;
  let folder: PreviewSelectionSummary["folder"] = null;
  const matched: FsEntry[] = [];

  const pathKeys = selectedPaths.map((path) => normalizePath(path).toLowerCase());
  const pending = new Set(pathKeys);
  const byPath = new Map<string, FsEntry>();
  for (const entry of visibleEntries) {
    const key = normalizePath(joinPath(dirPath, entry.name)).toLowerCase();
    if (!pending.delete(key)) continue;
    byPath.set(key, entry);
    if (pending.size === 0) break;
  }

  for (const [index, path] of selectedPaths.entries()) {
    const entry = byPath.get(pathKeys[index]);
    if (!entry) continue;
    matched.push(entry);
    if (entry.kind === "dir" && selectedPaths.length === 1) {
      folder = { path, name: entry.name, entry };
    }
  }

  const metadata = summarizeSelection(matched);
  return {
    count: selectedPaths.length,
    files: metadata.files,
    dirs: metadata.dirs,
    bytes: metadata.totalBytes,
    unknownSizeCount: metadata.unknownSizeCount,
    folder,
  };
}

/** 一次选择变化的完整快照（FilePane → FilesWorkspacePanel）。 */
export function buildPreviewSelection(
  selectedPaths: readonly string[],
  visibleEntries: readonly FsEntry[],
  paneId: string,
  dirPath: string,
): PreviewSelectionSnapshot {
  return {
    paneId,
    dir: dirPath,
    target: resolvePreviewSelection(selectedPaths, visibleEntries, paneId, dirPath),
    summary: summarizePreviewSelection(selectedPaths, visibleEntries, dirPath),
    entries: visibleEntries,
  };
}

export function emptyPreviewSelection(paneId: string, dir: string): PreviewSelectionSnapshot {
  return { paneId, dir, target: null, summary: EMPTY_SUMMARY, entries: [] };
}
