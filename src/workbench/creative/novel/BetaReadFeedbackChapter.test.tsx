/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NovelBetaReadPanel } from "./NovelBetaReadPanel";
import type { NovelExportDetail } from "./exportIpc";
import { novelBetaReadFeedbackCreate } from "./betaReadIpc";

vi.mock("./betaReadIpc", () => ({
  novelBetaReadSnapshot: async () => ({ rounds: [{ id: "r", projectId: "p", exportId: "e", reader: "甲", createdAt: "" }], feedback: [] }),
  novelBetaReadFeedbackCreate: vi.fn(async (_project, _round, chapterId, title, body) => ({
    id: "saved", projectId: "p", roundId: "r", chapterId, title, body, createdAt: "", sourceAvailable: true,
  })),
}));
vi.mock("./reviewIpc", () => ({ novelReviewSnapshot: async () => ({ rounds: [], issues: [] }) }));
vi.mock("./ipc", () => ({ novelChapterList: async () => ({ chapters: [], truncated: false }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function open(count: number) {
  const edition: NovelExportDetail = {
    record: { id: "e", projectId: "p", projectName: "书", fileName: "书.txt", filePath: "书.txt",
      relativePath: "书.txt", fileExists: true, createdAt: "", format: "txt", encoding: "utf-8", createdBy: "user",
      byteCount: 100, wordCount: count, chapterCount: count, contentSha256: "hash" },
    chapters: Array.from({ length: count }, (_, position) => ({
      position, chapterId: "c" + position, chapterTitle: position === count - 1 ? "第十二章 回声" : "回声",
      volumeId: "v", volumeTitle: position === count - 1 ? "终卷" : "首卷", revisionId: "r" + position,
      revisionNo: 3, contentSha256: "hash", wordCount: 1, charCount: 1,
    })),
  };
  render(<NovelBetaReadPanel projectId="p" archived={false} exportDetail={edition} />);
  const picker = await screen.findByRole("combobox", { name: "反馈章节" });
  fireEvent.click(picker);
  return picker;
}

it("长篇按稿内序号、章号和卷名检索，按清单末章 ID 保存，不借用现稿目录", async () => {
  const picker = await open(5002);
  const options = () => within(screen.getByRole("listbox", { name: "反馈章节" })).getAllByRole("option");
  expect(options()).toHaveLength(50);
  for (const value of ["终卷", "第12章", "5002", "稿内第 5002 项"]) {
    fireEvent.change(picker, { target: { value } });
    expect(options()).toHaveLength(1);
    expect(options()[0].textContent).toContain("稿内第 5002 项 · 终卷 / 第十二章 回声 · v3");
  }
  fireEvent.click(options()[0]);
  fireEvent.change(screen.getByLabelText("反馈标题（必填）"), { target: { value: "时间" } });
  fireEvent.change(screen.getByLabelText("反馈原文（必填）"), { target: { value: "转折" } });
  fireEvent.click(screen.getByRole("button", { name: "保存原始反馈" }));
  await waitFor(() => expect(novelBetaReadFeedbackCreate).toHaveBeenCalledExactlyOnceWith("p", "r", "c5001", "时间", "转折"));
});

it("裸数字同时保留稿内位置和原始章号，精确位置不混入同号章", async () => {
  const picker = await open(50);
  fireEvent.change(picker, { target: { value: "12" } });
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.change(picker, { target: { value: "稿内第12项" } });
  expect(screen.getByRole("option").textContent).toContain("稿内第 12 项");
  fireEvent.change(picker, { target: { value: "整份交付稿" } });
  expect(screen.getByRole("option").textContent).toContain("不绑定章节");
});
