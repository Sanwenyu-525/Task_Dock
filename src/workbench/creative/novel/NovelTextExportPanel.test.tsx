/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelTextExportPanel } from "./NovelTextExportPanel";
import type { NovelExportDetail } from "./exportIpc";
import * as api from "./exportIpc";

vi.mock("./exportIpc", () => ({
  novelExportList: vi.fn(), novelExportGet: vi.fn(), novelExportCreate: vi.fn(), novelExportOpen: vi.fn(),
}));
vi.mock("./NovelBetaReadPanel", () => ({
  NovelBetaReadPanel: ({ exportDetail, initialFeedbackId }: { exportDetail: NovelExportDetail; initialFeedbackId?: string }) => (
    <p>{`试读副本 ${exportDetail.record.id} / ${initialFeedbackId ?? "未指定反馈"}`}</p>
  ),
}));

const detail: NovelExportDetail = {
  record: { id: "batch", projectId: "p", projectName: "书", fileName: "书.txt", filePath: "D:/exports/书.txt",
    relativePath: "novel-exports/p/batch/书.txt", fileExists: true, createdAt: "2026-12-06T08:00:00Z",
    format: "txt", encoding: "utf-8", createdBy: "user", byteCount: 50, wordCount: 6, chapterCount: 1, contentSha256: "file-hash" },
  chapters: [{ position: 0, chapterTitle: "初见", volumeId: "vol", volumeTitle: "春", chapterId: "c", revisionId: "v2", revisionNo: 2,
    contentSha256: "hash", wordCount: 6, charCount: 8 }],
};
const props = { projectId: "p", archived: false, hasChapters: true, readGeneration: 1, onExported: vi.fn() };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.novelExportList).mockResolvedValue({ items: [detail.record], total: 1, truncated: false });
  vi.mocked(api.novelExportGet).mockResolvedValue(detail);
  vi.mocked(api.novelExportCreate).mockResolvedValue(detail);
  vi.mocked(api.novelExportOpen).mockResolvedValue();
});
afterEach(cleanup);

it("一次导出展示真实路径、版本和可重开的记录，双击只提交一次", async () => {
  render(<NovelTextExportPanel {...props} />);
  const button = screen.getByRole("button", { name: "导出全书 TXT" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText("已导出 1 章")).toBeTruthy();
  expect(api.novelExportCreate).toHaveBeenCalledTimes(1);
  const saved = screen.getByRole("region", { name: "导出详情" });
  expect(within(saved).getByText("v2")).toBeTruthy();
  expect(within(saved).getByText(detail.record.filePath)).toBeTruthy();
  fireEvent.click(within(saved).getByRole("button", { name: "打开 TXT 文件" }));
  expect(await screen.findByText("已请求系统打开 书.txt")).toBeTruthy();
  expect(api.novelExportOpen).toHaveBeenCalledWith("p", "batch");
});

it("归档后可查旧文件的版本，文件丢失时保留清单", async () => {
  vi.mocked(api.novelExportGet).mockResolvedValue({ ...detail, record: { ...detail.record, fileExists: false } });
  render(<NovelTextExportPanel {...props} archived />);
  expect((screen.getByRole("button", { name: "导出全书 TXT" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "导出记录（1）" }));
  fireEvent.click(await screen.findByRole("button", { name: /书\.txt/ }));
  expect(await screen.findByText(/原位置未找到文件/)).toBeTruthy();
  expect(screen.getByText("v2")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "打开 TXT 文件" })).toBeNull();
});

it("零章和失败均不给出成功记录，作者可以重新尝试", async () => {
  vi.mocked(api.novelExportCreate).mockRejectedValueOnce(new Error("文件创建失败"));
  const view = render(<NovelTextExportPanel {...props} hasChapters={false} />);
  const button = screen.getByRole("button", { name: "导出全书 TXT" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  view.rerender(<NovelTextExportPanel {...props} />);
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("文件创建失败");
  expect(screen.queryByText("已导出 1 章")).toBeNull();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByText("已导出 1 章")).toBeTruthy());
});

it("审校回跳按原导出 ID 读取历史，不要求该批次在当前历史分页", async () => {
  vi.mocked(api.novelExportList).mockResolvedValue({ items: [], total: 0, truncated: false });
  const onNavigationConsumed = vi.fn();
  render(<NovelTextExportPanel {...props} onNavigationConsumed={onNavigationConsumed} navigationRequest={{
    id: "back-to-feedback", createdAt: Date.now(),
    target: { moduleId: "publish", exportId: "batch", betaReadFeedbackId: "feedback-1" },
  }} />);
  expect(await screen.findByText("试读副本 batch / feedback-1")).toBeTruthy();
  expect(api.novelExportGet).toHaveBeenCalledExactlyOnceWith("p", "batch");
  expect(onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("back-to-feedback");
});

it("拒绝放弃试读草稿时，同页收起和切换导出都保留当前试读副本", async () => {
  const confirmModuleLeave = vi.fn().mockResolvedValue(false);
  render(<NovelTextExportPanel {...props} confirmModuleLeave={confirmModuleLeave} />);
  fireEvent.click(await screen.findByRole("button", { name: "导出记录（1）" }));
  fireEvent.click(await screen.findByRole("button", { name: /书\.txt/ }));
  fireEvent.click(await screen.findByRole("button", { name: "试读反馈" }));
  expect(await screen.findByText("试读副本 batch / 未指定反馈")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "收起试读反馈" }));
  fireEvent.click(screen.getByRole("button", { name: /书\.txt/ }));
  await waitFor(() => expect(confirmModuleLeave).toHaveBeenCalledTimes(2));
  expect(api.novelExportGet).toHaveBeenCalledTimes(1);
  expect(screen.getByText("试读副本 batch / 未指定反馈")).toBeTruthy();
});
