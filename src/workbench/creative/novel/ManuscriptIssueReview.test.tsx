/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptIssueReview } from "./ManuscriptIssueReview";
import { ManuscriptSelectionActions } from "./ManuscriptSelectionActions";
import { issue, round } from "./reviewCliFixtures";
import { workflowBefore, workflowEntry, workflowResult, workflowSnapshot } from "./reviewWorkflowFixtures";

const api = vi.hoisted(() => ({
  flush: vi.fn(), read: vi.fn(), list: vi.fn(), resume: vi.fn(), locate: vi.fn(),
  novelReviewWorkflowSnapshot: vi.fn(), novelReviewWorkflowStart: vi.fn(),
  novelReviewWorkflowReview: vi.fn(), novelReviewWorkflowReopen: vi.fn(),
}));
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: api.read }));
vi.mock("./reviewIpc", () => ({ novelReviewSnapshot: api.list }));
vi.mock("./reviewWorkflowIpc", () => api);

const body = "灯光\n从暖黄变成冷白";
const chapter = { id: "ch1", projectId: "p1", title: "第一章", volumeId: null,
  content: body.replace("\n", "\r\n"), contentSha256: "body-a" };
const flush = { current: api.flush };
const props = () => ({ issue: issue(), draft: body, chapterTitle: chapter.title, flush, archived: false, onClose: vi.fn() });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const start = async () => fireEvent.click(await screen.findByRole("button", { name: "开始修订" }));

beforeEach(() => {
  vi.resetAllMocks();
  api.flush.mockResolvedValue(true);
  api.read.mockResolvedValue({ chapter });
  api.novelReviewWorkflowSnapshot.mockResolvedValue(workflowSnapshot());
});
afterEach(cleanup);

it("保存冲突时留在正文，不读凭证，也不开始修订", async () => {
  api.flush.mockResolvedValueOnce(false);
  const p = props();
  render(<ManuscriptIssueReview {...p} />);
  expect((await screen.findByRole("alert")).textContent).toContain("正文尚未保存");
  expect(api.read).not.toHaveBeenCalled();
  expect(api.novelReviewWorkflowSnapshot).not.toHaveBeenCalled();
  fireEvent.click(button("返回正文"));
  expect(p.onClose).toHaveBeenCalledWith("editor");
});

it.each([{ projectId: "other" }, { id: "ch2" }, { content: "另一编辑者的新稿" }, { contentSha256: "" }])(
  "不允许把已变化的落库正文当作修订基线 %o", async patch => {
    api.read.mockResolvedValueOnce({ chapter: { ...chapter, ...patch } });
    render(<ManuscriptIssueReview {...props()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("不一致");
    expect(api.novelReviewWorkflowSnapshot).not.toHaveBeenCalled();
  },
);

it.each([{ issueRevision: 2 }, { currentEvidence: { ...workflowBefore, chapterId: "ch2", willCreateSnapshot: false } },
  { currentEvidence: { ...workflowBefore, contentSha256: "changed", willCreateSnapshot: false } }])(
  "读取修订记录时再次核对问题、章节和稿件 %o", async patch => {
    api.novelReviewWorkflowSnapshot.mockResolvedValueOnce(workflowSnapshot(patch));
    render(<ManuscriptIssueReview {...props()} />);
    await screen.findByText(/正文或问题已变化/);
    expect(screen.queryByRole("button", { name: "开始修订" })).toBeNull();
  },
);

it("填写说明时遇到外部改稿，重新核对保留原文案且不自动换基准提交", async () => {
  render(<ManuscriptIssueReview {...props()} />);
  await start();
  const form = within(screen.getByRole("dialog", { name: "开始这条问题的修订" }));
  fireEvent.change(form.getByLabelText("修订说明"), { target: { value: "请复核灯光" } });
  api.novelReviewWorkflowSnapshot.mockResolvedValueOnce(workflowSnapshot({
    currentEvidence: { ...workflowBefore, contentSha256: "body-b", willCreateSnapshot: true },
  }));
  fireEvent.click(form.getByRole("button", { name: "重新核对当前版本" }));
  await form.findByText(/正文或问题已变化/);
  expect(form.getByDisplayValue("请复核灯光")).toBeTruthy();
  const confirm = form.getByRole<HTMLButtonElement>("button", { name: "确认开始修订" });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(api.novelReviewWorkflowStart).not.toHaveBeenCalled();
});

it("归档作品可读结论但不写入，最新通过结论排在最前面", async () => {
  api.novelReviewWorkflowSnapshot.mockResolvedValueOnce(workflowSnapshot({ issueStatus: "fixed", verificationState: "passed",
    entries: [workflowEntry("revision_started"), workflowEntry("manual_review_failed"), workflowEntry("manual_review_passed")] }));
  render(<ManuscriptIssueReview {...props()} archived />);
  const history = await screen.findByRole("region", { name: "修订与人工复核记录" });
  expect(within(history).getAllByRole("listitem")[0].textContent).toContain("人工复核：通过");
  expect(button("重新打开问题").disabled).toBe(true);
  expect(api.flush).not.toHaveBeenCalled();
});

it("切章期间迟到的保存不再触发凭证读取", async () => {
  let finish!: (value: boolean) => void;
  api.flush.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = render(<ManuscriptIssueReview {...props()} />);
  view.unmount();
  await act(async () => finish(true));
  expect(api.read).not.toHaveBeenCalled();
});

it("通过后原来的下一条移章，回到当前筛选，不把别的问题自动当作下一条", async () => {
  const current = issue({ status: "in_progress", severity: "critical" });
  const next = issue({ id: "second", title: "预定下一条" });
  const rest = issue({ id: "third", title: "同章另一条" });
  api.list.mockResolvedValueOnce({ rounds: [round], issues: [current, next, rest] })
    .mockResolvedValueOnce({ rounds: [round], issues: [issue({ status: "fixed" }), { ...next, chapterId: "ch2" }, rest] });
  api.novelReviewWorkflowSnapshot.mockResolvedValueOnce(workflowSnapshot({
    issueStatus: "in_progress", activeCycleNo: 1, currentCycleNo: 1, verificationState: "in_progress",
  })).mockResolvedValue(workflowSnapshot({ issueRevision: 2, issueStatus: "fixed", verificationState: "passed" }));
  api.novelReviewWorkflowReview.mockResolvedValue(workflowResult("manual_review_passed", 2));
  const editor = createRef<HTMLTextAreaElement>();
  render(<>
    <ManuscriptSelectionActions chapter={chapter} editor={editor} draft={body} readOnly={false} disabled={false}
      flush={flush} onNotice={vi.fn()} onResume={api.resume} onOpenIssue={vi.fn()} onLocateIssue={api.locate} />
    <textarea ref={editor} defaultValue={body} />
  </>);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByRole("button", { name: /修订与复核 灯的颜色/ }));
  fireEvent.click(await screen.findByRole("button", { name: "记录复核" }));
  fireEvent.click(screen.getByRole("combobox", { name: "复核结果" }));
  fireEvent.click(await screen.findByRole("option", { name: "通过并关闭问题" }));
  fireEvent.change(screen.getByLabelText("人工复核结论"), { target: { value: "已复核" } });
  fireEvent.click(button("确认通过并关闭"));
  await waitFor(() => expect(button("继续下一条").disabled).toBe(false));
  fireEvent.click(button("继续下一条"));
  expect((await screen.findByRole("alert")).textContent).toContain("下一条已不在当前结果");
  expect(screen.getByText("同章另一条")).toBeTruthy();
  expect(api.locate).not.toHaveBeenCalled();
  expect(api.resume).not.toHaveBeenCalled();
});
