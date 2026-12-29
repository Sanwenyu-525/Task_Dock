/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptChapterMergeHistory } from "./ManuscriptChapterMergeHistory";
import type { ManuscriptChapterMergeRecord } from "./manuscriptChapterMergeIpc";
import { ManuscriptChapterMergeHistoryDialog } from "./ManuscriptChapterMergeHistoryDialog";
import type { NovelManuscriptRevisionDetail } from "./revisionsReview";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
const record: ManuscriptChapterMergeRecord = {
  id: "merge-1", projectId: "p1", targetChapterId: "target", sourceChapterId: "source",
  targetTitle: "同名章", sourceTitle: "同名章", targetVolumeTitle: "第一卷", sourceVolumeTitle: "第二卷",
  targetBeforeRevisionId: "target-before", sourceBeforeRevisionId: "source-before", targetAfterRevisionId: "target-after",
  separator: "\n\n", joinOffsetScalar: 12, joinOffsetUtf16: 13, createdAt: "2026-12-08T12:00:00Z",
};
beforeEach(() => { vi.resetAllMocks(); invoke.mockResolvedValue([record]); });
afterEach(cleanup);

it("列表只读元数据，按章和固定 revision 精确打开三种旧版，同名章节不混淆", async () => {
  const onOpenRevision = vi.fn();
  render(<ManuscriptChapterMergeHistory projectId="p1" chapterId="target" onOpenRevision={onOpenRevision} />);
  await screen.findByText("来源原位置：第二卷 / 同名章（只读保留）");
  expect(screen.getByText("目标原位置：第一卷 / 同名章")).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("novel_chapter_merge_list", { projectId: "p1", chapterId: "target" });
  fireEvent.click(screen.getByRole("button", { name: "查看来源原文" }));
  expect(onOpenRevision).toHaveBeenLastCalledWith("source", "source-before");
  fireEvent.click(screen.getByRole("button", { name: "查看目标合章前" }));
  expect(onOpenRevision).toHaveBeenLastCalledWith("target", "target-before");
  fireEvent.click(screen.getByRole("button", { name: "查看目标合章后" }));
  expect(onOpenRevision).toHaveBeenLastCalledWith("target", "target-after");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("未提供宿主回查时显示真实章与版本 ID，不制造可点击的入口", async () => {
  render(<ManuscriptChapterMergeHistory projectId="p1" chapterId="target" />);
  expect(await screen.findByText("source-before")).toBeTruthy();
  expect(screen.getByText("target-before")).toBeTruthy(); expect(screen.getByText("target-after")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull(); expect(screen.queryByRole("link")).toBeNull();
});

it("读取失败明确报错并可重试，不冒充没有历史", async () => {
  invoke.mockRejectedValueOnce(new Error("历史暂不可读"));
  render(<ManuscriptChapterMergeHistory projectId="p1" chapterId="target" />);
  expect((await screen.findByRole("alert")).textContent).toContain("历史暂不可读");
  expect(screen.queryByText("本章还没有合章记录。")).toBeNull();
  invoke.mockResolvedValue([]); fireEvent.click(screen.getByRole("button", { name: "重试读取合章记录" }));
  expect(await screen.findByText("本章还没有合章记录。")).toBeTruthy();
});

it("换章不展示迟到历史，刷新与卸载均淘汰旧请求", async () => {
  let resolve!: (rows: ManuscriptChapterMergeRecord[]) => void;
  invoke.mockReturnValueOnce(new Promise<ManuscriptChapterMergeRecord[]>(done => { resolve = done; })).mockResolvedValue([]);
  const view = render(<ManuscriptChapterMergeHistory projectId="p1" chapterId="target" />);
  view.rerender(<ManuscriptChapterMergeHistory projectId="p2" chapterId="other" refreshKey={1} />);
  await screen.findByText("本章还没有合章记录。");
  await act(async () => resolve([record]));
  expect(screen.queryByText(/来源原位置/)).toBeNull();
  view.rerender(<ManuscriptChapterMergeHistory projectId="p2" chapterId="other" refreshKey={2} />);
  await screen.findByText("本章还没有合章记录。"); expect(invoke).toHaveBeenCalledTimes(3);
  view.unmount();
});

const prior: ManuscriptChapterMergeRecord = {
  ...record, id: "previous", targetChapterId: "source", sourceChapterId: "ancestor", sourceTitle: "更早的来源",
  targetBeforeRevisionId: "prior-target-before", targetAfterRevisionId: "prior-target-after", sourceBeforeRevisionId: "prior-source-before",
};

it("递归历史保留真实祖先且不要求祖先记录与当前章节同名或同ID", async () => {
  invoke.mockResolvedValue([prior, record]);
  const select = vi.fn();
  render(<ManuscriptChapterMergeHistory projectId="p1" chapterId="target" onOpenRevision={select} />);
  const ancestor = await screen.findByRole("article", { name: "更早的来源 合入 同名章" });
  fireEvent.click(within(ancestor).getByRole("button", { name: "查看来源原文" }));
  expect(select).toHaveBeenCalledExactlyOnceWith("ancestor", "prior-source-before");
});

it.each([
  { kind: "foreign", rows: [{ ...record, projectId: "p2" }] },
  { kind: "unrelated", rows: [{ ...prior, targetChapterId: "unrelated" }, record] },
  { kind: "duplicate", rows: [record, record] },
])("身份或祖先链不一致的历史响应（$kind）不展示且不伪造空历史", async ({ rows }) => {
  invoke.mockResolvedValue(rows);
  render(<ManuscriptChapterMergeHistory projectId="p1" chapterId="target" onOpenRevision={vi.fn()} />);
  expect((await screen.findByRole("alert")).textContent).toContain("无法读取合章记录");
  expect(screen.queryByRole("button", { name: "查看来源原文" })).toBeNull();
  expect(screen.queryByText("本章还没有合章记录。")).toBeNull();
});

const revision: NovelManuscriptRevisionDetail = {
  id: "source-before", projectId: "p1", chapterId: "source", revisionNo: 3, wordCount: 4, charCount: 4,
  contentSha256: "sha-source", source: "manual", note: "", createdBy: "author", createdAt: "2026-12-08T10:00:00Z",
  matchesCurrent: false, content: "合成旧版正文",
};

it("同一弹窗内打开版本、读取失败时精确重试、返回保留列表与触发焦点", async () => {
  invoke.mockResolvedValueOnce([record]).mockRejectedValueOnce(new Error("历史版本暂不可读")).mockResolvedValueOnce(revision);
  render(<ManuscriptChapterMergeHistoryDialog projectId="p1" chapterId="target" onClose={vi.fn()} />);
  const entry = await screen.findByRole("button", { name: "查看来源原文" });
  entry.focus(); fireEvent.click(entry);
  expect((await screen.findByRole("alert")).textContent).toContain("历史版本暂不可读");
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "查看来源原文" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取本版本" }));
  expect((await screen.findByLabelText("合章历史版本正文")).textContent).toBe(revision.content);
  expect(invoke.mock.calls).toEqual([
    ["novel_chapter_merge_list", { projectId: "p1", chapterId: "target" }],
    ["novel_manuscript_revision_get", { projectId: "p1", revisionId: revision.id }],
    ["novel_manuscript_revision_get", { projectId: "p1", revisionId: revision.id }],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "返回合章记录" }));
  expect(screen.getByRole("button", { name: "查看来源原文" })).toBe(entry);
  expect(document.activeElement).toBe(entry);
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("版本响应身份不符可重试但不显示错误正文；项目/章节切换清掉旧 reader", async () => {
  let complete!: (value: NovelManuscriptRevisionDetail) => void;
  invoke.mockResolvedValueOnce([record]).mockResolvedValueOnce({ ...revision, chapterId: "different-source" })
    .mockReturnValueOnce(new Promise<NovelManuscriptRevisionDetail>(resolve => { complete = resolve; }))
    .mockResolvedValueOnce([]);
  const onClose = vi.fn();
  const view = render(<ManuscriptChapterMergeHistoryDialog projectId="p1" chapterId="target" onClose={onClose} />);
  fireEvent.click(await screen.findByRole("button", { name: "查看来源原文" }));
  expect((await screen.findByRole("alert")).textContent).toContain("此版本与原合章记录不符");
  expect(screen.queryByLabelText("合章历史版本正文")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取本版本" }));
  view.rerender(<ManuscriptChapterMergeHistoryDialog projectId="p2" chapterId="other" onClose={onClose} />);
  await screen.findByText("本章还没有合章记录。");
  await act(async () => complete(revision));
  expect(screen.queryByLabelText("合章历史版本正文")).toBeNull();
  expect(screen.queryByRole("button", { name: "返回合章记录" })).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith("novel_chapter_merge_list", { projectId: "p2", chapterId: "other" });
});
