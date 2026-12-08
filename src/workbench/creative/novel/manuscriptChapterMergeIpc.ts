import { creativeInvoke } from "../ipc";

export type ManuscriptChapterMergeInput = {
  targetChapterId: string;
  sourceChapterId: string;
};

export type ManuscriptChapterMergeChapter = {
  id: string;
  title: string;
  volumeTitle: string | null;
  wordCount: number;
};

export type ManuscriptChapterMergePreview = {
  previewHash: string;
  target: ManuscriptChapterMergeChapter;
  source: ManuscriptChapterMergeChapter;
  resultWordCount: number;
  impact: {
    scenes: number;
    outlineNodes: number;
    entityRefs: number;
    threadLinks: number;
    reviewIssues: number;
    historicalExports: number;
    sourceFiles: number;
  };
  separator: string;
};

export type ManuscriptChapterMergeResult = {
  targetChapterId: string;
  sourceChapterId: string;
  mergeId: string;
};

/** 不可变的合章凭证；标题和卷名均为合章当时的快照。 */
export type ManuscriptChapterMergeRecord = {
  id: string;
  projectId: string;
  targetChapterId: string;
  sourceChapterId: string;
  targetTitle: string;
  sourceTitle: string;
  targetVolumeTitle: string | null;
  sourceVolumeTitle: string | null;
  targetBeforeRevisionId: string;
  sourceBeforeRevisionId: string;
  targetAfterRevisionId: string;
  separator: string;
  joinOffsetScalar: number;
  joinOffsetUtf16: number;
  createdAt: string;
};

export function novelChapterMergePreview(projectId: string, input: ManuscriptChapterMergeInput) {
  return creativeInvoke<ManuscriptChapterMergePreview>("novel_chapter_merge_preview", { projectId, input });
}

export function novelChapterMergeApply(projectId: string, input: ManuscriptChapterMergeInput, previewHash: string) {
  return creativeInvoke<ManuscriptChapterMergeResult>("novel_chapter_merge_apply", { projectId, input, previewHash });
}

export function novelChapterMergeList(projectId: string, chapterId: string) {
  return creativeInvoke<ManuscriptChapterMergeRecord[]>("novel_chapter_merge_list", { projectId, chapterId });
}
