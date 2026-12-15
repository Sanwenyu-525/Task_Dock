/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptIssueReview } from "./ManuscriptIssueReview";
import { ManuscriptReviewDiff } from "./ManuscriptReviewDiff";
import { ManuscriptReviewDiffView } from "./ManuscriptReviewDiffView";
import { ManuscriptSelectionActions } from "./ManuscriptSelectionActions";
import type { NovelRevisionDiff } from "./manuscriptTypes";
import { reviewDiffRange } from "./reviewEvidenceLocation";
import { issue, round } from "./reviewCliFixtures";
import { workflowAfter, workflowBefore, workflowEntry, workflowSnapshot } from "./reviewWorkflowFixtures";

const api = vi.hoisted(() => ({ diff: vi.fn(), read: vi.fn(), workflow: vi.fn(), issues: vi.fn() }));
vi.mock("./manuscriptIpc", () => ({ novelManuscriptRevisionDiff: api.diff }));
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: api.read }));
vi.mock("./reviewWorkflowIpc", () => ({ novelReviewWorkflowSnapshot: api.workflow }));
vi.mock("./reviewIpc", () => ({ novelReviewSnapshot: api.issues }));

const from = { ...workflowBefore, label: "原文", wordCount: 2, charCount: 2 };
const to = { ...from, ...workflowAfter };
const current = { ...to, revisionId: null, revisionNo: null };
const diff: NovelRevisionDiff = {
  from, to, stats: { equal: 1, added: 0, removed: 0, changed: 1 },
  lines: [
    { kind: "equal", oldLine: 1, newLine: 1, oldText: "相同首行", newText: "相同首行" },
    { kind: "changed", oldLine: 2, newLine: 2, oldText: "暖黄", newText: "冷白" },
  ],
};
const props = {
  projectId: "p1", chapterId: "ch1", chapterTitle: "第一章", issueTitle: "灯光",
  issueId: "issue-1", issueRevision: 1,
  comparison: { kind: "history", before: workflowBefore, after: workflowAfter } as const,
  currentHash: "body-c", onClose: vi.fn(),
};
const active = { kind: "active", before: workflowBefore, after: null } as const;
const button = (name: string) => screen.getByRole("button", { name });
const list = () => screen.findByRole("list", { name: "正文差异" });

beforeEach(() => {
  vi.resetAllMocks();
  api.workflow.mockResolvedValue(workflowSnapshot({ currentEvidence: { ...workflowAfter, willCreateSnapshot: false } }));
  api.diff.mockResolvedValue(diff);
  api.read.mockResolvedValue({ chapter: { id: "ch1", projectId: "p1", content: "新稿", contentSha256: "body-b" } });
});
afterEach(cleanup);

it("只读正文可从原复核记录对比两份快照，返回时不重新保存或关闭本章复核", async () => {
  const flush = vi.fn(), close = vi.fn();
  api.workflow.mockResolvedValue(workflowSnapshot({ issueStatus: "fixed", verificationState: "passed",
    currentEvidence: { ...workflowAfter, willCreateSnapshot: false }, entries: [workflowEntry("manual_review_passed")] }));
  render(<ManuscriptIssueReview chapterTitle="第一章" issue={issue({ status: "fixed" })}
    draft="新稿" flush={{ current: flush }} archived onClose={close} />);
  fireEvent.click(await screen.findByRole("button", { name: "查看修订前后差异" }));
  expect((await list()).textContent).toContain("修改后 · 新稿第 2 行冷白");
  expect(screen.getByText("修订前 · 第 1 版 → 复核时 · 第 2 版")).toBeTruthy();
  expect(api.diff).toHaveBeenCalledExactlyOnceWith("p1", "ch1", "before-1", "after-2");
  fireEvent.click(button("返回复核"));
  expect(screen.getByRole("dialog", { name: "本章修订与复核" })).toBeTruthy();
  expect(flush).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("问题绑定版与本轮修前稿不同，各自使用正确的版本，目标都是当前已保存正文", async () => {
  api.workflow.mockResolvedValue(workflowSnapshot({ issueStatus: "in_progress", currentCycleNo: 1, activeCycleNo: 1,
    verificationState: "in_progress", currentEvidence: { ...workflowAfter, willCreateSnapshot: false },
    entries: [workflowEntry("revision_started")] }));
  api.diff.mockResolvedValueOnce({ ...diff, from: { ...from, revisionNo: 7, revisionId: "bound" }, to: current })
    .mockResolvedValueOnce({ ...diff, to: current });
  render(<ManuscriptIssueReview chapterTitle="第一章" draft="新稿" flush={{ current: async () => true }} archived={false}
    issue={issue({ revisionId: "bound", revisionNo: 7, status: "in_progress" })} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "对比第 7 版与当前正文" }));
  await list();
  expect(screen.getByText("问题绑定稿 · 第 7 版 → 当前已保存正文")).toBeTruthy();
  fireEvent.click(button("返回复核"));
  fireEvent.click(button("查看本轮修订差异"));
  await list();
  expect(api.diff.mock.calls).toEqual([["p1", "ch1", "bound", null], ["p1", "ch1", "before-1", null]]);
});

it.each([{ from: { ...from, revisionId: "wrong" } }, { from: { ...from, contentSha256: "wrong" } },
  { to: { ...to, revisionNo: 5 } }, { to: { ...to, contentSha256: "wrong" } }, { to: current }])(
  "任一快照与凭证不符都不得显示差异或误报一致 %o", async patch => {
    api.diff.mockResolvedValue({ ...diff, ...patch });
    render(<ManuscriptReviewDiff {...props} />);
    expect((await screen.findByRole("alert")).textContent).toContain("不一致");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText("内容一致")).toBeNull();
  },
);

it("跨章历史比较不请求正文，缺失的修后快照不能回退到当前稿", async () => {
  render(<ManuscriptReviewDiff {...props} comparison={{ ...props.comparison, after: { ...workflowAfter, chapterId: "ch2" } }} />);
  expect((await screen.findByRole("alert")).textContent).toContain("缺少本章快照");
  expect(api.diff).not.toHaveBeenCalled();
});

it("读失败可以重试，底层已有新稿时拒绝旧选择，重新核对后才允许查看", async () => {
  api.diff.mockRejectedValueOnce(new Error("快照读取失败")).mockResolvedValue({ ...diff, to: current });
  const view = render(<ManuscriptReviewDiff {...props} comparison={active} />);
  await screen.findByText(/快照读取失败/);
  fireEvent.click(button("重试对比"));
  await screen.findByText(/稿件与所选版本不一致/);
  view.rerender(<ManuscriptReviewDiff {...props} comparison={active} currentHash="body-b" />);
  await list();
  view.rerender(<ManuscriptReviewDiff {...props} comparison={active} currentHash={null} />);
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("正文已变化");
});

it("关闭对比后迟到的结果不能替换重新打开的历史稿", async () => {
  let resolve!: (value: NovelRevisionDiff) => void;
  api.diff.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const view = render(<ManuscriptReviewDiff {...props} comparison={active} />);
  view.unmount();
  render(<ManuscriptReviewDiff {...props} />);
  await list();
  await act(async () => resolve({ ...diff, to: current }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(await list()).toBeTruthy();
});

it("分页只渲染改动行，保留增删行号、空行、Unicode 及键盘焦点", async () => {
  const lines: NovelRevisionDiff["lines"] = Array.from({ length: 20 }, (_, i) => ({ ...diff.lines[1], oldLine: i + 1, newLine: i + 1 }));
  lines.push({ kind: "removed", oldLine: 21, newLine: null, oldText: "", newText: "" },
    { kind: "added", oldLine: null, newLine: 21, oldText: "", newText: "🌧𠮷舟" });
  render(<ManuscriptReviewDiffView beforeLabel="第一版" afterLabel="第二版"
    diff={{ ...diff, lines: [diff.lines[0], ...lines], stats: { equal: 1, added: 1, removed: 1, changed: 20 } }} />);
  const changes = await list();
  expect(within(changes).getAllByRole("listitem")).toHaveLength(20);
  expect(changes.textContent).not.toContain("相同首行");
  fireEvent.click(button("正文差异下一页"));
  expect(document.activeElement).toBe(changes);
  expect(changes.textContent).toContain("删除 · 原文第 21 行（空行）");
  expect(changes.textContent).toContain("新增 · 新稿第 21 行🌧𠮷舟");
  expect(button("正文差异下一页")).toHaveProperty("disabled", true);
  fireEvent.click(button("正文差异上一页"));
  expect(within(changes).getAllByRole("listitem")).toHaveLength(20);
});

const chapter = { projectId: "p1", id: "ch1", contentSha256: "body-b", content: "相同首行\n冷白" };

it("按新稿行号定位重复文字，正确换算 CRLF、空行和 UTF-16 坐标", () => {
  const text = "𠮷舟🌊\r\n\r\n𠮷舟🌊";
  const lines = text.split("\n").map((newText, i) => ({ ...diff.lines[1], newLine: i + 1, newText }));
  expect(reviewDiffRange(text, lines, lines[0])).toEqual({ start: 0, end: 5 });
  expect(reviewDiffRange(text, lines, lines[1])).toEqual({ start: 6, end: 6 });
  expect(reviewDiffRange(text, lines, lines[2])).toEqual({ start: 7, end: 12 });
  expect(reviewDiffRange(text, lines.slice(1), lines[2])).toBeNull();
  expect(reviewDiffRange(text + "改动", lines, lines[0])).toBeNull();
});

it("连续删除行指向同一个空选区，章首与章末不吞掉相邻正文", () => {
  const removed = { ...diff.lines[1], kind: "removed" as const, newLine: null, newText: "" };
  const lines = [removed, diff.lines[0], { ...removed }, { ...removed }, diff.lines[1], { ...removed }];
  expect(reviewDiffRange(chapter.content, lines, lines[0])).toEqual({ start: 0, end: 0 });
  for (const i of [2, 3]) expect(reviewDiffRange(chapter.content, lines, lines[i])).toEqual({ start: 5, end: 5 });
  expect(reviewDiffRange(chapter.content, lines, lines[5])).toEqual({ start: 7, end: 7 });
  expect(reviewDiffRange(chapter.content, lines, lines[1])).toBeNull();
});

it("复核历史不按旧行号定位，也不读取现稿", async () => {
  render(<ManuscriptReviewDiff {...props} onLocate={vi.fn()} />);
  expect(within(await list()).queryByRole("button", { name: /^定位/ })).toBeNull();
  expect(api.read).not.toHaveBeenCalled();
});

it("点击定位后校验最新稿件，再把本次选区交还编辑器", async () => {
  api.diff.mockResolvedValue({ ...diff, to: current });
  api.read.mockResolvedValue({ chapter });
  const locate = vi.fn().mockReturnValue(true);
  render(<ManuscriptReviewDiff {...props} comparison={active} currentHash="body-b" onLocate={locate} />);
  await list();
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.click(button("定位正文第 2 行"));
  await waitFor(() => expect(locate).toHaveBeenCalledExactlyOnceWith(chapter.content, { start: 5, end: 7 }));
  expect(api.read).toHaveBeenCalledExactlyOnceWith("ch1");
  expect(api.workflow).toHaveBeenCalledExactlyOnceWith("p1", "issue-1");
});

it.each([{ issueRevision: 2 }, { currentEvidence: null },
  { currentEvidence: { ...workflowAfter, chapterId: "ch2", willCreateSnapshot: false } }])(
  "原章正文未变时也要拒绝已改绑或更新的问题 %o", async patch => {
    api.diff.mockResolvedValue({ ...diff, to: current });
    api.read.mockResolvedValue({ chapter });
    api.workflow.mockResolvedValue(workflowSnapshot(patch));
    const locate = vi.fn().mockReturnValue(true);
    render(<ManuscriptReviewDiff {...props} comparison={active} currentHash="body-b" onLocate={locate} />);
    await list();
    fireEvent.click(button("定位正文第 2 行"));
    expect((await screen.findByRole("alert")).textContent).toContain("未跳转");
    expect(locate).not.toHaveBeenCalled();
  },
);

it.each([{ id: "ch2" }, { projectId: "p2" }, { contentSha256: "external" }, { content: "另一行\n冷白" }])(
  "拒绝跨章、跨书或已过期的差异，保留当前窗口 %o", async patch => {
    api.diff.mockResolvedValue({ ...diff, to: current });
    api.read.mockResolvedValue({ chapter: { ...chapter, ...patch } });
    const locate = vi.fn();
    render(<ManuscriptReviewDiff {...props} comparison={active} currentHash="body-b" onLocate={locate} />);
    await list();
    fireEvent.click(button("定位正文第 2 行"));
    expect((await screen.findByRole("alert")).textContent).toContain("未跳转");
    expect(locate).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  },
);

it("关闭差异窗口后迟到的正文回读不能再移动光标", async () => {
  let finish!: (value: unknown) => void;
  api.diff.mockResolvedValue({ ...diff, to: current });
  api.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const locate = vi.fn();
  const view = render(<ManuscriptReviewDiff {...props} comparison={active} currentHash="body-b" onLocate={locate} />);
  await list();
  fireEvent.click(button("定位正文第 2 行"));
  expect(button("定位正文第 2 行")).toHaveProperty("disabled", true);
  view.unmount();
  await act(async () => finish({ chapter }));
  expect(locate).not.toHaveBeenCalled();
});

it("空章的编辑器尚未挂载时，删除处可以从章首恢复写作并保留来源问题", async () => {
  const onLocateIssue = vi.fn(), onResume = vi.fn();
  api.issues.mockResolvedValue({ rounds: [round], issues: [issue({ status: "in_progress" })] });
  api.read.mockResolvedValue({ chapter: { ...chapter, content: "" } });
  api.workflow.mockResolvedValue(workflowSnapshot({ issueStatus: "in_progress", activeCycleNo: 1, currentCycleNo: 1,
    currentEvidence: { ...workflowAfter, willCreateSnapshot: false }, entries: [workflowEntry("revision_started")] }));
  api.diff.mockResolvedValue({ ...diff, to: current, lines: [
    { ...diff.lines[1], oldLine: 1, newLine: 1, newText: "" },
    { ...diff.lines[1], kind: "removed", newLine: null, newText: "" },
  ] });
  render(<ManuscriptSelectionActions chapter={{ ...chapter, title: "本章", volumeId: null }} editor={{ current: null }}
    draft="" emptyGuide disabled={false} readOnly={false} flush={{ current: async () => true }}
    onResume={onResume} onLocateIssue={onLocateIssue} onOpenIssue={vi.fn()} onNotice={vi.fn()} />);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByRole("button", { name: /^修订与复核 灯/ }));
  fireEvent.click(await screen.findByRole("button", { name: "查看本轮修订差异" }));
  fireEvent.click(await screen.findByRole("button", { name: "定位原文第 2 行的删除处" }));
  await waitFor(() => expect(onResume).toHaveBeenCalledWith({ start: 0, end: 0, text: "" }));
  expect(onLocateIssue).toHaveBeenCalledWith("ch1", "issue-1");
  expect(screen.queryByRole("dialog")).toBeNull();
});
