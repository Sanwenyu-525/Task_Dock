import { useCallback, useEffect, useRef, useState } from "react";
import type { CreativeModuleProps } from "../types";
import { novelReviewDeletePreview, novelReviewIssueDelete, novelReviewIssueSave, novelReviewRoundDelete, novelReviewRoundSave } from "./ipc";
import type { ReviewDeletionKind, ReviewDeletionPreview } from "./reviewIpc";
import type { IssueFieldErrors, NovelReviewIssue, NovelReviewIssueDraft, NovelReviewRound, NovelReviewRoundDraft, RoundFieldErrors } from "./revisionsReview";
import { hasErrors, validateIssueDraft, validateRoundDraft } from "./revisionsReview";
import { errorText } from "./shared";
import { requireNovelRevision, useNovelWriteSession } from "./useNovelWriteSession";
import type { useReviewData } from "./useReviewData";
import type { ReviewWorkflowActionResult } from "./reviewWorkflowIpc";

type Options = {
  projectId: string; archived: boolean; onNotice: CreativeModuleProps["onNotice"];
  data: ReturnType<typeof useReviewData>;
  refreshing?: boolean;
  roundDraft: NovelReviewRoundDraft; issueDraft: NovelReviewIssueDraft;
  roundBase: NovelReviewRound | null; issueBase: NovelReviewIssue | null;
  roundDeleteTarget: ReviewDeletionConfirmation | null; issueDeleteTarget: ReviewDeletionConfirmation | null;
  onDeletePreview: (kind: ReviewDeletionKind, preview: ReviewDeletionConfirmation) => void;
  setRoundErrors: (errors: RoundFieldErrors) => void; setIssueErrors: (errors: IssueFieldErrors) => void;
  onRoundSaved: (row: NovelReviewRound) => void; onIssueSaved: (row: Pick<NovelReviewIssue, "id" | "status">) => void;
  onRoundDeleted: () => void; onIssueDeleted: () => void;
};
export type ReviewDeletionConfirmation = ReviewDeletionPreview & { label: string };
/** 编辑和确认打开时的 ID/版本保持不变；外部删除不能把更新降级成创建。 */
export function useReviewActions(o: Options) {
  const [busy, setBusy] = useState(false);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const workflowActivity = useRef(false);
  const setWorkflowActivity = useCallback((value: boolean) => { workflowActivity.current = value; setWorkflowBusy(value); }, []);
  const [actionError, setActionError] = useState<string | null>(null);
  const session = useNovelWriteSession(o.projectId, o.archived);
  // Old snapshots remain visible after a read failure, but never authorize
  // writes. Use the latest read availability even for an older event callback.
  const readUnavailable = useRef(true);
  readUnavailable.current = o.archived || o.data.loading || !!o.data.loadError || !o.data.snapshot || !!o.refreshing;
  const canWrite = () => o.data.current() && !readUnavailable.current;
  useEffect(() => { setBusy(false); setWorkflowActivity(false); setActionError(null); }, [o.projectId, o.data.epoch, setWorkflowActivity]);
  async function write(action: () => Promise<void>) {
    if (!canWrite() || workflowActivity.current) return;
    const ticket = session.begin(); if (!ticket) return;
    setBusy(true); setActionError(null);
    try { await action(); }
    catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error); setActionError(message); o.onNotice("error", message);
      await o.data.load();
    } finally { if (ticket.finish()) setBusy(false); }
  }
  function requireRound(id: string) {
    if (!o.data.snapshot?.rounds.some(row => row.id === id)) throw new Error("审校轮次已删除，草稿已保留，请复制内容后取消编辑");
  }
  function requireIssue(id: string) {
    if (!o.data.snapshot?.issues.some(row => row.id === id)) throw new Error("审校问题已删除，草稿已保留，请复制内容后取消编辑");
  }
  async function saveRound() {
    if (!canWrite()) return;
    const errors = validateRoundDraft(o.roundDraft); o.setRoundErrors(errors);
    if (hasErrors(errors)) return;
    await write(async () => {
      if (o.roundBase) requireRound(o.roundBase.id);
      const saved = await novelReviewRoundSave(o.projectId, o.roundDraft, o.roundBase?.id ?? null,
        o.roundBase ? requireNovelRevision(o.roundBase.revision) : undefined);
      if (!o.data.current()) return;
      o.onRoundSaved(saved); await o.data.load();
      if (o.data.current()) o.onNotice("ok", `审校轮次「${saved.name}」已保存`);
    });
  }
  async function saveIssue() {
    if (!canWrite()) return;
    const errors = validateIssueDraft(o.issueDraft, { statusChanged: Boolean(o.issueBase && o.issueBase.status !== o.issueDraft.status) });
    o.setIssueErrors(errors); if (hasErrors(errors)) return;
    await write(async () => {
      requireRound(o.issueDraft.roundId);
      if (o.issueBase) requireIssue(o.issueBase.id);
      const saved = await novelReviewIssueSave(o.projectId, o.issueDraft, o.issueBase?.id ?? null,
        o.issueBase ? requireNovelRevision(o.issueBase.revision) : undefined);
      if (!o.data.current()) return;
      o.onIssueSaved(saved); await o.data.load();
      if (o.data.current()) o.onNotice("ok", `审校问题「${saved.title}」已保存`);
    });
  }
  async function previewDelete(kind: ReviewDeletionKind, id: string, revision: number | undefined, label: string) {
    await write(async () => {
      const expected = requireNovelRevision(revision);
      const preview = await novelReviewDeletePreview(o.projectId, kind, id);
      if (!o.data.current()) return;
      if (preview?.projectId !== o.projectId || preview.target?.id !== id || preview.target.revision !== expected ||
          !preview.previewHash || !Number.isSafeInteger(preview.impact?.issuesDeleted) ||
          !Number.isSafeInteger(preview.impact.historyEntriesDeleted)) {
        throw new Error("未取得当前审校删除影响，请重新读取后预览");
      }
      o.onDeletePreview(kind, { ...preview, label });
    });
  }
  async function deleteRound() {
    const target = o.roundDeleteTarget; if (!target) return;
    await write(async () => {
      requireRound(target.target.id);
      await novelReviewRoundDelete(o.projectId, target.target.id, target.target.revision, target.previewHash);
      if (!o.data.current()) return;
      o.onRoundDeleted(); await o.data.load();
      if (o.data.current()) o.onNotice("ok", "审校轮次及其问题已删除");
    });
  }
  async function deleteIssue() {
    const target = o.issueDeleteTarget; if (!target) return;
    await write(async () => {
      requireIssue(target.target.id);
      await novelReviewIssueDelete(o.projectId, target.target.id, target.target.revision, target.previewHash);
      if (!o.data.current()) return;
      o.onIssueDeleted(); await o.data.load();
      if (o.data.current()) o.onNotice("ok", "审校问题已删除");
    });
  }
  async function workflowChanged(result: ReviewWorkflowActionResult) {
    if (!o.data.current()) return;
    o.onIssueSaved({ id: result.issueId, status: result.toStatus });
    await o.data.load();
  }
  return { busy: busy || workflowBusy, recordBusy: busy, setWorkflowActivity, workflowChanged,
    actionError, setActionError, saveRound, saveIssue, previewDelete, deleteRound, deleteIssue };
}
