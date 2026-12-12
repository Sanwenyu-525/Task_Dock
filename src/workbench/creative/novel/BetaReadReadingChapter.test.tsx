/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BetaReadOriginalReader } from "./BetaReadOriginalReader";
import { novelBetaReadOriginalGet, type BetaReadOriginal } from "./betaReadIpc";

vi.mock("./betaReadIpc", () => ({ novelBetaReadOriginalGet: vi.fn() }));
const chapters = Array.from({ length: 102 }, (_, position) => ({
  position, chapterTitle: "同名章", chapterId: `c${position}`, volumeId: "v", volumeTitle: "第二卷",
  revisionId: `r${position}`, revisionNo: 1, contentSha256: "hash", wordCount: 2, charCount: 2,
}));
const original: BetaReadOriginal = {
  roundId: "round", exportId: "export", chapterId: "c101", chapterTitle: "同名章",
  revisionId: "r101", revisionNo: 1, contentSha256: "hash", chapterState: "active",
  currentChapterTitle: "新章名", mergedTargetChapterId: null, content: "试读原稿", readFrom: "snapshot", unavailableReason: null,
};
const props = { projectId: "p", roundId: "round", chapters, initialReadingChapterId: "c101", defaultOpen: true };
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("修稿返回恢复第二页的选读章，切换同名章时现稿入口跟随选择", async () => {
  vi.mocked(novelBetaReadOriginalGet).mockImplementation(async (_, roundId, chapterId) => ({ ...original, roundId, chapterId }));
  const open = vi.fn();
  render(<BetaReadOriginalReader {...props} renderChapterAction={id => <button onClick={() => open(id)}>现稿 {id}</button>} />);
  fireEvent.click(await screen.findByRole("button", { name: "现稿 c101" }));
  expect(open).toHaveBeenLastCalledWith("c101");
  expect(novelBetaReadOriginalGet).toHaveBeenCalledExactlyOnceWith("p", "round", "c101");
  const chapter = screen.getByRole("combobox", { name: "交付原稿章节" });
  expect(chapter.textContent).toContain("稿内第 102 项");
  fireEvent.click(chapter);
  fireEvent.click(screen.getByRole("option", { name: /稿内第 101 项/ }));
  fireEvent.click(await screen.findByRole("button", { name: "现稿 c100" }));
  expect(open).toHaveBeenLastCalledWith("c100");
  expect(screen.queryByRole("button", { name: "现稿 c101" })).toBeNull();
});

it.each([{ chapterState: "deleted" }, { chapterState: "merged", mergedTargetChapterId: "c100" },
  { chapterId: "c100" }, { roundId: "other" }] as const)("原章已失效或响应不对应本次选读时不提供现稿入口 %j", async change => {
  vi.mocked(novelBetaReadOriginalGet).mockResolvedValue({ ...original, ...change });
  const action = vi.fn(() => <button>现稿</button>);
  render(<BetaReadOriginalReader {...props} renderChapterAction={action} />);
  await screen.findByRole("article", { name: "交付原稿正文" });
  expect(action).not.toHaveBeenCalled();
});
