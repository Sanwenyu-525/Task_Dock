import { useEffect, useState } from "react";
import type { CreativeModuleProps } from "../types";
import { novelReviewIssueDelete, novelReviewIssueSave, novelReviewRoundDelete, novelReviewRoundSave } from "./ipc";
import type { IssueFieldErrors, NovelReviewIssue, NovelReviewIssueDraft, NovelReviewRound, NovelReviewRoundDraft, RoundFieldErrors } from "./revisionsReview";
import { hasErrors, validateIssueDraft, validateRoundDraft } from "./revisionsReview";
import { errorText } from "./shared";
import { requireNovelRevision, useNovelWriteSession } from "./useNovelWriteSession";
import type { useReviewData } from "./useReviewData";

type Options = {
  projectId: string; archived: boolean; onNotice: CreativeModuleProps["onNotice"];
  data: ReturnType<typeof useReviewData>;
  roundDraft: NovelReviewRoundDraft; issueDraft: NovelReviewIssueDraft;
  roundBase: NovelReviewRound | null; issueBase: NovelReviewIssue | null;
  roundDeleteTarget: NovelReviewRound | null; issueDeleteTarget: NovelReviewIssue | null;
  setRoundErrors: (errors: RoundFieldErrors) => void; setIssueErrors: (errors: IssueFieldErrors) => void;
  onRoundSaved: (row: NovelReviewRound) => void; onIssueSaved: (row: NovelReviewIssue) => void;
  onRoundDeleted: () => void; onIssueDeleted: () => void;
};
/** 编辑和确认打开时的 ID/版本保持不变；外部删除不能把更新降级成创建。 */
export function useReviewActions(o: Options) {
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const session = useNovelWriteSession(o.projectId, o.archived);
  useEffect(() => { setBusy(false); setActionError(null); }, [o.projectId, o.data.epoch]);
  async function write(action: () => Promise<void>) {
    if (!o.data.current() || o.data.loading) return;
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
    if (!o.data.current()) return;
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
    if (!o.data.current()) return;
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
  async function deleteRound() {
    const target = o.roundDeleteTarget; if (!target) return;
    await write(async () => {
      requireRound(target.id);
      await novelReviewRoundDelete(o.projectId, target.id, requireNovelRevision(target.revision));
      if (!o.data.current()) return;
      o.onRoundDeleted(); await o.data.load();
      if (o.data.current()) o.onNotice("ok", "审校轮次及其问题已删除");
    });
  }
  async function deleteIssue() {
    const target = o.issueDeleteTarget; if (!target) return;
    await write(async () => {
      requireIssue(target.id);
      await novelReviewIssueDelete(o.projectId, target.id, requireNovelRevision(target.revision));
      if (!o.data.current()) return;
      o.onIssueDeleted(); await o.data.load();
      if (o.data.current()) o.onNotice("ok", "审校问题已删除");
    });
  }
  return { busy, actionError, setActionError, saveRound, saveIssue, deleteRound, deleteIssue };
}
