import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelReviewWorkflowEvidence, novelReviewWorkflowReopen, novelReviewWorkflowReview, novelReviewWorkflowSnapshot, novelReviewWorkflowStart } from "./reviewWorkflowIpc";

beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(null); });
it("读取、开始、人工复核和重开分别透传冻结 DTO，不由前端声称实际操作人", async () => {
  await novelReviewWorkflowSnapshot("p1", "i1");
  expect(invoke).toHaveBeenLastCalledWith("novel_review_workflow_snapshot", { projectId: "p1", issueId: "i1" });
  await novelReviewWorkflowEvidence("p1", "i1");
  expect(invoke).toHaveBeenLastCalledWith("novel_review_workflow_evidence", { projectId: "p1", issueId: "i1" });
  const common = { issueId: "i1", expectedIssueRevision: 2, requestId: "request-1", confirm: true as const };
  const chapter = { chapterId: "ch1", expectedChapterRevision: 10, expectedContentSha256: "body-sha" };
  const start = { ...common, ...chapter, assigneeLabel: "项目内称呼", reason: "统一时间" };
  await novelReviewWorkflowStart("p1", start);
  expect(invoke).toHaveBeenLastCalledWith("novel_review_workflow_start", { projectId: "p1", input: start });
  const review = { ...common, ...chapter, cycleNo: 1, outcome: "passed" as const, conclusion: "已核对" };
  await novelReviewWorkflowReview("p1", review);
  expect(invoke).toHaveBeenLastCalledWith("novel_review_workflow_review", { projectId: "p1", input: review });
  const reopen = { ...common, reason: "需要再次处理" };
  await novelReviewWorkflowReopen("p1", reopen);
  expect(invoke).toHaveBeenLastCalledWith("novel_review_workflow_reopen", { projectId: "p1", input: reopen });
});
