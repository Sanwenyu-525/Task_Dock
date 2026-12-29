/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { issue } from "./reviewCliFixtures";
import { ReviewIssueWorkflow } from "./ReviewIssueWorkflow";
import { workflowAfter, workflowBefore, workflowEntry, workflowResult, workflowSnapshot } from "./reviewWorkflowFixtures";
import type { ReviewWorkflowSnapshot } from "./reviewWorkflowIpc";

const api = vi.hoisted(() => ({ novelReviewWorkflowSnapshot: vi.fn(), novelReviewWorkflowStart: vi.fn(), novelReviewWorkflowReview: vi.fn(), novelReviewWorkflowReopen: vi.fn() }));
vi.mock("./reviewWorkflowIpc", () => api);
let current: ReviewWorkflowSnapshot;
const props = () => ({ projectId: "p1", issue: issue(), archived: false, blocked: false,
  navigateTo: vi.fn(), onOpenManuscript: vi.fn(), onActivityChange: vi.fn(), onChanged: vi.fn() });

it("改稿后仍可只读对比问题绑定快照和当前正文，返回定位原问题", async () => {
  const p = { ...props(), archived: true, manuscriptChapterId: "ch1",
    issue: issue({ revisionId: "issue-version", revisionNo: 3, locationState: "stale" }) };
  const view = render(<ReviewIssueWorkflow {...p} />);
  const compare = { name: "对比第 3 版与当前正文" };
  fireEvent.click(await screen.findByRole("button", compare));
  expect(p.navigateTo).toHaveBeenCalledExactlyOnceWith({
    moduleId: "revisions", chapterId: "ch1", comparison: { beforeId: "issue-version", afterId: null },
    returnTo: { moduleId: "review", issueId: p.issue.id },
  });
  view.rerender(<ReviewIssueWorkflow {...p} navigationBlocked />);
  expect(screen.getByRole<HTMLButtonElement>("button", compare).disabled).toBe(true);
  view.rerender(<ReviewIssueWorkflow {...p} manuscriptChapterId="other" />);
  expect(screen.queryByRole("button", compare)).toBeNull();
  view.rerender(<ReviewIssueWorkflow {...p} issue={{ ...p.issue, projectId: "other" }} />);
  expect(screen.queryByRole("button", compare)).toBeNull();
  view.rerender(<ReviewIssueWorkflow {...p} issue={{ ...p.issue, revisionNo: null }} />);
  expect(screen.getByText(/绑定版本信息缺失/)).toBeTruthy();
  expect(screen.queryByRole("button", compare)).toBeNull();
  view.rerender(<ReviewIssueWorkflow {...p} issue={issue()} />);
  expect(screen.queryByRole("button", compare)).toBeNull();
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
});
beforeEach(() => {
  vi.resetAllMocks(); current = workflowSnapshot();
  api.novelReviewWorkflowSnapshot.mockImplementation(async () => current);
  api.novelReviewWorkflowStart.mockImplementation(async () => {
    const result = workflowResult("revision_started", current.issueRevision + 1);
    current = { ...current, issueRevision: result.issueRevision, issueStatus: "in_progress", currentCycleNo: 1, activeCycleNo: 1,
      verificationState: "in_progress", assigneeLabel: "作者甲", entries: [...current.entries, workflowEntry("revision_started")] };
    return result;
  });
  api.novelReviewWorkflowReview.mockImplementation(async (_project, input) => {
    const kind = input.outcome === "passed" ? "manual_review_passed" : "manual_review_failed";
    const entry = workflowEntry(kind, { id: `review-${current.issueRevision}`, reason: input.conclusion,
      context: { ...workflowEntry(kind).context, after: { ...workflowAfter, revisionId: `after-${current.issueRevision}` } } });
    const result = { ...workflowResult(kind, current.issueRevision + 1), historyId: entry.id, context: entry.context };
    current = { ...current, issueRevision: result.issueRevision, issueStatus: result.toStatus, verificationState: input.outcome,
      entries: [...current.entries, entry] };
    return result;
  });
  api.novelReviewWorkflowReopen.mockImplementation(async () => {
    const result = workflowResult("reopened", current.issueRevision + 1);
    current = { ...current, issueRevision: result.issueRevision, issueStatus: "open", activeCycleNo: null, verificationState: "unreviewed",
      entries: [...current.entries, workflowEntry("reopened")] };
    return result;
  });
});
afterEach(cleanup);

it("复核后改稿可从归档问题对比通过稿，绑定相同快照时只保留一个入口", async () => {
  current = workflowSnapshot({ issueStatus: "fixed", verificationState: "stale", currentCycleNo: 1,
    entries: [workflowEntry("manual_review_passed", { afterMatchesCurrent: false })] });
  const p = { ...props(), archived: true, issue: issue({ status: "fixed", revisionId: "after-2", revisionNo: 2 }) };
  const view = render(<ReviewIssueWorkflow {...p} navigationBlocked />);
  const compare = await screen.findByRole<HTMLButtonElement>("button", { name: "查看复核通过后的改动" });
  expect(compare.disabled).toBe(true);
  expect(screen.getByText(/上次复核通过的是第 2 版（也是问题绑定版）/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "对比第 2 版与当前正文" })).toBeNull();
  view.rerender(<ReviewIssueWorkflow {...p} />);
  fireEvent.click(compare);
  expect(p.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "revisions", chapterId: "ch1",
    comparison: { beforeId: "after-2", afterId: null }, returnTo: { moduleId: "review", issueId: "issue-1" } });
  expect(api.novelReviewWorkflowReopen).not.toHaveBeenCalled();
});

it.each(["正文相同", "通过稿缺失", "章节改绑", "其他轮次", "记录已更新"])("%s 时不把复核过期解释为正文改动", async reason => {
  const entry = workflowEntry("manual_review_passed", { afterAvailable: reason !== "通过稿缺失", afterMatchesCurrent: reason === "正文相同" });
  current = workflowSnapshot({ issueStatus: "fixed", verificationState: "stale",
    currentCycleNo: reason === "其他轮次" ? 2 : 1, issueRevision: reason === "记录已更新" ? 2 : 1,
    currentEvidence: { ...(reason === "正文相同" ? workflowAfter : workflowBefore), willCreateSnapshot: false },
    entries: [entry] });
  render(<ReviewIssueWorkflow {...props()} issue={issue({ status: "fixed" })}
    manuscriptChapterId={reason === "章节改绑" ? "other" : "ch1"} />);
  await screen.findByText("原复核需重新核对");
  if (reason === "章节改绑") expect(screen.getByText(/未匹配当前正文/)).toBeTruthy();
  expect(screen.queryByText(/当前正文已有改动/)).toBeNull();
  expect(screen.queryByRole("button", { name: "查看复核通过后的改动" })).toBeNull();
});

it("重新修订只取活动轮次的开始记录，基准与绑定版相同时只展示一个对比入口", async () => {
  const start = workflowEntry("revision_started");
  const before = { ...workflowBefore, revisionId: "second-start", revisionNo: 4 };
  current = workflowSnapshot({ issueStatus: "in_progress", activeCycleNo: 2, currentCycleNo: 2,
    verificationState: "failed", entries: [start,
      { ...start, id: "start-2", context: { ...start.context, cycleNo: 2, before } },
      workflowEntry("manual_review_failed", { context: { ...workflowEntry("manual_review_failed").context, cycleNo: 2, before } }),
    ] });
  const p = { ...props(), archived: true, issue: issue({ status: "in_progress", revisionId: before.revisionId, revisionNo: 4 }) };
  render(<ReviewIssueWorkflow {...p} />);
  const compare = await screen.findByRole("button", { name: "查看本轮修订差异" });
  expect(screen.getByText(/第 2 轮修订基准为第 4 版（也是问题绑定版）/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "对比第 4 版与当前正文" })).toBeNull();
  fireEvent.click(compare);
  expect(p.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "revisions", chapterId: "ch1",
    comparison: { beforeId: "second-start", afterId: null }, returnTo: { moduleId: "review", issueId: p.issue.id } });
});

it.each(["快照失效", "章节改绑", "问题已更新", "没有本轮开始记录"])("%s 时不回退到其他基准", async reason => {
  current = workflowSnapshot({ issueStatus: "in_progress", activeCycleNo: 1, currentCycleNo: 1,
    issueRevision: reason === "问题已更新" ? 2 : 1, verificationState: "in_progress",
    entries: reason === "没有本轮开始记录" ? [] : [workflowEntry("revision_started", { beforeAvailable: reason !== "快照失效" })] });
  render(<ReviewIssueWorkflow {...props()} issue={issue({ status: "in_progress" })}
    manuscriptChapterId={reason === "章节改绑" ? "other" : "ch1"} />);
  await screen.findByText("修订中，待人工复核");
  expect(screen.queryByRole("button", { name: "查看本轮修订差异" })).toBeNull();
});

it("正在填写修订记录时不能从绑定版本离开", async () => {
  const p = props();
  render(<ReviewIssueWorkflow {...p} manuscriptChapterId="ch1" issue={issue({ revisionId: "r1", revisionNo: 1 })} />);
  await open("开始修订", "开始这条问题的修订");
  const compare = screen.getByRole<HTMLButtonElement>("button", { name: "对比第 1 版与当前正文", hidden: true });
  expect(compare.disabled).toBe(true);
  fireEvent.click(compare);
  expect(p.navigateTo).not.toHaveBeenCalled();
});

async function open(name: string, title: string) {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name });
  await waitFor(() => expect(button.disabled).toBe(false)); fireEvent.click(button);
  return within(screen.getByRole("dialog", { name: title }));
}
async function outcome(dialog: ReturnType<typeof within>, value: string) {
  fireEvent.click(dialog.getByRole("combobox", { name: "复核结果" }));
  fireEvent.click(await screen.findByRole("option", { name: value }));
}

it("页面仍有操作在收尾时正文入口禁用，结束后一次点击进入正确章节", async () => {
  const p = props();
  const view = render(<ReviewIssueWorkflow {...p} navigationBlocked />);
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "打开关联正文" });
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(p.onOpenManuscript).not.toHaveBeenCalled();
  view.rerender(<ReviewIssueWorkflow {...p} navigationBlocked={false} />);
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  expect(p.onOpenManuscript).toHaveBeenCalledExactlyOnceWith("ch1");
});

it("明确确认开始修订，捕获当前章节基线，项目内处理人和真实操作记录分开呈现", async () => {
  const p = props(); render(<ReviewIssueWorkflow {...p} />);
  const dialog = await open("开始修订", "开始这条问题的修订");
  expect(dialog.getByText(/确认时会保留当前正文为新的证据快照/)).toBeTruthy();
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "确认开始修订" }).disabled).toBe(true);
  fireEvent.change(dialog.getByRole("textbox", { name: "作者记录的处理人称呼（选填）" }), { target: { value: "作者甲" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "修订说明" }), { target: { value: "统一这一章的灯光与时间" } });
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
  expect(dirtyModuleGuard()?.isDirty()).toBe(true);
  const confirm = dialog.getByRole("button", { name: "确认开始修订" }); fireEvent.click(confirm); fireEvent.click(confirm);
  expect(await screen.findByText("修订中，待人工复核")).toBeTruthy();
  expect(api.novelReviewWorkflowStart).toHaveBeenCalledTimes(1);
  expect(api.novelReviewWorkflowStart).toHaveBeenCalledWith("p1", expect.objectContaining({
    issueId: "issue-1", expectedIssueRevision: 1, chapterId: "ch1", expectedChapterRevision: 10, expectedContentSha256: "body-a",
    assigneeLabel: "作者甲", reason: "统一这一章的灯光与时间", confirm: true, requestId: expect.any(String),
  }));
  expect(screen.getByText("实际操作记录：桌面本地操作者（local）")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "打开关联正文" }));
  expect(p.onOpenManuscript).toHaveBeenCalledWith("ch1");
});

it("未通过留痕并继续修订，随后通过关闭；两条人工结论分别比较自己的稳定前后版本", async () => {
  current = workflowSnapshot({ issueRevision: 2, issueStatus: "in_progress", currentCycleNo: 1, activeCycleNo: 1,
    verificationState: "in_progress", entries: [workflowEntry("revision_started")], currentEvidence: { ...workflowAfter, willCreateSnapshot: false } });
  const p = props(); render(<ReviewIssueWorkflow {...p} />);
  let dialog = await open("记录复核", "记录人工复核");
  await outcome(dialog, "未通过，继续修订");
  fireEvent.change(dialog.getByRole("textbox", { name: "人工复核结论" }), { target: { value: "时间仍有矛盾，需要继续修改" } });
  fireEvent.click(dialog.getByRole("button", { name: "保存未通过结论" }));
  expect(await screen.findByText("人工复核未通过")).toBeTruthy();
  expect(current.issueStatus).toBe("in_progress");
  current = { ...current, currentEvidence: { ...workflowAfter, chapterRevision: 12, contentSha256: "body-c", revisionId: null, revisionNo: null, willCreateSnapshot: true } };
  fireEvent.click(screen.getByRole("button", { name: "重新读取修订记录" }));
  dialog = await open("记录复核", "记录人工复核");
  await outcome(dialog, "通过并关闭问题");
  fireEvent.change(dialog.getByRole("textbox", { name: "人工复核结论" }), { target: { value: "已逐段核对，前后颜色一致" } });
  fireEvent.click(dialog.getByRole("button", { name: "确认通过并关闭" }));
  expect(await screen.findByText("人工复核通过")).toBeTruthy();
  expect(current.issueStatus).toBe("fixed");
  expect(api.novelReviewWorkflowReview).toHaveBeenLastCalledWith("p1", expect.objectContaining({
    cycleNo: 1, expectedIssueRevision: 3, expectedChapterRevision: 12, expectedContentSha256: "body-c", outcome: "passed", conclusion: "已逐段核对，前后颜色一致", confirm: true,
  }));
  const rows = screen.getAllByRole("listitem");
  const failed = within(rows.find(row => row.textContent?.includes("时间仍有矛盾，需要继续修改"))!);
  const passed = within(rows.find(row => row.textContent?.includes("已逐段核对，前后颜色一致"))!);
  fireEvent.click(failed.getByRole("button", { name: "查看修订前后差异" }));
  expect(p.navigateTo).toHaveBeenLastCalledWith({ moduleId: "revisions", chapterId: "ch1", comparison: { beforeId: workflowBefore.revisionId, afterId: "after-2" }, returnTo: { moduleId: "review", issueId: "issue-1" } });
  fireEvent.click(passed.getByRole("button", { name: "查看修订前后差异" }));
  expect(p.navigateTo).toHaveBeenLastCalledWith({ moduleId: "revisions", chapterId: "ch1", comparison: { beforeId: workflowBefore.revisionId, afterId: "after-3" }, returnTo: { moduleId: "review", issueId: "issue-1" } });
});

it("旧手工 fixed 明确没有复核凭证，显式填写原因重开后才开始新周期", async () => {
  current = workflowSnapshot({ issueRevision: 5, issueStatus: "fixed", verificationState: "manual_fixed" });
  render(<ReviewIssueWorkflow {...props()} issue={issue({ revision: 5, status: "fixed" })} />);
  expect(await screen.findByText(/这条问题没有人工复核凭证/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "记录复核" })).toBeNull();
  const dialog = await open("重新打开问题", "重新打开这条问题");
  fireEvent.change(dialog.getByRole("textbox", { name: "重新打开原因" }), { target: { value: "需要重新核对正文并保留人工依据" } });
  fireEvent.click(dialog.getByRole("button", { name: "确认重新打开" }));
  expect(await screen.findByRole("button", { name: "开始修订" })).toBeTruthy();
  expect(api.novelReviewWorkflowReopen).toHaveBeenCalledWith("p1", expect.objectContaining({ expectedIssueRevision: 5, reason: "需要重新核对正文并保留人工依据", confirm: true }));
});

it("归档只读但保留历史差异；丢失快照时只保留结论，不给无效比较按钮", async () => {
  current = workflowSnapshot({ issueStatus: "fixed", verificationState: "passed", entries: [workflowEntry("manual_review_passed")] });
  const p = props(); const { rerender } = render(<ReviewIssueWorkflow {...p} archived />);
  expect(await screen.findByText(/项目已归档，修订与复核只读/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "重新打开问题" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "查看修订前后差异" }));
  expect(p.navigateTo).toHaveBeenCalledTimes(1);
  current = { ...current, issueRevision: 2, entries: [workflowEntry("manual_review_passed", { beforeAvailable: false })] };
  rerender(<ReviewIssueWorkflow {...p} archived issue={issue({ revision: 2 })} />);
  expect(await screen.findByText("相关快照无法对比，人工结论与版本记录仍保留。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "查看修订前后差异" })).toBeNull();
  expect(api.novelReviewWorkflowReopen).not.toHaveBeenCalled();
});

it("没有可用章节给出绑定入口说明，不伪造修订前版本", async () => {
  current = workflowSnapshot({ currentEvidence: null });
  render(<ReviewIssueWorkflow {...props()} />);
  expect(await screen.findByText(/没有可用的正文版本候选/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "开始修订" })).toBeNull();
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
});

it("重新打开后开始修订复用后端已分配的周期，界面不重复增加轮次", async () => {
  const reopened = workflowEntry("reopened");
  current = workflowSnapshot({ currentCycleNo: 2, entries: [workflowEntry("manual_review_passed"),
    { ...reopened, context: { ...reopened.context, cycleNo: 2 } }] });
  render(<ReviewIssueWorkflow {...props()} />);
  const dialog = await open("开始修订", "开始这条问题的修订");
  expect(dialog.getByText("第 2 轮 · 开始这条问题的修订")).toBeTruthy();
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
});

it.each([
  ["pending", "本地审校记录已保留，待手机快照发布。"],
  ["paused", "手机快照暂停更新，本地审校记录已保留。"],
  ["unavailable", "手机快照状态暂无法核实，本地审校记录已保留。"],
  ["published", null],
  ["not_published", null],
  [undefined, null],
] as const)("手机快照状态 %s 不冒充设备已收到，保持人工复核的真实状态", async (snapshotPublication, hint) => {
  current = workflowSnapshot({ issueStatus: "fixed", verificationState: "passed", currentCycleNo: 1,
    currentEvidence: { ...workflowAfter, willCreateSnapshot: false },
    entries: [workflowEntry("manual_review_passed")], snapshotPublication });
  render(<ReviewIssueWorkflow {...props()} issue={issue({ status: "fixed" })} />);
  await screen.findByText("人工复核通过");
  if (hint) expect(screen.getByRole("status").textContent).toBe(hint);
  else expect(screen.queryByText(/手机快照/)).toBeNull();
  expect(screen.queryByText(/手机已收到|双端已同步|同步完成/)).toBeNull();
  expect(api.novelReviewWorkflowReview).not.toHaveBeenCalled();
  expect(api.novelReviewWorkflowReopen).not.toHaveBeenCalled();
});

it("读取失败时不把上次的手机发布状态当作当前事实，重读只显示实际新结果", async () => {
  current = workflowSnapshot({ snapshotPublication: "pending" });
  render(<ReviewIssueWorkflow {...props()} />);
  await screen.findByText("本地审校记录已保留，待手机快照发布。");
  api.novelReviewWorkflowSnapshot.mockRejectedValueOnce(new Error("暂时无法核实"));
  fireEvent.click(screen.getByRole("button", { name: "重新读取修订记录" }));
  await screen.findByText(/修订与复核记录读取失败：暂时无法核实（以下为上次记录）/);
  expect(screen.queryByText(/待手机快照发布/)).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "开始修订" }).disabled).toBe(true);
  current = { ...current, snapshotPublication: "paused" };
  fireEvent.click(screen.getByRole("button", { name: "重新读取修订记录" }));
  await screen.findByText("手机快照暂停更新，本地审校记录已保留。");
  expect(screen.queryByText(/待手机快照发布/)).toBeNull();
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
});
