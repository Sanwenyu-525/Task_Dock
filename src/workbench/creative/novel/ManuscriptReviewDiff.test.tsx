/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptIssueReview } from "./ManuscriptIssueReview";
import { ManuscriptReviewDiff } from "./ManuscriptReviewDiff";
import { ManuscriptReviewDiffView } from "./ManuscriptReviewDiffView";
import type { NovelRevisionDiff } from "./manuscriptTypes";
import { issue } from "./reviewCliFixtures";
import { workflowAfter, workflowBefore, workflowEntry, workflowSnapshot } from "./reviewWorkflowFixtures";

const api = vi.hoisted(() => ({ diff: vi.fn(), read: vi.fn(), workflow: vi.fn() }));
vi.mock("./manuscriptIpc", () => ({ novelManuscriptRevisionDiff: api.diff }));
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: api.read }));
vi.mock("./reviewWorkflowIpc", () => ({ novelReviewWorkflowSnapshot: api.workflow }));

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
  comparison: { kind: "history", before: workflowBefore, after: workflowAfter } as const,
  currentHash: "body-c", onClose: vi.fn(),
};
const active = { kind: "active", before: workflowBefore, after: null } as const;
const button = (name: string) => screen.getByRole("button", { name });
const list = () => screen.findByRole("list", { name: "正文差异" });

beforeEach(() => {
  vi.resetAllMocks();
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
