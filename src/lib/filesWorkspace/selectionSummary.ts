//! 选择统计纯函数：只汇总已知大小，未知大小单独计数，绝不按 0 混入总大小。
//! 目录只计数、不递归读取子项；是否把目录大小计入由 UI 明确说明。

import type { FsEntry } from "../bridge";
import type { SelectionMetadata } from "./contracts";

export function summarizeSelection(entries: readonly FsEntry[]): SelectionMetadata {
  let files = 0;
  let dirs = 0;
  let totalBytes = 0;
  let unknownSizeCount = 0;
  const byCategory: Record<string, number> = {};

  for (const entry of entries) {
    byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1;
    if (entry.kind === "dir") {
      dirs += 1;
      continue;
    }
    files += 1;
    if (entry.size === null || !Number.isFinite(entry.size) || entry.size < 0) {
      unknownSizeCount += 1;
    } else {
      totalBytes += entry.size;
    }
  }

  return {
    count: entries.length,
    files,
    dirs,
    totalBytes,
    unknownSizeCount,
    byCategory,
  };
}
