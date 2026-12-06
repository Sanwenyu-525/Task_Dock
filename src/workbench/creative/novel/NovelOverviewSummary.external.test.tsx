// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { overviewStatsFixture } from "./novelOverviewFixtures";

const api = vi.hoisted(() => ({ novelOverviewStats: vi.fn(), novelProjectGoalSave: vi.fn(),
  novelChapterList: vi.fn(), novelChapterRecentList: vi.fn(), novelVolumeList: vi.fn(),
  novelStoryPlanningSummary: vi.fn(), novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(),
  novelTimelineRecentEvents: vi.fn() }));
const visibility = vi.hoisted(() => ({ visible: true }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => visibility.visible }));
import { NovelOverviewSummary } from "./NovelOverviewSummary";

function stats(revision = 1, targetWords: number | null = 100000) {
  return overviewStatsFixture({ volumes: 0, chapters: 0, words: 0, characters: 0, locations: 0, worldviews: 0,
    recentChapters: 0, recentWords: 0, lastChapter: null, targetWords, targetUpdatedAt: null, goalRevision: revision });
}
const props = { projectId: "p1", projectName: "书名", projectNote: "", archived: false,
  itemsStatus: "ready" as const, onOpenManuscript: vi.fn() };
let operationId = 0;
function publish(kind = "novel.project_goal", projectId = "p1", status: AgentOperation["status"] = "committed") {
  act(() => useAgentOperationsStore.setState({ recent: [{ id: `overview-${++operationId}`,
    resourceKind: kind, projectId, status } as AgentOperation] }));
}
beforeEach(() => {
  vi.clearAllMocks(); visibility.visible = true; operationId = 0;
  useAgentOperationsStore.setState({ recent: [] });
  api.novelOverviewStats.mockResolvedValue(stats());
  api.novelProjectGoalSave.mockResolvedValue({ ok: true });
  api.novelChapterList.mockResolvedValue({ chapters: [], truncated: false });
  api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelStoryPlanningSummary.mockResolvedValue({ brief: null, outlineNodes: 0, plotlines: 0 });
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0, limit: 20, offset: 0, truncated: false });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0, filteredTotal: 0, limit: 20, offset: 0, truncated: false, kindCounts: { total: 0, location: 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 } });
  api.novelTimelineRecentEvents.mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("外部清除目标后自动刷新概览，不再显示旧完成率", async () => {
  render(<NovelOverviewSummary {...props} />);
  await screen.findByRole("button", { name: "修改目标" });
  api.novelOverviewStats.mockResolvedValue(stats(2, null));
  publish();
  await screen.findByRole("button", { name: "设置目标" });
  expect(screen.getByText("未设置目标，设置后才显示完成率")).toBeTruthy();
  expect(api.novelOverviewStats).toHaveBeenCalledTimes(2);
});

it("外部修改保留目标草稿，保存与清除都携带开始编辑的版本，取消后才采用新版本", async () => {
  render(<NovelOverviewSummary {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "修改目标" }));
  fireEvent.change(screen.getByLabelText("全书目标字数"), { target: { value: "456789" } });
  api.novelOverviewStats.mockResolvedValue(stats(2, 200000));
  publish();
  await screen.findByText(/目标已被外部修改/);
  expect((screen.getByLabelText("全书目标字数") as HTMLInputElement).value).toBe("456789");
  api.novelProjectGoalSave.mockRejectedValue(new Error("版本冲突"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await screen.findByText("版本冲突");
  expect(api.novelProjectGoalSave).toHaveBeenLastCalledWith("p1", 456789, 1);
  fireEvent.click(screen.getByRole("button", { name: "清除目标" }));
  await waitFor(() => expect(api.novelProjectGoalSave).toHaveBeenLastCalledWith("p1", 0, 1));
  await waitFor(() => expect(screen.getByRole("button", { name: "取消" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  fireEvent.click(screen.getByRole("button", { name: "修改目标" }));
  expect((screen.getByLabelText("全书目标字数") as HTMLInputElement).value).toBe("200000");
  api.novelProjectGoalSave.mockResolvedValue({ ok: true });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(api.novelProjectGoalSave).toHaveBeenLastCalledWith("p1", 200000, 2));
});

it("仅编辑过的目标拦截离开，明确放弃或取消后清除草稿", async () => {
  render(<NovelOverviewSummary {...props} />);
  const edit = await screen.findByRole("button", { name: "修改目标" });
  fireEvent.click(edit);
  expect(dirtyModuleGuard()).toBeNull();
  fireEvent.change(screen.getByLabelText("全书目标字数"), { target: { value: "456789" } });
  const guard = dirtyModuleGuard();
  expect(guard?.label()).toBe("全书字数目标");
  act(() => { guard?.discard(); });
  expect(dirtyModuleGuard()).toBeNull();
  expect(screen.queryByLabelText("全书目标字数")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "修改目标" }));
  expect((screen.getByLabelText("全书目标字数") as HTMLInputElement).value).toBe("100000");
  fireEvent.change(screen.getByLabelText("全书目标字数"), { target: { value: "456789" } });
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(dirtyModuleGuard()).toBeNull();
  expect(api.novelProjectGoalSave).not.toHaveBeenCalled();
});

it("切项目期间旧保存失败不能污染新项目，也不能让新项目表单一直忙碌", async () => {
  const view = render(<NovelOverviewSummary {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "修改目标" }));
  let reject!: (error: Error) => void;
  api.novelProjectGoalSave.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  view.rerender(<NovelOverviewSummary {...props} projectId="p2" />);
  fireEvent.click(await screen.findByRole("button", { name: "修改目标" }));
  await act(async () => { reject(new Error("旧项目保存失败")); });
  expect(screen.queryByText("旧项目保存失败")).toBeNull();
  expect(screen.getByRole("button", { name: "保存" }).hasAttribute("disabled")).toBe(false);
});

it("缺失目标版本时禁止写入，输入法组合期间 Enter 不提交", async () => {
  api.novelOverviewStats.mockResolvedValue({ ...stats(), goalRevision: undefined });
  render(<NovelOverviewSummary {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "修改目标" }));
  fireEvent.keyDown(screen.getByLabelText("全书目标字数"), { key: "Enter", isComposing: true });
  expect(api.novelProjectGoalSave).not.toHaveBeenCalled();
  expect(screen.queryByText(/目标版本未读取/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await screen.findByText(/目标版本未读取/);
  expect(api.novelProjectGoalSave).not.toHaveBeenCalled();
});

it("隐藏期间暂停外部读取，恢复后补齐目标提交", async () => {
  const view = render(<NovelOverviewSummary {...props} />);
  await screen.findByRole("button", { name: "修改目标" });
  visibility.visible = false;
  view.rerender(<NovelOverviewSummary {...props} />);
  api.novelOverviewStats.mockResolvedValue(stats(2, null));
  publish();
  expect(api.novelOverviewStats).toHaveBeenCalledTimes(1);
  visibility.visible = true;
  view.rerender(<NovelOverviewSummary {...props} />);
  await screen.findByRole("button", { name: "设置目标" });
});

it("其他项目及失败提交不重读概览", async () => {
  render(<NovelOverviewSummary {...props} />);
  await screen.findByRole("button", { name: "修改目标" });
  vi.useFakeTimers();
  publish("novel.chapter", "p2"); publish("novel.project_goal", "p1", "failed");
  act(() => vi.advanceTimersByTime(300));
  expect(api.novelOverviewStats).toHaveBeenCalledTimes(1);
});

it.each(["novel.story_brief", "novel.outline", "novel.plotlines", "novel.timeline"])(
  "%s 的外部提交会重读企划摘要和最近事件", async (kind) => {
    render(<NovelOverviewSummary {...props} />);
    await screen.findByRole("button", { name: "修改目标" });
    await waitFor(() => expect(api.novelTimelineRecentEvents).toHaveBeenCalledTimes(1));
    publish(kind);
    await waitFor(() => expect(api.novelStoryPlanningSummary).toHaveBeenCalledTimes(2));
    expect(api.novelTimelineRecentEvents).toHaveBeenCalledTimes(2);
  },
);
