//! 文件夹对比的类型与状态文案键：左右目标、复制选择、扫描摘要与行状态。

import type { CompareStatus } from "../../lib/filesWorkspace/folderCompare";

export interface CompareTarget {
  paneId: string;
  label: string;
  dir: string;
}

export interface CompareRequest {
  sourceDir: string;
  sourceLabel: string;
  targets: CompareTarget[];
}

export type CopySelection = { leftToRight: string[]; rightToLeft: string[]; sourceDir: string; targetDir: string; targetPaneId: string };
export type CopyPreview = { selection: CopySelection; seq: number; items: number; files: number; dirs: number; bytes: number };

export const STATUS_KEY = {
  leftOnly: "fw.compare.status.leftOnly",
  rightOnly: "fw.compare.status.rightOnly",
  caseConflict: "fw.compare.status.caseConflict",
  kindDiff: "fw.compare.status.kindDiff",
  sizeDiff: "fw.compare.status.sizeDiff",
  timeDiff: "fw.compare.status.timeDiff",
  metadataUnknown: "fw.compare.status.metadataUnknown",
  contentSame: "fw.compare.status.contentSame",
  contentDiff: "fw.compare.status.contentDiff",
  same: "fw.compare.status.same",
  dirUnchecked: "fw.compare.status.dirUnchecked",
  dirSame: "fw.compare.status.dirSame",
  dirDiff: "fw.compare.status.dirDiff",
  dirPartial: "fw.compare.status.dirPartial",
} as const satisfies Record<CompareStatus, string>;

/** 统计条的展示顺序：先差异、后相同，避免「相同」淹没差异。 */
export const COMPARE_STATUS_ORDER: CompareStatus[] = [
  "leftOnly",
  "rightOnly",
  "caseConflict",
  "kindDiff",
  "sizeDiff",
  "timeDiff",
  "metadataUnknown",
  "contentSame",
  "contentDiff",
  "same",
  "dirUnchecked",
  "dirSame",
  "dirDiff",
  "dirPartial",
];
