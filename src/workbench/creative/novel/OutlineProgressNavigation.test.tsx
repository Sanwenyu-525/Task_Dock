/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NovelStoryPlanningSnapshot } from "./storyPlanning";

const api = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./outlineProgressIpc", () => ({ novelOutlineProgressRead: api.read }));
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
const snapshot: NovelStoryPlanningSnapshot = { brief: null, outlineRevision: 2, nodes: [], plotlines: [], nodePlotlines: [] };
vi.mock("./useStoryPlanningData", () => ({ useStoryPlanningData: () => ({ snapshot, chapters: [], volumes: [],
  volumeError: null, firstChapter: null, chapterOrderError: null, loading: false, loadError: null, load: vi.fn(), refresh: vi.fn() }) }));
vi.mock("./StoryBriefForm", () => ({ BriefForm: ({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) =>
  <button type="button" onClick={() => onDirtyChange(true)}>编辑企划草稿</button> }));
vi.mock("./OutlineBriefImpact", () => ({ OutlineBriefImpact: () => null }));
vi.mock("./OutlineBriefBoard", () => ({ OutlineBriefBoard: ({ initialNodeId }: { initialNodeId: string }) => <h3>已定位大纲：{initialNodeId}</h3> }));
vi.mock("./PlotlineBoard", () => ({ PlotlineBoard: () => null }));
import { StoryPlanningPanel } from "./StoryPlanningPanel";

const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, rootPath: null, rootExists: false,
  devProjectId: null, archived: false, onNotice: vi.fn(), switchModule: vi.fn(), openManuscriptChapter: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks();
  api.read.mockResolvedValue({ projectId: "p1", outlineRevision: 2, volumes: [], chapters: [
    { id: "c1", volumeId: null, volumeTitle: null, title: "第一章", wordCount: 10, sortOrder: 0 },
  ], nodes: [{ id: "n1", parentId: null, nodeKind: "chapter_ref", title: "开端计划", status: "drafting", targetChapterId: "c1", sortOrder: 0 }] });
});
afterEach(cleanup);

it("从故事规划进度页可定位大纲并返回对照，正文定位传递具体章 ID", async () => {
  render(<StoryPlanningPanel {...props} />);
  fireEvent.click(screen.getByRole("tab", { name: "进度对照" }));
  fireEvent.click(await screen.findByRole("button", { name: "查看大纲节点：开端计划" }));
  expect(screen.getByRole("tab", { name: "大纲" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("heading", { name: "已定位大纲：n1" })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "进度对照" }));
  fireEvent.click(await screen.findByRole("button", { name: "查看正文：第一章" }));
  expect(props.openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("c1");
});

it("未保存企划沿用子页锁，不会绕过草稿进入进度对照", () => {
  render(<StoryPlanningPanel {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "编辑企划草稿" }));
  const tab = screen.getByRole("tab", { name: "进度对照" }) as HTMLButtonElement;
  expect(tab.disabled).toBe(true);
  fireEvent.click(tab);
  expect(api.read).not.toHaveBeenCalled();
  expect(screen.getByRole("tab", { name: "企划" }).getAttribute("aria-selected")).toBe("true");
});

it("外层可直接定位进度对照；归档场景保持相同只读入口", async () => {
  render(<StoryPlanningPanel {...props} archived initialTab="progress" />);
  expect(screen.getByRole("tab", { name: "进度对照" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("button", { name: "查看正文：第一章" })).toBeTruthy();
  expect(screen.getByText(/项目已归档，故事规划只读/)).toBeTruthy();
});
