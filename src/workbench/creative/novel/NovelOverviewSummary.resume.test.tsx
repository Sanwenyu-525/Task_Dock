/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelOverviewStats: vi.fn(), novelProjectGoalSave: vi.fn(), novelChapterList: vi.fn(),
  novelChapterRecentList: vi.fn(), novelVolumeList: vi.fn(), novelStoryPlanningSummary: vi.fn(), novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(), novelTimelineRecentEvents: vi.fn() }));
vi.mock("./ipc", () => api);
import { NovelOverviewSummary } from "./NovelOverviewSummary";
import { overviewStatsFixture } from "./novelOverviewFixtures";
const local = { id: "local", projectId: "p1", volumeId: null, title: "上次手写的第三章", wordCount: 3, sortOrder: 2, createdAt: "2026-12-01", updatedAt: "2026-12-01" };
const remote = { ...local, id: "remote", title: "Agent 刚更新的首章", sortOrder: 0, updatedAt: "2026-12-06" };
const key = "taskdock.novel.manuscript.resume:p1";
const props = { projectId: "p1", archived: false, itemsStatus: "ready" as const, onNotice: vi.fn(), onOpenModule: vi.fn(), onOpenManuscript: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  api.novelOverviewStats.mockResolvedValue(overviewStatsFixture({ volumes: 0, chapters: 2, words: 6,
    lastChapter: { chapterId: remote.id, title: remote.title, volumeTitle: "", wordCount: 3, updatedAt: remote.updatedAt } }));
  api.novelChapterList.mockResolvedValue({ chapters: [remote, local], truncated: false });
  api.novelChapterRecentList.mockResolvedValue({ chapters: [remote], truncated: false });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelStoryPlanningSummary.mockResolvedValue({ brief: null, outlineNodes: 0, plotlines: 0 });
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0, truncated: false });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0, filteredTotal: 0, truncated: false, kindCounts: { total: 0 } });
  api.novelTimelineRecentEvents.mockResolvedValue([]);
});
afterEach(() => { cleanup(); localStorage.clear(); });

it("继续创作优先显示本机上次写作章节，外部最近保存不会劫持续写位置", async () => {
  localStorage.setItem(key, JSON.stringify({ chapterId: local.id, start: 2, end: 2, direction: "none", scrollTop: 100 }));
  render(<NovelOverviewSummary {...props} />);
  const section = screen.getByLabelText("继续创作");
  expect(await within(section).findByText(local.title)).toBeTruthy();
  expect(section.compareDocumentPosition(screen.getByLabelText("全书数据摘要")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getAllByLabelText("继续创作")).toHaveLength(1);
  expect(within(section).getByText("上次写作")).toBeTruthy();
  fireEvent.click(within(section).getByRole("button", { name: /打开正文/ }));
  expect(props.onOpenManuscript).toHaveBeenCalledExactlyOnceWith(local.id);
});

it("统计先返回而本机续写章仍待确认时禁用继续，章节回读后才允许精确打开", async () => {
  let finish!: (value: { chapters: typeof local[]; truncated: boolean }) => void;
  api.novelChapterList.mockReturnValue(new Promise<{ chapters: typeof local[]; truncated: boolean }>((resolve) => { finish = resolve; }));
  localStorage.setItem(key, JSON.stringify({ chapterId: local.id, start: 2, end: 2, direction: "none", scrollTop: 100 }));
  render(<NovelOverviewSummary {...props} />);
  await waitFor(() => expect(screen.getByTestId("novel-stat-chapters").textContent).toContain("2"));
  const section = screen.getByLabelText("继续创作");
  expect(within(section).getByText("正在读取上次写作位置…")).toBeTruthy();
  expect(within(section).queryByText(remote.title)).toBeNull();
  const pending = within(section).getByRole("button", { name: "读取中…" }) as HTMLButtonElement;
  expect(pending.disabled).toBe(true);
  fireEvent.click(pending);
  expect(props.onOpenManuscript).not.toHaveBeenCalled();
  await act(async () => { finish({ chapters: [remote, local], truncated: false }); });
  expect(await within(section).findByText(local.title)).toBeTruthy();
  const ready = within(section).getByRole("button", { name: /打开正文/ }) as HTMLButtonElement;
  expect(ready.disabled).toBe(false);
  fireEvent.click(ready);
  expect(props.onOpenManuscript).toHaveBeenCalledExactlyOnceWith(local.id);
});

it("已有草稿企划但缺梗概时提示补充，不把已建企划说成不存在", async () => {
  api.novelStoryPlanningSummary.mockResolvedValue({ brief: { projectId: "p1", title: "潮汐档案", status: "draft", premise: "", logline: "", genre: [], tone: "" }, outlineNodes: 1, plotlines: 0 });
  render(<NovelOverviewSummary {...props} />);
  expect(await screen.findByText("故事企划已建立，补充一句话梗概，让概览先立住整本书的方向。")).toBeTruthy();
  expect(screen.queryByText("还没有故事企划。补一句话梗概，让概览先立住整本书的方向。")).toBeNull();
});

it("本机记录的章节已删除时回退真实最近保存，不跨项目猜章节", async () => {
  localStorage.setItem(key, JSON.stringify({ chapterId: "deleted", start: 0, end: 0, direction: "none", scrollTop: 0 }));
  render(<NovelOverviewSummary {...props} />);
  const section = screen.getByLabelText("继续创作");
  expect(await within(section).findByText(remote.title)).toBeTruthy();
  expect(within(section).getByText("最近保存")).toBeTruthy();
  fireEvent.click(within(section).getByRole("button", { name: /打开正文/ }));
  expect(props.onOpenManuscript).toHaveBeenCalledExactlyOnceWith(remote.id);
});
