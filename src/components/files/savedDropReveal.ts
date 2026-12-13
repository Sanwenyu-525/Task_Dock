//! 新建文件回执的可见性揭示：把刚落地/拖入的条目滚到视口内。
//!
//! 只在调用方给出的回执发生变化时触发一次；找不到命中项不猜测位置。默认仅在目标行不可见
//! 时滚动，`centerSavedPath` 为真时即使已可见也尽量居中。

import { useEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";

import type { FsEntry } from "../../lib/bridge";
import type { FileGroupRows } from "../../lib/filesWorkspace/fileGroups";
import { basename } from "../../lib/filesWorkspace/pathUtils";
import { TOP_PAD } from "./listMetrics";

export interface SavedDropRevealOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  entries: FsEntry[];
  groupedRows?: FileGroupRows;
  columns: number;
  rowH: number;
  headOffset: number;
  viewMode: "list" | "grid";
  geometryReady: boolean;
  savedDropPaths?: readonly string[];
  savedDropHighlightPaths?: readonly string[];
  centerSavedPath?: boolean;
}

export interface SavedDropRevealResult {
  /** 需要高亮的回执项（未给 highlight 集合时退回 reveal 集合）。 */
  savedDropKeys: ReadonlySet<string>;
}

export function useSavedDropReveal({
  containerRef,
  entries,
  groupedRows,
  columns,
  rowH,
  headOffset,
  viewMode,
  geometryReady,
  savedDropPaths,
  savedDropHighlightPaths,
  centerSavedPath,
}: SavedDropRevealOptions): SavedDropRevealResult {
const dropRevealKeys = useMemo(() => new Set(savedDropPaths?.map(basename)), [savedDropPaths]);
const savedDropKeys = useMemo(
  () => savedDropHighlightPaths ? new Set(savedDropHighlightPaths.map(basename)) : dropRevealKeys,
  [savedDropHighlightPaths, dropRevealKeys],
);
const revealedDrop = useRef<readonly string[] | undefined>(undefined);
useEffect(() => {
  const el = containerRef.current;
  if (!el || !savedDropPaths || revealedDrop.current === savedDropPaths || (viewMode === "grid" && !geometryReady)) return;
  for (let index = 0; index < entries.length; index += 1) {
    if (!dropRevealKeys.has(entries[index].name)) continue;
    const row = groupedRows ? groupedRows.entryRows[index] : Math.floor(index / columns);
    if (row == null || row < 0) continue;
    const rowTop = groupedRows?.rows[row]?.top ?? row * rowH;
    const top = rowTop + TOP_PAD + headOffset;
    if (centerSavedPath || top < el.scrollTop + headOffset || top + rowH > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, rowTop + TOP_PAD - (el.clientHeight - headOffset - rowH) / 2);
    }
    revealedDrop.current = savedDropPaths;
    break;
  }
}, [savedDropPaths, dropRevealKeys, entries, groupedRows, columns, rowH, headOffset, viewMode, geometryReady, centerSavedPath]);

  return { savedDropKeys };
}
