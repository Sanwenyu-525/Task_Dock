/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { props, round, snapshotOf } from "./reviewCliFixtures";
import { revisionListFixture } from "./revisionCliFixtures";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelReviewSnapshot: vi.fn(),
  novelManuscriptRevisionList: vi.fn(), novelManuscriptRevisionGet: vi.fn(), novelManuscriptRevisionDiff: vi.fn(),
  novelManuscriptRevisionCreate: vi.fn(), novelManuscriptRevisionRestore: vi.fn(), novelManuscriptRevisionDelete: vi.fn(),
}));
vi.mock("./ipc", () => api);
import { RevisionPanel } from "./RevisionPanel";

const volumes = [{ id: "v", projectId: "p1", title: "第一卷", sortOrder: 0, createdAt: "t", updatedAt: "t" }];
const chapters = Array.from({ length: 5001 }, (_, index) => ({
  id: `ch${index}`, projectId: "p1", volumeId: "v", title: index === 5000 ? "第五千零一章 终章" : `第 ${index + 1} 章 片段`,
  wordCount: 1, sortOrder: index, createdAt: "t", updatedAt: "t",
}));

beforeEach(() => {
  vi.resetAllMocks();
  api.novelVolumeList.mockResolvedValue({ volumes });
  api.novelChapterList.mockImplementation(async (_projectId: string, page?: { offset: number; limit: number }) => {
    const offset = page?.offset ?? 0;
    const rows = chapters.slice(offset, offset + (page?.limit ?? 5000));
    return { chapters: rows, truncated: offset + rows.length < chapters.length,
      ...(offset === 0 ? { volumes, pageTokens: ["p1", "p2", "p3", "p4", "p5"] } : {}) };
  });
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], []));
  api.novelManuscriptRevisionList.mockImplementation(async (_projectId: string, chapterId: string) => ({
    chapter: { ...revisionListFixture().chapter, ...chapters.find(row => row.id === chapterId) }, revisions: [],
  }));
});
afterEach(cleanup);

it("从正文末章进入修订时目录定位末页，版本正文仍按需读取，并能回到相同章", async () => {
  const openManuscriptChapter = vi.fn();
  const consumed = vi.fn();
  render(<RevisionPanel {...props()} openManuscriptChapter={openManuscriptChapter} onNavigationConsumed={consumed}
    navigationRequest={{ id: "tail", createdAt: Date.now(), target: { moduleId: "revisions", chapterId: "ch5000" } }} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "第五千零一章 终章" }).getAttribute("aria-current")).toBe("true"));
  expect(screen.getByText("第 51 / 51 页")).toBeTruthy();
  expect(document.querySelectorAll(".novel-rev-chapter-row").length).toBeLessThanOrEqual(100);
  expect(consumed).toHaveBeenCalledExactlyOnceWith("tail");
  expect(api.novelManuscriptRevisionGet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "回正文" }));
  expect(openManuscriptChapter).toHaveBeenCalledWith("ch5000");
});

it("全书章号与卷名搜索复用正文规则，翻页和折叠保留选章与全卷计数", async () => {
  render(<RevisionPanel {...props()} />);
  await screen.findByRole("button", { name: "第 1 章 片段" });
  const search = screen.getByLabelText("搜索章节");
  fireEvent.change(search, { target: { value: "5001" } });
  expect(screen.getByRole("button", { name: "第五千零一章 终章" })).toBeTruthy();
  expect(document.querySelectorAll(".novel-rev-chapter-row")).toHaveLength(1);
  expect(screen.getByText("5001 章")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "第五千零一章 终章" }));
  await waitFor(() => expect(api.novelManuscriptRevisionList).toHaveBeenLastCalledWith("p1", "ch5000"));
  fireEvent.change(search, { target: { value: "第一卷" } });
  expect(document.querySelectorAll(".novel-rev-chapter-row").length).toBeLessThanOrEqual(100);
  fireEvent.click(screen.getByRole("button", { name: "目录最后一页" }));
  expect(screen.getByRole("button", { name: "第五千零一章 终章" }).getAttribute("aria-current")).toBe("true");
  fireEvent.change(search, { target: { value: "" } });
  const volume = screen.getByRole("button", { name: "第一卷 5001 章" });
  fireEvent.click(volume);
  expect(document.querySelectorAll(".novel-rev-chapter-row")).toHaveLength(0);
  fireEvent.change(search, { target: { value: "5001" } });
  expect(screen.getByRole("button", { name: "第五千零一章 终章" }).getAttribute("aria-current")).toBe("true");
  expect(api.novelManuscriptRevisionGet).not.toHaveBeenCalled();
});
