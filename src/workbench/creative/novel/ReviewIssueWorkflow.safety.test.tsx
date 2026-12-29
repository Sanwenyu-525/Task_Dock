/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { issue } from "./reviewCliFixtures";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { ReviewIssueWorkflow } from "./ReviewIssueWorkflow";
import { workflowAfter, workflowEntry, workflowResult, workflowSnapshot } from "./reviewWorkflowFixtures";
import type { ReviewWorkflowActionResult, ReviewWorkflowSnapshot } from "./reviewWorkflowIpc";

const api = vi.hoisted(() => ({ novelReviewWorkflowSnapshot: vi.fn(), novelReviewWorkflowStart: vi.fn(), novelReviewWorkflowReview: vi.fn(), novelReviewWorkflowReopen: vi.fn() }));
vi.mock("./reviewWorkflowIpc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
let current: ReviewWorkflowSnapshot;
const props = () => ({ projectId: "p1", issue: issue(), archived: false, blocked: false, onChanged: vi.fn(), onActivityChange: vi.fn() });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] }); current = workflowSnapshot();
  api.novelReviewWorkflowSnapshot.mockImplementation(async () => current);
  api.novelReviewWorkflowStart.mockRejectedValue(new Error("问题版本冲突，请重新核对"));
});
afterEach(cleanup);

async function start() {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "开始修订" });
  await waitFor(() => expect(button.disabled).toBe(false)); fireEvent.click(button);
  const dialog = within(screen.getByRole("dialog", { name: "开始这条问题的修订" }));
  fireEvent.change(dialog.getByRole("textbox", { name: "修订说明" }), { target: { value: "保留作者尚未提交的修订说明" } });
  return dialog;
}

it("冲突保留填写内容，原请求可原样重试；明确重读后才更新版本基线", async () => {
  render(<ReviewIssueWorkflow {...props()} />);
  const dialog = await start();
  fireEvent.click(dialog.getByRole("button", { name: "确认开始修订" }));
  expect(await dialog.findByText("问题版本冲突，请重新核对")).toBeTruthy();
  const first = api.novelReviewWorkflowStart.mock.calls[0][1];
  fireEvent.click(dialog.getByRole("button", { name: "确认开始修订" }));
  await waitFor(() => expect(api.novelReviewWorkflowStart).toHaveBeenCalledTimes(2));
  expect(api.novelReviewWorkflowStart.mock.calls[1][1]).toEqual(first);
  await waitFor(() => expect(dialog.getByRole<HTMLButtonElement>("button", { name: "确认开始修订" }).disabled).toBe(false));
  current = workflowSnapshot({ issueRevision: 2, currentEvidence: { ...current.currentEvidence!, chapterRevision: 12, contentSha256: "fresh-body" } });
  fireEvent.click(dialog.getByRole("button", { name: "重新核对当前版本" }));
  await waitFor(() => expect(dialog.getByRole<HTMLButtonElement>("button", { name: "确认开始修订" }).disabled).toBe(false));
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "修订说明" }).value).toBe("保留作者尚未提交的修订说明");
  fireEvent.click(dialog.getByRole("button", { name: "确认开始修订" }));
  await waitFor(() => expect(api.novelReviewWorkflowStart).toHaveBeenCalledTimes(3));
  expect(api.novelReviewWorkflowStart.mock.calls[2][1]).toMatchObject({ expectedIssueRevision: 2, expectedChapterRevision: 12, expectedContentSha256: "fresh-body" });
  expect(api.novelReviewWorkflowStart.mock.calls[2][1].requestId).not.toBe(first.requestId);
});

it("重新核对失败时禁止提交，否则会用尚未核对的旧版本写入", async () => {
  render(<ReviewIssueWorkflow {...props()} />);
  const dialog=await start();
  api.novelReviewWorkflowSnapshot.mockRejectedValueOnce(new Error("读取超时"));
  fireEvent.click(dialog.getByRole("button",{name:"重新核对当前版本"}));
  await dialog.findByText("读取超时");
  const confirm=dialog.getByRole<HTMLButtonElement>("button",{name:"确认开始修订"});
  const reason=dialog.getByRole<HTMLTextAreaElement>("textbox",{name:"修订说明"});
  expect(confirm.disabled).toBe(true);expect(reason.value).toBe("保留作者尚未提交的修订说明");
  fireEvent.click(confirm);fireEvent.submit(reason.closest("form")!);
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button",{name:"重新核对当前版本"}));
  await waitFor(()=>expect(confirm.disabled).toBe(false));
});

it("原人工未通过回执丢失后，按历史精确请求编号恢复，不重复新增人工记录", async () => {
  current=workflowSnapshot({issueStatus:"in_progress", activeCycleNo:1, currentCycleNo:1, verificationState:"in_progress"});
  const p=props();
  api.novelReviewWorkflowReview.mockImplementation(async (_project,input)=>{
    const entry=workflowEntry("manual_review_failed", {id:"failed-receipt", projectId:"p1", issueId:"issue-1",
      reason:input.conclusion, context:{...workflowEntry("manual_review_failed").context,
        issueRevisionAfter:2, requestActor:"local", requestId:input.requestId, after:{...workflowSnapshot().currentEvidence!,revisionId:"body-version",revisionNo:1}}});
    current={...current, issueRevision:2, verificationState:"failed",entries:[entry]};
    throw new Error("采纳应答超时");
  });
  render(<ReviewIssueWorkflow {...p}/>);
  fireEvent.click(await screen.findByRole("button",{name:"记录复核"}));
  const dialog=within(screen.getByRole("dialog",{name:"记录人工复核"}));
  fireEvent.change(dialog.getByRole("textbox",{name:"人工复核结论"}),{target:{value:"正文问题仍未解决"}});
  fireEvent.click(dialog.getByRole("combobox",{name:"复核结果"}));
  fireEvent.click(await screen.findByRole("option",{name:"未通过，继续修订"}));
  fireEvent.click(dialog.getByRole("button",{name:"保存未通过结论"}));
  await dialog.findByText("采纳应答超时");
  const conclusion=dialog.getByRole<HTMLTextAreaElement>("textbox",{name:"人工复核结论"});
  expect(conclusion.readOnly).toBe(true);
  fireEvent.change(conclusion,{target:{value:"不要重建未知操作"}});
  expect(conclusion.value).toBe("正文问题仍未解决");
  fireEvent.click(dialog.getByRole("button",{name:"重新核对当前版本"}));
  await screen.findByText("原操作已保存，回执已核对，无需重复提交。");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(p.onChanged).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({historyId:"failed-receipt",kind:"manual_review_failed",issueRevision:2}));
  expect(api.novelReviewWorkflowReview).toHaveBeenCalledTimes(1);
});

it("不匹配的写入回执不能关闭当前表单或报告保存成功", async () => {
  const p=props();
  api.novelReviewWorkflowStart.mockResolvedValue({...workflowResult("revision_started",2),issueId:"other"});
  render(<ReviewIssueWorkflow {...p}/>);
  const dialog=await start();
  fireEvent.click(dialog.getByRole("button",{name:"确认开始修订"}));
  await dialog.findByText(/修订复核回执不匹配/);
  expect(p.onChanged).not.toHaveBeenCalled();
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox",{name:"修订说明"}).value).toBe("保留作者尚未提交的修订说明");
});

it("外部版本更新不丢草稿，不接纳落后快照；重新核对后才允许继续", async () => {
  const p = props(); const view = render(<ReviewIssueWorkflow {...p} />);
  const dialog = await start();
  view.rerender(<ReviewIssueWorkflow {...p} issue={issue({ revision: 3 })} />);
  expect(dialog.getByText(/正文或问题可能已更新，填写内容已保留/)).toBeTruthy();
  const confirm = dialog.getByRole<HTMLButtonElement>("button", { name: "确认开始修订" });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "重新核对当前版本" }));
  expect(await dialog.findByText("当前问题已更新，修订与复核记录尚未刷新，请重新读取")).toBeTruthy();
  expect(confirm.disabled).toBe(true);
  current = workflowSnapshot({ issueRevision: 3 });
  fireEvent.click(dialog.getByRole("button", { name: "重新核对当前版本" }));
  await waitFor(() => expect(confirm.disabled).toBe(false));
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "修订说明" }).value).toBe("保留作者尚未提交的修订说明");
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
});

it("人工复核周期被替换后保留结论，不能把旧周期结论提交给新周期", async () => {
  current = workflowSnapshot({ issueStatus: "in_progress", activeCycleNo: 1, currentCycleNo: 1, verificationState: "in_progress" });
  render(<ReviewIssueWorkflow {...props()} />);
  fireEvent.click(await screen.findByRole("button", { name: "记录复核" }));
  const dialog = within(screen.getByRole("dialog", { name: "记录人工复核" }));
  fireEvent.change(dialog.getByRole("textbox", { name: "人工复核结论" }), { target: { value: "这一轮尚未保存的人工核对结论" } });
  fireEvent.click(dialog.getByRole("combobox", { name: "复核结果" }));
  fireEvent.click(await screen.findByRole("option", { name: "通过并关闭问题" }));
  current = { ...current, issueRevision: 4, activeCycleNo: 2, currentCycleNo: 2 };
  fireEvent.click(dialog.getByRole("button", { name: "重新核对当前版本" }));
  expect(await dialog.findByText(/当前修订周期或问题状态已变化/)).toBeTruthy();
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "人工复核结论" }).value).toBe("这一轮尚未保存的人工核对结论");
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "确认通过并关闭" }).disabled).toBe(true);
  expect(api.novelReviewWorkflowReview).not.toHaveBeenCalled();
});

it("写入成功后刷新失败明确已保存，保留旧历史且不再次开放写入口", async () => {
  current = workflowSnapshot({ entries: [workflowEntry("reopened")] });
  const p = props(); p.onChanged.mockRejectedValue(new Error("页面暂时无法读取"));
  api.novelReviewWorkflowStart.mockImplementation(async () => {
    api.novelReviewWorkflowSnapshot.mockRejectedValue(new Error("读取超时"));
    return workflowResult("revision_started", 2);
  });
  render(<ReviewIssueWorkflow {...p} />);
  const dialog = await start(); fireEvent.click(dialog.getByRole("button", { name: "确认开始修订" }));
  expect(await screen.findByText(/本次操作已保存，正在等待最新记录/)).toBeTruthy();
  expect(await screen.findByText(/操作已保存，审校页面刷新失败/)).toBeTruthy();
  expect(await screen.findByText(/修订与复核记录读取失败：读取超时/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "开始修订" }).disabled).toBe(true);
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "开始修订" }));
  expect(api.novelReviewWorkflowStart).toHaveBeenCalledTimes(1);
  current = workflowSnapshot({ issueRevision: 2, issueStatus: "in_progress", activeCycleNo: 1, currentCycleNo: 1,
    verificationState: "in_progress", entries: [...current.entries, workflowEntry("revision_started")] });
  api.novelReviewWorkflowSnapshot.mockResolvedValue(current);
  fireEvent.click(screen.getByRole("button", { name: "重新读取修订记录" }));
  expect(await screen.findByText("修订中，待人工复核")).toBeTruthy();
  expect(screen.queryByText(/本次操作已保存，正在等待最新记录/)).toBeNull();
});

it("项目切换后丢弃旧项目迟到写响应，不刷新新项目或带入旧表单", async () => {
  const pending = deferred<ReviewWorkflowActionResult>(); api.novelReviewWorkflowStart.mockReturnValue(pending.promise);
  const p = props(); const view = render(<ReviewIssueWorkflow {...p} />);
  const dialog = await start(); fireEvent.click(dialog.getByRole("button", { name: "确认开始修订" }));
  expect(api.novelReviewWorkflowStart).toHaveBeenCalledTimes(1);
  current = workflowSnapshot({ projectId: "p2", assigneeLabel: "新项目作者" });
  view.rerender(<ReviewIssueWorkflow {...p} projectId="p2" issue={issue({ projectId: "p2" })} />);
  expect(await screen.findByText("作者记录的处理人：新项目作者")).toBeTruthy();
  await act(async () => pending.resolve(workflowResult("revision_started", 2)));
  expect(p.onChanged).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("修订中，待人工复核")).toBeNull();
});

it("归档发生在填写中时保留可复制草稿，禁止提交", async () => {
  const p = props(); const view = render(<ReviewIssueWorkflow {...p} />);
  const dialog = await start(); view.rerender(<ReviewIssueWorkflow {...p} archived />);
  const text = dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "修订说明" });
  expect(text.value).toBe("保留作者尚未提交的修订说明"); expect(text.readOnly).toBe(true);
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "确认开始修订" }).disabled).toBe(true);
  fireEvent.submit(text.closest("form")!);
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
});

it("读取请求乱序完成时只接纳最新请求，不回退到过期凭证", async () => {
  const old = deferred<ReviewWorkflowSnapshot>(); api.novelReviewWorkflowSnapshot.mockReturnValueOnce(old.promise);
  const p = props(); const view = render(<ReviewIssueWorkflow {...p} />);
  current = workflowSnapshot({ issueRevision: 2, issueStatus: "fixed", verificationState: "passed", entries: [workflowEntry("manual_review_passed")] });
  view.rerender(<ReviewIssueWorkflow {...p} issue={issue({ revision: 2 })} />);
  expect(await screen.findByText("人工复核通过")).toBeTruthy();
  await act(async () => old.resolve(workflowSnapshot()));
  expect(screen.getByText("人工复核通过")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "开始修订" })).toBeNull();
});

function publishManuscriptWrite(id: string, projectId = "p1") {
  act(() => useAgentOperationsStore.setState({ recent: [
    { id, resourceKind: "novel.chapter", projectId, status: "committed" } as AgentOperation,
  ] }));
}

it("问题版本未变但正文外部写入后自动读取人工复核实际状态，不复用已过期的通过结论", async () => {
  current = workflowSnapshot({ issueStatus: "fixed", verificationState: "passed", currentCycleNo: 1,
    currentEvidence: { ...workflowAfter, willCreateSnapshot: false },
    snapshotPublication: "published", entries: [workflowEntry("manual_review_passed")] });
  const p = props();
  render(<ReviewIssueWorkflow {...p} issue={issue({ status: "fixed" })} />);
  await screen.findByText("人工复核通过");
  expect(api.novelReviewWorkflowSnapshot).toHaveBeenCalledTimes(1);
  current = { ...current, verificationState: "stale", snapshotPublication: "pending",
    currentEvidence: { ...current.currentEvidence!, chapterRevision: 12, contentSha256: "new-body",
      revisionId: null, revisionNo: null, willCreateSnapshot: true },
    entries: [workflowEntry("manual_review_passed", { afterMatchesCurrent: false })] };
  publishManuscriptWrite("updated-body");
  await screen.findByText("原复核需重新核对");
  expect(screen.queryByText("人工复核通过")).toBeNull();
  expect(screen.getByText("本地审校记录已保留，待手机快照发布。")).toBeTruthy();
  expect(api.novelReviewWorkflowSnapshot).toHaveBeenCalledTimes(2);
  expect(api.novelReviewWorkflowReview).not.toHaveBeenCalled();
  expect(api.novelReviewWorkflowReopen).not.toHaveBeenCalled();
  expect(p.onChanged).not.toHaveBeenCalled();
});

it("明确核对期间发生外部正文更新，迟到旧读取不能重新解锁保留的修订草稿", async () => {
  render(<ReviewIssueWorkflow {...props()} />);
  const dialog = await start();
  const oldRead = deferred<ReviewWorkflowSnapshot>();
  api.novelReviewWorkflowSnapshot.mockReturnValueOnce(oldRead.promise);
  fireEvent.click(dialog.getByRole("button", { name: "重新核对当前版本" }));
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "正在核对…" }).disabled).toBe(true);
  publishManuscriptWrite("body-changed-during-read");
  await dialog.findByText(/正文或问题可能已更新，填写内容已保留/);
  await act(async () => oldRead.resolve(workflowSnapshot()));
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "确认开始修订" }).disabled).toBe(true);
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "修订说明" }).value).toBe("保留作者尚未提交的修订说明");
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
  current = { ...current, currentEvidence: { ...current.currentEvidence!, chapterRevision: 12, contentSha256: "new-body" } };
  fireEvent.click(dialog.getByRole("button", { name: "重新核对当前版本" }));
  await waitFor(() => expect(dialog.getByRole<HTMLButtonElement>("button", { name: "确认开始修订" }).disabled).toBe(false));
  fireEvent.click(dialog.getByRole("button", { name: "确认开始修订" }));
  await waitFor(() => expect(api.novelReviewWorkflowStart).toHaveBeenCalledWith("p1", expect.objectContaining({
    expectedIssueRevision: 1, expectedChapterRevision: 12, expectedContentSha256: "new-body",
  })));
});
