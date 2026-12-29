/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelStoryPlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn() }));
const refs = vi.hoisted(() => ({ list: vi.fn(), invoke: vi.fn() }));
vi.mock("./ipc", () => api);
vi.mock("../ipc", () => ({ creativeInvoke: refs.invoke }));
vi.mock("./outlineBriefIpc", async (original) => ({ ...await original<typeof import("./outlineBriefIpc")>(), novelOutlineBriefRefsList: refs.list }));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
import { StoryPlanningPanel } from "./StoryPlanningPanel";
import { deferred } from "./worldviewNavigationTestFixtures";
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

const scene = { sceneId: "s1", sceneTitle: "归来", chapterId: "c1", chapterTitle: "尾声", volumeTitle: "第一卷", chapterAvailable: true,
  role: "主线收束", note: "证人交出手稿", linked: true, primaryLocation: false };
const nextScene = { ...scene, sceneId: "s26", volumeTitle: "第二卷", chapterId: "c2" };

it("从大纲打开后页同名场景，识别卷章和关联说明；归档可查看，返回按节点 ID 定位", async () => {
  const navigateTo = vi.fn();
  refs.invoke.mockImplementation(async (_cmd, args) => ({
    outlineNodeId: args.outlineNodeId, total: 26,
    scenes: args.offset === 0 ? Array.from({ length: 25 }, (_, index) => ({ ...scene, sceneId: `s${index + 1}` })) : [nextScene],
  }));
  const view = render(<StoryPlanningPanel {...props} archived navigateTo={navigateTo} />);
  fireEvent.click(await screen.findByRole("tab", { name: "大纲" }));
  fireEvent.click(screen.getByRole("button", { name: /第二幕/ }));
  expect(refs.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "展开关联场景" }));
  await screen.findByText("第 1 页，共 2 页");
  fireEvent.click(screen.getByRole("button", { name: "下一页场景" }));
  const open = await screen.findByRole("button", { name: "打开场景：归来（第二卷 / 尾声）" });
  expect(refs.invoke).toHaveBeenLastCalledWith("novel_scene_planning_snapshot", { projectId: "p1", outlineNodeId: "b", offset: 25 });
  expect(screen.getByText("大纲关联 · 主线收束")).toBeTruthy();
  expect(screen.getByText("证人交出手稿")).toBeTruthy();
  fireEvent.click(open);
  const source = { moduleId: "storyPlanning" as const, outlineNodeId: "b" };
  await waitFor(() => expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "scenePlanning", sceneId: "s26", returnTo: source }));
  view.unmount();
  const snapshot = await api.novelStoryPlanningSnapshot();
  api.novelStoryPlanningSnapshot.mockResolvedValue({ ...snapshot, nodes: nodes.map(node =>
    node.id === "b" ? { ...node, title: "归航终幕" } : node) });
  render(<StoryPlanningPanel {...props} archived navigateTo={navigateTo}
    navigationRequest={{ id: "back-to-b", createdAt: Date.now(), target: source }} />);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "大纲节点：归航终幕" })));
  expect(screen.getByLabelText<HTMLInputElement>("标题").value).toBe("归航终幕");
  expect(screen.getByLabelText<HTMLInputElement>("标题").disabled).toBe(true);
});

it("切节点废弃旧页；旧宿主全书快照和错节点回显不可打开，重试后草稿保护仍生效", async () => {
  const pending = deferred<unknown>();
  refs.invoke.mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ total: 1, scenes: [scene] })
    .mockResolvedValueOnce({ outlineNodeId: "a", total: 1, scenes: [scene] })
    .mockResolvedValueOnce({ outlineNodeId: "b", total: 1, scenes: [nextScene] });
  const navigateTo = vi.fn();
  render(<StoryPlanningPanel {...props} initialTab="outline" navigateTo={navigateTo} />);
  fireEvent.click(await screen.findByRole("button", { name: "展开关联场景" }));
  fireEvent.click(screen.getByRole("button", { name: /第二幕/ }));
  await act(async () => pending.resolve({ outlineNodeId: "a", total: 1, scenes: [scene] }));
  fireEvent.click(screen.getByRole("button", { name: "展开关联场景" }));
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await screen.findByRole("alert")).textContent).toContain("未能核对大纲节点");
    expect(screen.queryByRole("button", { name: /打开场景/ })).toBeNull();
    expect(screen.queryByText("第一卷 / 尾声")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试关联场景" }));
  }
  const open = await screen.findByRole<HTMLButtonElement>("button", { name: "打开场景：归来（第二卷 / 尾声）" });
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "尚未保存的第二幕" } });
  expect(open.disabled).toBe(true);
  fireEvent.click(open);
  expect(navigateTo).not.toHaveBeenCalled();
});
