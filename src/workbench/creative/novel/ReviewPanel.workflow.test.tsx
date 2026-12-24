/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { issue, props, round, snapshotOf } from "./reviewCliFixtures";
import { workflowAfter, workflowEntry, workflowResult, workflowSnapshot } from "./reviewWorkflowFixtures";
import type { NovelReviewIssue } from "./revisionsReview";
import type { ReviewWorkflowSnapshot } from "./reviewWorkflowIpc";

const api = vi.hoisted(() => ({
  novelReviewSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelManuscriptRevisionList: vi.fn(),
  novelReviewIssueSave: vi.fn(), novelReviewRoundSave: vi.fn(), novelReviewDeletePreview: vi.fn(), novelReviewIssueDelete: vi.fn(), novelReviewRoundDelete: vi.fn(),
}));
const workflow = vi.hoisted(() => ({ novelReviewWorkflowSnapshot: vi.fn(), novelReviewWorkflowStart: vi.fn(), novelReviewWorkflowReview: vi.fn(), novelReviewWorkflowReopen: vi.fn() }));
vi.mock("./ipc", () => api);
vi.mock("../../../lib/bridge/novel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/bridge/novel")>();
  return {
    ...actual,
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
    novelMobileReviewResolve: vi.fn(async () => ({
      issueId: "",
      status: "fixed" as const,
      pushedAt: 0,
      changes: [],
    })),
  };
});
vi.mock("./reviewWorkflowIpc", () => workflow);
import { ReviewPanel } from "./ReviewPanel";

let row: NovelReviewIssue, receipt: ReviewWorkflowSnapshot;
beforeEach(() => {
  vi.resetAllMocks(); row = issue(); receipt = workflowSnapshot();
  api.novelReviewSnapshot.mockImplementation(async () => snapshotOf([round], [row]));
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "ch1", projectId: "p1", title: "B 第一章", volumeId: null }] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelManuscriptRevisionList.mockImplementation(async (_, id) => ({ chapter: { id }, revisions: [] }));
  workflow.novelReviewWorkflowSnapshot.mockImplementation(async () => receipt);
  workflow.novelReviewWorkflowStart.mockImplementation(async (_project, input) => {
    row = { ...row, revision: 2, status: "in_progress" };
    receipt = workflowSnapshot({ issueRevision: 2, issueStatus: "in_progress", activeCycleNo: 1, currentCycleNo: 1, verificationState: "in_progress",
      assigneeLabel: input.assigneeLabel, entries: [workflowEntry("revision_started", { reason: input.reason })] });
    return workflowResult("revision_started", 2);
  });
  workflow.novelReviewWorkflowReview.mockImplementation(async (_project, input) => {
    row = { ...row, revision: 3, status: "fixed" };
    receipt = { ...receipt, issueRevision: 3, issueStatus: "fixed", verificationState: "passed", activeCycleNo: null,
      entries: [...receipt.entries, workflowEntry("manual_review_passed", { reason: input.conclusion })] };
    return workflowResult("manual_review_passed", 3);
  });
});
afterEach(cleanup);

it("实际问题页开始修订、精确正文回跳、人工通过后保留筛选与选中对象，并从该结论比较版本", async () => {
  const p = props({ navigateTo: vi.fn() }); const view = render(<ReviewPanel {...p} />);
  const start = await screen.findByRole<HTMLButtonElement>("button", { name: "开始修订" });
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("搜索问题标题、描述或证据"), { target: { value: "灯的颜色" } });
  fireEvent.click(start);
  let dialog = within(screen.getByRole("dialog", { name: "开始这条问题的修订" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "编辑问题" }).disabled).toBe(true);
  expect(dirtyModuleGuard()?.label()).toBe("修订与人工复核草稿");
  fireEvent.change(dialog.getByRole("textbox", { name: "作者记录的处理人称呼（选填）" }), { target: { value: "校对者甲" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "修订说明" }), { target: { value: "统一两处灯光" } });
  fireEvent.click(dialog.getByRole("button", { name: "确认开始修订" }));
  expect(await screen.findByText("修订中，待人工复核")).toBeTruthy();
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "打开关联正文" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "打开关联正文" }));
  expect(p.navigateTo).toHaveBeenLastCalledWith({ moduleId: "manuscript", chapterId: "ch1", returnTo: { moduleId: "review", issueId: "issue-1" } });
  expect(api.novelReviewIssueSave).not.toHaveBeenCalled();

  // 正文页保存后重新进入审校：依实际章节版本重新读取，原问题仍是选中对象。
  view.unmount();
  receipt = { ...receipt, currentEvidence: { ...workflowAfter, willCreateSnapshot: false } };
  render(<ReviewPanel {...p} navigationRequest={{ id: "return-issue", createdAt: Date.now(), target: { moduleId: "review", issueId: "issue-1" } }} />);
  const review = await screen.findByRole<HTMLButtonElement>("button", { name: "记录复核" });
  await waitFor(() => expect(review.disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "查看本轮修订差异" }));
  expect(p.navigateTo).toHaveBeenLastCalledWith({ moduleId: "revisions", chapterId: "ch1",
    comparison: { beforeId: "before-1", afterId: null }, returnTo: { moduleId: "review", issueId: "issue-1" } });
  expect(workflow.novelReviewWorkflowReview).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("搜索问题标题、描述或证据"), { target: { value: "灯的颜色" } });
  fireEvent.click(review);
  dialog = within(screen.getByRole("dialog", { name: "记录人工复核" }));
  fireEvent.click(dialog.getByRole("combobox", { name: "复核结果" }));
  fireEvent.click(await screen.findByRole("option", { name: "通过并关闭问题" }));
  const conclusion = "人工逐段核对，两处灯光已一致";
  fireEvent.change(dialog.getByRole("textbox", { name: "人工复核结论" }), { target: { value: conclusion } });
  fireEvent.click(dialog.getByRole("button", { name: "确认通过并关闭" }));
  expect(await screen.findByText("人工复核通过")).toBeTruthy();
  expect(screen.getByRole("heading", { name: row.title })).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "问题状态筛选" })).getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByLabelText<HTMLInputElement>("搜索问题标题、描述或证据").value).toBe("灯的颜色");
  const history = within(screen.getByRole("region", { name: "修订与人工复核记录" }));
  expect(screen.queryByRole("button", { name: "查看本轮修订差异" })).toBeNull();
  const entry = within(history.getByText(conclusion).closest("li")!);
  fireEvent.click(entry.getByRole("button", { name: "查看修订前后差异" }));
  expect(p.navigateTo).toHaveBeenLastCalledWith({ moduleId: "revisions", chapterId: "ch1", comparison: { beforeId: "before-1", afterId: "after-2" }, returnTo: { moduleId: "review", issueId: "issue-1" } });
  expect(workflow.novelReviewWorkflowReview).toHaveBeenCalledWith("p1", expect.objectContaining({
    expectedIssueRevision: 2, expectedChapterRevision: 11, expectedContentSha256: "body-b", cycleNo: 1, outcome: "passed", conclusion, confirm: true,
  }));
  expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
});
