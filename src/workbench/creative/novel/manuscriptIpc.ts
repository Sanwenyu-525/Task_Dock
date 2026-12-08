import { creativeInvoke } from "../ipc";
import type { NovelManuscriptRevision, NovelManuscriptRevisionList, NovelManuscriptRevisionDetail, NovelManuscriptRevisionDraft, NovelRevisionDiff, NovelRevisionRestoreResult } from "./revisionsReview";
import type { ManuscriptExportBinding, ManuscriptBetaReadBinding } from "./manuscriptTypes";

/** 章节版本列表：含当前正文哈希与字数，不返回历史正文。 */
export function novelManuscriptRevisionList(projectId: string, chapterId: string) {
  return creativeInvoke<NovelManuscriptRevisionList>("novel_manuscript_revision_list", {
    projectId,
    chapterId,
  });
}

/** 读取单个历史版本正文；返回前会校验 SHA256。 */
export function novelManuscriptRevisionGet(projectId: string, revisionId: string) {
  return creativeInvoke<NovelManuscriptRevisionDetail>("novel_manuscript_revision_get", {
    projectId,
    revisionId,
  });
}

export type ManuscriptPreviewAction = "restore" | "delete";
export type ManuscriptActionPreview = {
  projectId: string;
  target: NovelManuscriptRevision;
  chapter: { id: string; revision: number; historyRevision: number; contentSha256: string };
  previewHash: string;
  exportBindings?: ManuscriptExportBinding[];
  betaReadBindings?: ManuscriptBetaReadBinding[];
  impact: {
    canRestore: boolean; canDelete: boolean; reviewReferencesCleared: number; reviewLocationsMayChange: number;
    exportReferencesRetained?: number; betaFeedbackReferences?: number; pendingBetaFeedbackBlocked?: number;
  };
};

export function novelManuscriptRevisionPreview(projectId: string, revisionId: string, previewAction: ManuscriptPreviewAction) {
  return creativeInvoke<ManuscriptActionPreview>("novel_manuscript_revision_get", { projectId, revisionId, previewAction });
}

/** 为当前正文创建快照；只允许 manual / milestone，且拒绝与最近快照同内容。 */
export function novelManuscriptRevisionCreate(
  projectId: string,
  chapterId: string,
  draft: NovelManuscriptRevisionDraft,
  expectedRevision?: number,
) {
  return creativeInvoke<NovelManuscriptRevision>("novel_manuscript_revision_create", {
    projectId,
    chapterId,
    draft,
    expectedRevision,
  });
}

/** 行级 diff；`toRevisionId=null` 表示与当前正文比较。 */
export function novelManuscriptRevisionDiff(
  projectId: string,
  chapterId: string,
  fromRevisionId: string,
  toRevisionId: string | null,
) {
  return creativeInvoke<NovelRevisionDiff>("novel_manuscript_revision_diff", {
    projectId,
    chapterId,
    fromRevisionId,
    toRevisionId,
  });
}

/** 恢复历史正文：先自动创建 pre_restore 快照；哈希不符返回冲突，不覆盖。 */
export function novelManuscriptRevisionRestore(
  projectId: string,
  revisionId: string,
  expectedContentSha256: string,
  expectedRevision: number,
  previewHash: string,
) {
  return creativeInvoke<NovelRevisionRestoreResult>("novel_manuscript_revision_restore", {
    projectId,
    revisionId,
    expectedContentSha256,
    expectedRevision,
    previewHash,
  });
}

/** 删除非最新的历史快照，释放「每章 500 个快照」上限；最新快照不可删。 */
export function novelManuscriptRevisionDelete(projectId: string, revisionId: string, expectedRevision: number, expectedHistoryRevision: number, previewHash: string) {
  return creativeInvoke<{ ok: true }>("novel_manuscript_revision_delete", {
    projectId,
    revisionId,
    expectedRevision,
    expectedHistoryRevision,
    previewHash,
  });
}
