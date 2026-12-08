//! 正文不可变快照、当前章节版本与行级差异的纯契约。

export const REVISION_SOURCES = ["manual", "milestone"] as const;
export type RevisionSource = (typeof REVISION_SOURCES)[number];

export const REVISION_SOURCE_LABELS: Record<string, string> = {
  manual: "手动快照",
  milestone: "里程碑快照",
  pre_restore: "恢复前自动快照",
  export: "导出快照",
};

export interface NovelManuscriptRevision {
  revision?: number;
  id: string;
  projectId: string;
  chapterId: string;
  revisionNo: number;
  wordCount: number;
  charCount: number;
  contentSha256: string;
  source: string;
  note: string;
  createdBy: string;
  createdAt: string;
  matchesCurrent: boolean;
}

export interface NovelRevisionChapterInfo {
  revision?: number;
  historyRevision?: number;
  id: string;
  title: string;
  wordCount: number;
  charCount: number;
  contentSha256: string;
  updatedAt: string;
  revisionCount: number;
}

export interface NovelManuscriptRevisionList {
  chapter: NovelRevisionChapterInfo;
  revisions: NovelManuscriptRevision[];
}

export interface NovelManuscriptRevisionDetail extends NovelManuscriptRevision {
  content: string;
}

export interface NovelManuscriptRevisionDraft {
  source: RevisionSource;
  note: string;
}

export interface NovelRevisionDiffEndpoint {
  revisionId: string | null;
  revisionNo: number | null;
  label: string;
  wordCount: number;
  charCount: number;
  contentSha256: string;
}

export interface NovelRevisionDiffStats {
  equal: number;
  added: number;
  removed: number;
  changed: number;
}

export type RevisionDiffLineKind = "equal" | "added" | "removed" | "changed";

export interface NovelRevisionDiffLine {
  kind: RevisionDiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  oldText: string;
  newText: string;
}

export interface NovelRevisionDiff {
  from: NovelRevisionDiffEndpoint;
  to: NovelRevisionDiffEndpoint;
  stats: NovelRevisionDiffStats;
  lines: NovelRevisionDiffLine[];
}

export interface NovelRevisionRestoreResult {
  revision?: number;
  historyRevision?: number;
  preRestoreRevisionId: string;
  restoredFromRevisionId: string;
  restoredFromRevisionNo: number;
  chapter: {
    id: string;
    title: string;
    wordCount: number;
    [key: string]: unknown;
  };
}

export interface ManuscriptExportBinding {
  id: string;
  fileName: string;
  createdAt: string;
  chapterId: string;
  chapterTitle: string;
  revisionNo: number;
  contentSha256: string;
}

export interface ManuscriptBetaReadBinding {
  id: string;
  roundId: string;
  exportId: string;
  reader: string;
  title: string;
  chapterId: string | null;
  chapterTitle: string;
  issueId: string | null;
  blocksDelete: boolean;
}

export function revisionSourceLabel(source: string): string {
  return REVISION_SOURCE_LABELS[source] ?? source;
}

export function revisionLabel(revision: NovelManuscriptRevision): string {
  return `第 ${revision.revisionNo} 版 · ${revisionSourceLabel(revision.source)}`;
}

/** diff 统计文案：0 行变化时明确写「内容一致」，不假装有修改。 */
export function diffStatsText(stats: NovelRevisionDiffStats): string {
  if (stats.added + stats.removed + stats.changed === 0) return "内容一致";
  const parts = [
    `新增 ${stats.added}`,
    `删除 ${stats.removed}`,
    `修改 ${stats.changed}`,
  ];
  return parts.join(" · ");
}
