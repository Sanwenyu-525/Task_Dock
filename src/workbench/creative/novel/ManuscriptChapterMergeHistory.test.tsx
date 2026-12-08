/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptChapterMergeHistory } from "./ManuscriptChapterMergeHistory";
import type { ManuscriptChapterMergeRecord } from "./manuscriptChapterMergeIpc";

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
