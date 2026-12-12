/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OutlineProgressNode, OutlineProgressSnapshot } from "./outlineProgressIpc";
import type { NovelStoryPlanningSnapshot } from "./storyPlanning";

const read = vi.hoisted(() => vi.fn());
vi.mock("./outlineProgressIpc", () => ({ novelOutlineProgressRead: read }));
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import { OutlineProgressPanel } from "./OutlineProgressPanel";

const snapshot: NovelStoryPlanningSnapshot = { brief: null, outlineRevision: 2, nodes: [], plotlines: [], nodePlotlines: [] };
const props = { projectId: "p", snapshot, blocked: false, archived: false, refreshPlanning: vi.fn(),
  onOpenNode: vi.fn(), onPlanChapter: vi.fn(), openManuscriptChapter: vi.fn() };
const data: OutlineProgressSnapshot = {
  projectId: "p", outlineRevision: 2, volumes: [],
  chapters: ["first", "second", "written", "empty"].map((id, sortOrder) => ({
    id, sortOrder, title: "重逢", volumeId: null, volumeTitle: null, wordCount: id === "empty" ? 0 : 10,
  })),
  nodes: ["second", "written", "empty", null].map<OutlineProgressNode>((targetChapterId, sortOrder) => ({
    id: "n" + sortOrder, parentId: null, title: "章纲" + sortOrder, sortOrder, targetChapterId,
    nodeKind: "chapter_ref", status: sortOrder === 0 ? "dropped" : "planned",
  })),
};
const plan = { name: "补写章纲：重逢" };
beforeEach(() => { vi.clearAllMocks(); read.mockResolvedValue(data); });
afterEach(cleanup);

it("仅无当前关联的两章可补写，同名章按 ID 新建且保留查看舍弃计划和正文的入口", async () => {
  render(<OutlineProgressPanel {...props} />);
  const row = within(await screen.findByTestId("chapter:second"));
  expect(screen.getAllByRole("button", plan)).toHaveLength(2);
  expect(within(screen.getByTestId("chapter:first")).getByRole("button", plan)).toBeTruthy();
  expect(row.getByText(/新建计划，不会恢复已舍弃的计划/)).toBeTruthy();
  fireEvent.click(row.getByRole("button", plan));
  expect(props.onPlanChapter).toHaveBeenCalledExactlyOnceWith("second");
  expect(props.onOpenNode).not.toHaveBeenCalled();
  fireEvent.click(row.getByRole("button", { name: "查看已舍弃大纲节点：章纲0" }));
  expect(props.onOpenNode).toHaveBeenCalledExactlyOnceWith("n0");
  fireEvent.click(row.getByRole("button", { name: "查看正文：重逢" }));
  expect(props.openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("second");
});

it("归档或未提供新建回调时隐藏补写入口，仍能查看正文", async () => {
  const view = render(<OutlineProgressPanel {...props} archived />);
  const row = within(await screen.findByTestId("chapter:first"));
  expect(screen.queryByRole("button", plan)).toBeNull();
  fireEvent.click(row.getByRole("button", { name: "查看正文：重逢" }));
  expect(props.openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("first");
  view.rerender(<OutlineProgressPanel {...props} onPlanChapter={undefined} />);
  expect(screen.queryByRole("button", plan)).toBeNull();
});

it("有草稿、刷新中和刷新失败时禁止用旧进度补写", async () => {
  const view = render(<OutlineProgressPanel {...props} blocked />);
  const row = within(await screen.findByTestId("chapter:first"));
  const button = () => row.getByRole<HTMLButtonElement>("button", plan);
  expect(button().disabled).toBe(true);
  view.rerender(<OutlineProgressPanel {...props} />);
  expect(button().disabled).toBe(false);
  read.mockRejectedValueOnce(new Error("读取失败"));
  fireEvent.click(screen.getByRole("button", { name: "刷新进度对照" }));
  expect(button().disabled).toBe(true);
  await screen.findByText("更新失败，正在显示上次进度");
  expect(button().disabled).toBe(true);
  fireEvent.click(button());
  expect(props.onPlanChapter).not.toHaveBeenCalled();
});

it("大纲版本不一致时禁止补写", async () => {
  read.mockResolvedValueOnce({ ...data, outlineRevision: 3 });
  render(<OutlineProgressPanel {...props} />);
  const row = within(await screen.findByTestId("chapter:first"));
  expect(row.getByRole<HTMLButtonElement>("button", plan).disabled).toBe(true);
});
