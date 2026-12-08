import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelContinuityReviewConvert, novelContinuityReviewPreview, novelContinuityReviewSource } from "./continuityReviewIpc";

beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(null); });
it("预览、明确转换与双向来源读取使用同一项目及原始业务 ID", async () => {
  await novelContinuityReviewPreview("p1", "f1", "r1");
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_review_preview", { projectId: "p1", findingId: "f1", reviewRoundId: "r1" });
  const input = { findingId: "f1", reviewRoundId: "r1", expectedFindingRevision: 7, expectedRoundRevision: 4, previewHash: "hash", confirm: true as const };
  await novelContinuityReviewConvert("p1", input);
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_review_convert", { projectId: "p1", input });
  await novelContinuityReviewSource("p1", { findingId: "f1" });
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_review_source", { projectId: "p1", findingId: "f1", issueId: null });
  await novelContinuityReviewSource("p1", { issueId: "i1" });
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_review_source", { projectId: "p1", findingId: null, issueId: "i1" });
});
