import { creativeInvoke } from "../ipc";

export interface ManuscriptRecoveryMeta {
  id: string;
  projectId: string;
  chapterId: string;
  sequence: number;
  baseSha256: string;
  contentSha256: string;
  updatedAt: string;
  selectionStart: number;
  selectionEnd: number;
  scrollTop: number;
  ownerActive: boolean;
}

export interface ManuscriptRecoveryRecord extends ManuscriptRecoveryMeta { content: string }
export type ManuscriptRecoveryWrite = Omit<ManuscriptRecoveryRecord, "contentSha256" | "updatedAt" | "ownerActive">;
type RecoveryScope = { projectId: string; chapterId: string };
type RecoveryVersion = RecoveryScope & { id: string; expectedSequence: number; editorId?: string };

export const listManuscriptRecoveries = (scope: RecoveryScope & { editorId?: string; viewSessionId?: string; releaseEditorId?: string }) =>
  creativeInvoke<{ items: ManuscriptRecoveryMeta[] }>("novel_manuscript_recovery_list", scope);
export const getManuscriptRecovery = (input: RecoveryVersion) =>
  creativeInvoke<ManuscriptRecoveryRecord>("novel_manuscript_recovery_get", input);
export const writeManuscriptRecovery = (input: ManuscriptRecoveryWrite) =>
  creativeInvoke<ManuscriptRecoveryMeta>("novel_manuscript_recovery_write", input);
// 显式丢弃与确认已保存是不同的用户意图，不能混用无正文条件的清理命令。
export const clearManuscriptRecovery = (input: RecoveryVersion) =>
  creativeInvoke<void>("novel_manuscript_recovery_clear", input);
export const clearSavedManuscriptRecovery = (input: RecoveryVersion & {
  expectedFormalSha256: string; expectedRecoverySha256: string;
}) => creativeInvoke<void>("novel_manuscript_recovery_clear_saved", input);
