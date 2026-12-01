import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelReviewRoundDelete, novelReviewRoundSave, novelReviewIssueDelete, novelReviewIssueSave } from "./ipc";
import { emptyIssueDraft, emptyRoundDraft } from "./revisionsReview";
beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue({ ok: true }); });
it("公开 IPC 重导出向四个写命令传递版本，并兼容省略版本的旧调用方", async () => {
  const round = emptyRoundDraft(); const issue = emptyIssueDraft("r1");
  await novelReviewRoundSave("p1", round, "r1", 4);
  expect(invoke).toHaveBeenLastCalledWith("novel_review_round_save", { projectId: "p1", id: "r1", draft: round, expectedRevision: 4 });
  await novelReviewIssueSave("p1", issue, "i1", 7);
  expect(invoke).toHaveBeenLastCalledWith("novel_review_issue_save", { projectId: "p1", id: "i1", draft: issue, expectedRevision: 7 });
  await novelReviewRoundDelete("p1", "r1", 9);
  expect(invoke).toHaveBeenLastCalledWith("novel_review_round_delete", { projectId: "p1", id: "r1", expectedRevision: 9 });
  await novelReviewIssueDelete("p1", "i1", 11);
  expect(invoke).toHaveBeenLastCalledWith("novel_review_issue_delete", { projectId: "p1", id: "i1", expectedRevision: 11 });
  await novelReviewRoundSave("p1", round);
  expect(invoke).toHaveBeenLastCalledWith("novel_review_round_save", { projectId: "p1", id: null, draft: round, expectedRevision: undefined });
});
