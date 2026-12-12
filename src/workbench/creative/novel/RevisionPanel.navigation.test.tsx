/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revisionFixture, revisionListFixture } from "./revisionCliFixtures";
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
  it("无审校问题时按所选章发起审校，归档后隐藏创建入口", async () => {
    const navigateTo = vi.fn();
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([], []));
    const view = render(<RevisionPanel {...props()} navigateTo={navigateTo} />);
    const entry = await screen.findByRole<HTMLButtonElement>("button", { name: "新建本章审校" });
    await waitFor(() => expect(entry.disabled).toBe(false));
    fireEvent.click(entry);
    expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "review", newRoundChapterId: "ch1" });
    view.rerender(<RevisionPanel {...props()} archived navigateTo={navigateTo} />);
    expect(screen.queryByRole("button", { name: "新建本章审校" })).toBeNull();
  });

  it("正文定位请求等待章节加载并按 ID 进入同名章节的版本页", async () => {
    let resolve!: (value: unknown) => void;
    api.novelChapterList.mockReturnValue(new Promise((done) => { resolve = done; }));
    api.novelManuscriptRevisionList.mockImplementation(async (_projectId, id) => ({
      chapter: { ...revisionListFixture().chapter, id, title: "同名章节" },
      revisions: [revisionFixture({ chapterId: id })],
    }));
    api.novelManuscriptRevisionDiff.mockResolvedValue({ from: {}, to: {}, stats: { equal: 0, added: 0, removed: 0, changed: 0 }, lines: [] });
    const onNavigationConsumed = vi.fn();
    render(<RevisionPanel {...props()} onNavigationConsumed={onNavigationConsumed}
      navigationRequest={{ id: "revision-nav", createdAt: Date.now(), target: { moduleId: "revisions", chapterId: "ch2" } }} />);
    expect(screen.queryByRole("button", { name: "新建快照" })).toBeNull();
    expect(screen.queryByRole("button", { name: "创建首个快照" })).toBeNull();
    resolve({ chapters: ["ch1", "ch2"].map((id) => ({ id, projectId: "p1", title: "同名章节", volumeId: null, wordCount: 4 })) });
    await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1", "ch2", "r1", null));
    expect(screen.getAllByRole("button", { name: "同名章节" })[1].getAttribute("aria-current")).toBe("true");
    expect(onNavigationConsumed).toHaveBeenCalledTimes(1);
    expect(onNavigationConsumed).toHaveBeenCalledWith("revision-nav");
  });

  it("从审校等待目标章的快照，再按原始 ID 对比修订前后版本", async () => {
    const p = props({ navigateTo: vi.fn() });
    const onNavigationConsumed = vi.fn();
    let resolveChapter!: (value: ReturnType<typeof revisionListFixture>) => void;
    api.novelManuscriptRevisionList.mockImplementation((_projectId, chapterId) => chapterId === "ch2"
      ? new Promise(resolve => { resolveChapter = resolve; })
      : Promise.resolve({ ...revisionListFixture(), revisions: [] }));
    api.novelManuscriptRevisionDiff.mockResolvedValue({
      from: {}, to: {}, stats: { equal: 0, added: 0, removed: 0, changed: 0 }, lines: [],
    });
    render(<RevisionPanel {...p} onNavigationConsumed={onNavigationConsumed}
      navigationRequest={{ id: "review-comparison", createdAt: Date.now(), target: {
        moduleId: "revisions", chapterId: "ch2", comparison: { beforeId: "before", afterId: "after" },
        returnTo: { moduleId: "review", issueId: "issue-1" },
      } }} />);
    await waitFor(() => expect(api.novelManuscriptRevisionList).toHaveBeenCalledWith("p1", "ch2"));
    expect(onNavigationConsumed).not.toHaveBeenCalled();
    const detail = revisionListFixture();
    resolveChapter({ ...detail, chapter: { ...detail.chapter, id: "ch2", title: "第二章" },
      revisions: [revisionFixture({ id: "after", chapterId: "ch2", revisionNo: 4 }),
        revisionFixture({ id: "unrelated", chapterId: "ch2", revisionNo: 3 }),
        revisionFixture({ id: "before", chapterId: "ch2", revisionNo: 1 })] });
    await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1", "ch2", "before", "after"));
    expect(onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("review-comparison");
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "版本对比" }));
    fireEvent.click(screen.getByRole("button", { name: "返回审校问题" }));
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "review", issueId: "issue-1" });
  });

  it("从连续性复查指定旧快照，与当前正文对比后返回同一次观察", async () => {
    const p = props({ navigateTo: vi.fn() });
    const returnTo = { moduleId: "continuity" as const, findingId: "finding", observationId: "old-observation" };
    api.novelManuscriptRevisionList.mockResolvedValue({
      ...revisionListFixture(), revisions: [revisionFixture({ id: "latest" }), revisionFixture({ id: "checked" })],
    });
    api.novelManuscriptRevisionDiff.mockResolvedValue({
      from: {}, to: {}, stats: { equal: 0, added: 0, removed: 0, changed: 0 }, lines: [],
    });
    render(<RevisionPanel {...p} navigationRequest={{ id: "history-compare", createdAt: Date.now(), target: {
      moduleId: "revisions", chapterId: "ch1", comparison: { beforeId: "checked", afterId: null }, returnTo,
    } }} />);
    await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1", "ch1", "checked", null));
    fireEvent.click(await screen.findByRole("button", { name: "返回连续性发现" }));
    expect(p.navigateTo).toHaveBeenCalledWith(returnTo);
  });

  it("指定快照已经删除时提示原对比不可用，不从其他版本补齐", async () => {
    const p = props();
    const onNavigationConsumed = vi.fn();
    api.novelManuscriptRevisionList.mockResolvedValue({
      ...revisionListFixture(), revisions: [revisionFixture({ id: "survivor" })],
    });
    api.novelManuscriptRevisionDiff.mockResolvedValue({
      from: {}, to: {}, stats: { equal: 0, added: 0, removed: 0, changed: 0 }, lines: [],
    });
    render(<RevisionPanel {...p} onNavigationConsumed={onNavigationConsumed}
      navigationRequest={{ id: "missing-comparison", createdAt: Date.now(), target: {
        moduleId: "revisions", chapterId: "ch1", comparison: { beforeId: "gone", afterId: "survivor" },
      } }} />);
    await waitFor(() => expect(onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("missing-comparison"));
    expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("版本已不可用"));
    expect(api.novelManuscriptRevisionDiff).not.toHaveBeenCalledWith("p1", "ch1", "gone", "survivor");
    expect(api.novelManuscriptRevisionDiff).not.toHaveBeenCalledWith("p1", "ch1", "survivor", "survivor");
  });

  it.each([
    ["missing", "p1", Date.now(), "目标章节已不存在或不属于当前项目"],
    ["ch2", "other-project", Date.now(), "目标章节已不存在或不属于当前项目"],
    ["ch2", "p1", 0, "章节版本定位请求已过期"],
  ] as const)("无效或过期定位安全消费，不按标题猜章节：%s / %s", async (chapterId, owner, createdAt, message) => {
    api.novelChapterList.mockResolvedValue({ chapters: ["ch1", ...(owner === "p1" ? ["ch2"] : [])].map((id, sortOrder) => ({
      id, projectId: "p1", title: "同名章节", volumeId: null, sortOrder, wordCount: 4,
      createdAt: "2026-12-06", updatedAt: "2026-12-06",
    })) });
    const p = props();
    const onNavigationConsumed = vi.fn();
    render(<RevisionPanel {...p} onNavigationConsumed={onNavigationConsumed}
      navigationRequest={{ id: "bad-nav", createdAt, target: { moduleId: "revisions", chapterId } }} />);
    await waitFor(() => expect(onNavigationConsumed).toHaveBeenCalledWith("bad-nav"));
    expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining(message));
    expect(api.novelManuscriptRevisionList).not.toHaveBeenCalledWith("p1", "ch2");
  });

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
