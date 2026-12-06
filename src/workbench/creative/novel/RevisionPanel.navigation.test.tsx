/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revisionListFixture } from "./revisionCliFixtures";
import { issue, props, round, snapshotOf } from "./reviewCliFixtures";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelReviewSnapshot: vi.fn(),
  novelManuscriptRevisionList: vi.fn(), novelManuscriptRevisionGet: vi.fn(),
  novelManuscriptRevisionDiff: vi.fn(), novelManuscriptRevisionCreate: vi.fn(),
  novelManuscriptRevisionRestore: vi.fn(), novelManuscriptRevisionDelete: vi.fn(),
  novelManuscriptRevisionPreview: vi.fn(),
}));
vi.mock("./ipc", () => api);

import { RevisionPanel } from "./RevisionPanel";

beforeEach(() => {
  vi.resetAllMocks();
  api.novelChapterList.mockResolvedValue({ chapters: ["ch1", "ch2"].map((id, sortOrder) => ({
    id, projectId: "p1", title: id === "ch1" ? "第一章" : "第二章", volumeId: null,
    wordCount: 4, sortOrder, createdAt: "2026-12-06", updatedAt: "2026-12-06",
  })) });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue()]));
  api.novelManuscriptRevisionList.mockImplementation(async (_projectId, id) => ({
    chapter: { ...revisionListFixture().chapter, id, title: id === "ch1" ? "第一章" : "第二章" },
    revisions: [],
  }));
});
afterEach(cleanup);

describe("修订跨模块导航", () => {
  it("选中第二章后回正文携带第二章，不退回普通模块切换", async () => {
    const openManuscriptChapter = vi.fn();
    const p = props();
    render(<RevisionPanel {...p} openManuscriptChapter={openManuscriptChapter} />);
    fireEvent.click(await screen.findByRole("button", { name: "第二章" }));
    fireEvent.click(screen.getByRole("button", { name: "回正文" }));
    expect(openManuscriptChapter).toHaveBeenCalledWith("ch2");
    expect(p.switchModule).not.toHaveBeenCalled();
  });

  it("空正文的写作入口也定位当前章", async () => {
    api.novelManuscriptRevisionList.mockResolvedValue({
      chapter: { ...revisionListFixture().chapter, wordCount: 0 }, revisions: [],
    });
    const openManuscriptChapter = vi.fn();
    render(<RevisionPanel {...props()} openManuscriptChapter={openManuscriptChapter} />);
    fireEvent.click(await screen.findByRole("button", { name: "去正文写作" }));
    expect(openManuscriptChapter).toHaveBeenCalledWith("ch1");
  });

  it("全书无章时传空目标，保留正文创建入口", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    const openManuscriptChapter = vi.fn();
    render(<RevisionPanel {...props()} openManuscriptChapter={openManuscriptChapter} />);
    fireEvent.click(await screen.findByRole("button", { name: "去正文写作" }));
    expect(openManuscriptChapter).toHaveBeenCalledWith(null);
  });

  it("未注入章节定位时只承诺打开模块并提示手动选择", async () => {
    const p = props();
    render(<RevisionPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开正文模块" }));
    expect(p.switchModule).toHaveBeenCalledWith("manuscript");
    expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("选择当前修订的章节"));
    expect(screen.queryByRole("button", { name: "回正文" })).toBeNull();
  });

  it("问题行携带实际问题 ID，总览入口只打开审校模块", async () => {
    const p = props({ navigateTo: vi.fn() });
    render(<RevisionPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "review", issueId: "issue-1" });
    expect(p.switchModule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "打开审校" }));
    expect(p.switchModule).toHaveBeenCalledWith("review");
  });

  it("缺少问题定位接口时明确提示只打开模块", async () => {
    const p = props();
    render(<RevisionPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
    expect(p.switchModule).toHaveBeenCalledWith("review");
    expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("选择该问题"));
  });

  it("切换项目而新章节尚未读取时不暴露旧章节返回入口", async () => {
    const openManuscriptChapter = vi.fn();
    const p = props();
    const view = render(<RevisionPanel {...p} openManuscriptChapter={openManuscriptChapter} />);
    await screen.findByRole("button", { name: "回正文" });
    api.novelChapterList.mockReturnValue(new Promise(() => {}));
    view.rerender(<RevisionPanel {...p} projectId="p2" openManuscriptChapter={openManuscriptChapter} />);
    await waitFor(() => expect(screen.queryByRole("button", { name: "回正文" })).toBeNull());
    expect(openManuscriptChapter).not.toHaveBeenCalled();
  });
});
