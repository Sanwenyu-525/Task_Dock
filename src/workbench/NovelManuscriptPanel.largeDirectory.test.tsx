/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NovelChapterSummary, NovelVolume } from "../lib/bridge";

const api = vi.hoisted(() => ({
  novelVolumeList: vi.fn(), novelChapterList: vi.fn(), novelChapterGet: vi.fn(),
  novelVolumeSave: vi.fn(), novelChapterSave: vi.fn(), novelChapterSaveContent: vi.fn(),
}));
vi.mock("../lib/bridge", () => {
  Object.assign(api, {
    novelDraftInboxList: vi.fn(async () => ({ items: [] })),
    novelMobileIntakeList: vi.fn(async () => ({ items: [], nextCursor: null })),
    novelMobileCompanionGet: vi.fn(async () => null),
    novelMobileCompanionPush: vi.fn(async () => ({
      generatedAt: 0,
      pushedAt: 0,
      counts: { characters: 0, locations: 0, worldview: 0, timeline: 0, reviewIssues: 0 },
      changes: [],
    })),
    novelMobileReviewResolve: vi.fn(async () => ({ issueId: "", status: "fixed", pushedAt: 0, changes: [] })),
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
  });
  return api;
});
vi.mock("../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
vi.mock("./creative/novel/ChapterContextPanel", () => ({ ChapterContextPanel: () => null }));
vi.mock("./creative/novel/ManuscriptDirectoryActionDialog", () => ({ ManuscriptDirectoryActionDialog: () => null }));
vi.mock("./creative/novel/ChapterWordGoal", () => ({ ChapterWordGoal: () => null }));
vi.mock("./creative/novel/ChapterResearchPanel", () => ({ ChapterResearchHistory: () => null, ChapterResearchPanel: () => null }));
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";

const stamp = "2026-12-09T00:00:00Z";
const volumes: NovelVolume[] = [
  { id: "last-volume", projectId: "p", title: "第二卷", sortOrder: 2, createdAt: stamp, updatedAt: stamp },
  { id: "first-volume", projectId: "p", title: "第一卷", sortOrder: 1, createdAt: stamp, updatedAt: stamp },
];
const chapters: NovelChapterSummary[] = Array.from({ length: 5001 }, (_, index) => ({
  id: `chapter-${index}`, projectId: "p", title: index === 5000 ? "终章·未分卷" : `长篇章节 ${index + 1}`,
  volumeId: index < 4998 ? "first-volume" : index < 5000 ? "last-volume" : null,
  wordCount: 1, sortOrder: index < 4998 ? index : index - 4998, createdAt: stamp, updatedAt: stamp,
}));
const props = { projectId: "p", archived: false, onNotice: vi.fn() };
const editor = (index: number) => screen.findByLabelText<HTMLTextAreaElement>(`${chapters[index].title}正文`);
const directoryTitles = () => Array.from(document.querySelectorAll(".manuscript-chapter-title")).map(row => row.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.novelVolumeList.mockResolvedValue({ volumes });
  api.novelChapterList.mockImplementation(async (_projectId: string, page?: { offset: number; limit: number }) => {
    const offset = page?.offset ?? 0;
    const rows = chapters.slice(offset, offset + (page?.limit ?? 5000));
    return { chapters: rows, truncated: offset + rows.length < chapters.length,
      ...(offset === 0 ? { volumes, pageTokens: ["p1", "p2", "p3", "p4", "p5"] } : {}) };
  });
  api.novelChapterGet.mockImplementation(async (id: string) => ({
    chapter: { ...chapters.find(row => row.id === id), content: `正文 ${id}`, contentSha256: id },
  }));
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe("正文长篇目录", () => {
  it("目录混入其他项目章节时不读取正文，重试后恢复本项目目录", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [chapters[0], { ...chapters[1], projectId: "other" }] });
    render(<NovelManuscriptPanel {...props} initialChapterId="chapter-0" />);
    const error = await screen.findByTestId("manuscript-tree-error");
    expect(api.novelChapterGet).not.toHaveBeenCalled();
    api.novelChapterList.mockResolvedValue({ chapters: [chapters[0]] });
    fireEvent.click(within(error).getByRole("button", { name: "重试" }));
    await editor(0);
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).toEqual(["chapter-0"]);
  });

  it("5001章正常入口可搜索最后一章，过滤、翻页均不提前读取正文", async () => {
    render(<NovelManuscriptPanel {...props} initialChapterId="chapter-0" />);
    await editor(0);
    expect(api.novelChapterList.mock.calls.length).toBeGreaterThan(1);
    expect(document.querySelectorAll(".manuscript-chapter").length).toBeLessThanOrEqual(100);
    expect(api.novelChapterGet).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "目录最后一页" }));
    expect(directoryTitles()).toContain("终章·未分卷");
    expect(api.novelChapterGet).toHaveBeenCalledTimes(1);
    const input = screen.getByRole("searchbox", { name: "搜索卷名或章节名" });
    fireEvent.change(input, { target: { value: "终章" } });
    expect(directoryTitles()).toEqual(["终章·未分卷"]);
    expect(api.novelChapterGet).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "终章·未分卷" }));
    await editor(5000);
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).toEqual(["chapter-0", "chapter-5000"]);
    expect((screen.getByRole("button", { name: "下一章" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "清除目录搜索" }));
    await waitFor(() => expect(directoryTitles()).toContain("终章·未分卷"));
    expect((screen.getByRole("button", { name: "定位当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    expect((await editor(5000)).value).toBe("正文 chapter-5000");
    fireEvent.click(screen.getByRole("button", { name: "目录第一页" }));
    expect(directoryTitles()[0]).toBe("长篇章节 1");
    fireEvent.click(screen.getByRole("button", { name: "定位当前章节" }));
    expect(directoryTitles()).toContain("终章·未分卷");
    expect(api.novelChapterGet).toHaveBeenCalledTimes(2);
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("末章深链和重开均定位目录页，上一下一章使用卷序并跨页定位", async () => {
    const view = render(<NovelManuscriptPanel {...props} initialChapterId="chapter-5000" />);
    await editor(5000);
    await waitFor(() => expect(directoryTitles()).toContain("终章·未分卷"));
    expect(screen.getByText("第 51 / 51 页")).toBeTruthy();
    expect(document.querySelectorAll(".manuscript-chapter").length).toBeLessThanOrEqual(100);
    view.unmount();
    render(<NovelManuscriptPanel {...props} />);
    await editor(5000);
    expect(directoryTitles()).toContain("终章·未分卷");
    fireEvent.click(screen.getByRole("button", { name: "上一章" }));
    await editor(4999);
    fireEvent.click(screen.getByRole("button", { name: "上一章" }));
    await editor(4998);
    fireEvent.click(screen.getByRole("button", { name: "上一章" }));
    await editor(4997);
    await waitFor(() => expect(screen.getByRole("button", { name: "长篇章节 4998" }).getAttribute("aria-current")).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "下一章" }));
    await editor(4998);
    expect(directoryTitles()).toContain("长篇章节 4999");
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("卷标题命中全卷仍分页，结果按真实卷章顺序，章序不因窗口改变", async () => {
    render(<NovelManuscriptPanel {...props} initialChapterId="chapter-0" />);
    await editor(0);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索卷名或章节名" }), { target: { value: "第一卷" } });
    expect(directoryTitles()[0]).toBe("长篇章节 1");
    expect(document.querySelectorAll(".manuscript-chapter").length).toBeLessThanOrEqual(100);
    fireEvent.click(screen.getByRole("button", { name: "目录最后一页" }));
    expect(directoryTitles().at(-1)).toBe("长篇章节 4998");
    fireEvent.click(screen.getByRole("button", { name: "清除目录搜索" }));
    fireEvent.click(screen.getByRole("button", { name: "目录下一页" }));
    expect(document.querySelector(".manuscript-chapter-index")?.textContent).toBe("100");
    expect(api.novelChapterGet).toHaveBeenCalledTimes(1);
  });
});
