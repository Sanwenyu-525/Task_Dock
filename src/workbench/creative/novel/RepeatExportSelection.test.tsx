/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NovelExportDetail } from "./exportIpc";
import { novelChapterList } from "./ipc";
import { NovelExportSelectionDialog } from "./NovelExportSelectionDialog";

vi.mock("./ipc", () => ({ novelChapterList: vi.fn(), novelVolumeList: async () => ({ volumes: [] }) }));
const history: NovelExportDetail = {
  record: { id: "old", projectId: "p", projectName: "书", fileName: "样章.txt", filePath: "", relativePath: "",
    scopeKind: "selection", createdAt: "2026-12-01T00:00:00Z", createdBy: "user", format: "txt", encoding: "utf-8",
    chapterCount: 2, byteCount: 8, wordCount: 2, contentSha256: "hash", fileExists: false },
  chapters: ["a", "b"].map((chapterId, position) => ({
    chapterId, position, volumeId: "v", volumeTitle: "原卷", chapterTitle: "同名章",
    wordCount: 1, charCount: 1, revisionId: "rev-" + chapterId, revisionNo: 1, contentSha256: chapterId,
  })),
};
const chapters = ["b", "other", "a"].map((id, sortOrder) => ({
  id, projectId: "p", sortOrder, volumeId: null, title: id === "a" ? "修订后章名" : "同名章",
  createdAt: "", updatedAt: "", wordCount: 2,
}));
const submit = () => screen.getByRole<HTMLButtonElement>("button", { name: "导出所选章节 TXT" });
const props = { open: true, busy: false, projectId: "p", error: "", onExport: vi.fn(async () => true),
  onClose: vi.fn(), repeatFrom: history };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(novelChapterList).mockResolvedValue({ chapters, truncated: false });
});
afterEach(cleanup);

it("只沿用原 ID，改名仍选中，当前目录顺序优先，允许手动调整", async () => {
  render(<NovelExportSelectionDialog {...props} />);
  const renamed = await screen.findByRole<HTMLInputElement>("checkbox", { name: /修订后章名/ });
  expect(renamed.checked).toBe(true);
  expect(screen.getAllByRole("checkbox", { name: /同名章/ })).toHaveLength(1);
  fireEvent.click(submit());
  expect(props.onExport).toHaveBeenCalledWith(["b", "a"]);
  fireEvent.click(renamed);
  fireEvent.click(submit());
  expect(props.onExport).toHaveBeenLastCalledWith(["b"]);
});

it("缺失原章须先确认，不能用当前同名章代替", async () => {
  vi.mocked(novelChapterList).mockResolvedValue({ chapters: chapters.slice(1), truncated: false });
  render(<NovelExportSelectionDialog {...props} />);
  await screen.findByText(/原卷.*同名章/);
  expect(submit().disabled).toBe(true);
  fireEvent.click(submit());
  expect(props.onExport).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: /确认/ }));
  fireEvent.click(submit());
  expect(props.onExport).toHaveBeenCalledExactlyOnceWith(["a"]);
});

it("取消后普通选章从空选择开始", async () => {
  const view = render(<NovelExportSelectionDialog {...props} />);
  await waitFor(() => expect(submit().disabled).toBe(false));
  view.rerender(<NovelExportSelectionDialog {...props} open={false} />);
  view.rerender(<NovelExportSelectionDialog {...props} repeatFrom={undefined} />);
  await screen.findByRole("button", { name: "查看待交付清单" });
  expect(screen.queryAllByRole("checkbox", { checked: true })).toHaveLength(0);
  expect(submit().disabled).toBe(true);
});
