/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelStoryPlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn() }));
const refs = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("./ipc", () => api);
vi.mock("./outlineBriefIpc", async (original) => ({ ...await original<typeof import("./outlineBriefIpc")>(), novelOutlineBriefRefsList: refs.list }));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
import { StoryPlanningPanel } from "./StoryPlanningPanel";
const base = { projectId: "p1", parentId: null, summary: "", nodeKind: "act", status: "planned", sortOrder: 0, targetChapterId: null, createdAt: "t", updatedAt: "t" };
const nodes = [{ ...base, id: "a", title: "第一幕" }, { ...base, id: "b", title: "第二幕", sortOrder: 1 }];
const row = { nodeId: "b", nodeTitle: "第二幕", chapterId: null, refsVersion: 1, fields: [{ field: "theme", capturedValue: "旧主题", currentValue: "新主题", capturedBriefRevision: 3, stale: true }] };
beforeEach(() => {
  vi.resetAllMocks();
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    nodes, briefRevision: 4, outlineRevision: 8, plotlines: [], nodePlotlines: [],
    brief: { projectId: "p1", title: "远航", genre: [], audience: "", premise: "", logline: "", theme: "新主题", synopsis: "", tone: "", povStrategy: "", tense: "", plannedDeadline: null, constraints: [], status: "draft", createdAt: "t", updatedAt: "t" },
  });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  refs.list.mockImplementation(async (_projectId, options) => ({ projectId: "p1", briefRevision: 4, nodes: options?.nodeId === "a" ? [{ ...row, nodeId: "a", fields: [] }] : [row] }));
});
afterEach(cleanup);
const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, rootPath: null, rootExists: false, devProjectId: null, switchModule: vi.fn(), archived: false, onNotice: vi.fn() };

it("企划页可查过期字段并直达对应大纲节点；采用草稿锁住页面切换和节点保存", async () => {
  render(<StoryPlanningPanel {...props} />);
  const impact = await screen.findByRole("region", { name: "企划的大纲采用记录" });
  expect(await within(impact).findByText("待复核：故事主题")).toBeTruthy();
  fireEvent.click(within(impact).getByRole("button", { name: "查看大纲节点：第二幕" }));
  await waitFor(() => expect((screen.getByLabelText("标题") as HTMLInputElement).value).toBe("第二幕"));
  const source = await screen.findByRole("region", { name: "节点采用的企划" });
  expect(await within(source).findByText("旧主题")).toBeTruthy();
  fireEvent.click(within(source).getByText("选择采用字段（已选 1 项）"));
  fireEvent.click(within(source).getByRole("checkbox", { name: "采用企划字段：故事主题" }));
  expect((screen.getByRole("tab", { name: /企划/ }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "保存节点" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText("标题") as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(within(source).getByRole("button", { name: "放弃采用选择" }));
  await waitFor(() => expect((screen.getByRole("tab", { name: /企划/ }) as HTMLButtonElement).disabled).toBe(false));
});

it("企划编辑未保存时阻止跳转受影响节点", async () => {
  render(<StoryPlanningPanel {...props} />);
  const jump = await screen.findByRole("button", { name: "查看大纲节点：第二幕" });
  fireEvent.click(screen.getByRole("button", { name: /编辑企划/ }));
  fireEvent.change(screen.getByLabelText(/作品名称（必填）/), { target: { value: "尚未保存" } });
  expect((jump as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("请先保存或取消企划修改，再查看大纲节点。")).toBeTruthy();
});
