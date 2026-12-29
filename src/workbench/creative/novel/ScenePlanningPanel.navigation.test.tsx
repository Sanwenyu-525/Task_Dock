/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps, CreativeNavigationRequest } from "../types";

const api = vi.hoisted(() => ({
  novelScenePlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(), novelVolumeList: vi.fn(), novelSceneSave: vi.fn(),
  novelSceneReorder: vi.fn(), novelSceneDelete: vi.fn(), novelSceneDeleteImpact: vi.fn(),
}));
vi.mock("./ipc", () => api);

import { ScenePlanningPanel } from "./ScenePlanningPanel";
import { emptySceneDraft, type NovelScenePlan, type NovelScenePlanningSnapshot } from "./timelineScene";

const first: NovelScenePlan = { ...emptySceneDraft("chapter-1"), id: "scene-1", projectId: "p1", title: "同名场景", summary: "第一章的场景", createdAt: "t", updatedAt: "t" };
const target: NovelScenePlan = { ...first, id: "scene-2", chapterId: "chapter-2", summary: "第二章的目标场景" };
const chapter = { id: "chapter-1", projectId: "p1", title: "第一章", volumeId: "volume-1", wordCount: 0, sortOrder: 0, createdAt: "t", updatedAt: "t" };
const returnTo = { moduleId: "continuity" as const, findingId: "finding-exact" };
let current: NovelScenePlanningSnapshot;

function request(sceneId = "scene-2", id = "scene-entry"): CreativeNavigationRequest {
  return { id, createdAt: Date.now(), target: { moduleId: "scenePlanning", sceneId, returnTo } };
}
function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return { projectId: "p1", projectName: "小说", kind: "novel", rootPath: null, rootExists: false, devProjectId: null,
    archived: false, onNotice: vi.fn(), switchModule: vi.fn(), navigateTo: vi.fn(), onNavigationConsumed: vi.fn(), ...overrides };
}
function detail() { return screen.getByRole("region", { name: "场景详情" }); }

it("从保存的场景打开所属章，返回链保留原场景与原发现；编辑期间保护草稿", async () => {
  const initial = request();
  const base = props({ navigationRequest: initial });
  render(<ScenePlanningPanel {...base} />);
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe(target.id));
  const open = within(detail()).getByRole<HTMLButtonElement>("button", { name: "打开本章正文" });
  fireEvent.click(open);
  expect(base.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: target.chapterId, returnTo: initial.target });
  fireEvent.change(screen.getByRole("textbox", { name: "场景标题" }), { target: { value: "未保存的修改" } });
  expect(open.disabled).toBe(true);
});

it("后页章节按卷名和题面章号选择，并打开真实归属章", async () => {
  const firstPage = Array.from({ length: 1000 }, (_, index) =>
    ({ ...chapter, id: index === 0 ? chapter.id : `background-${index}`, title: index === 0 ? "第十二章 渡口" : `第${100 + index}章 行程`, sortOrder: index }));
  const later = { ...chapter, id: target.chapterId, volumeId: "volume-2", title: "第十二章 渡口" };
  const volumes = [{ id: "volume-1", projectId: "p1", title: "第一卷", sortOrder: 0 },
    { id: "volume-2", projectId: "p1", title: "第二卷", sortOrder: 1 }];
  api.novelChapterList.mockImplementation(async (_id, page) => page.offset === 0
    ? { chapters: firstPage, volumes, truncated: true, pageTokens: ["next"] } : { chapters: [later], truncated: false });
  const base = props({ archived: true });
  render(<ScenePlanningPanel {...base} />);
  const picker = await screen.findByRole<HTMLInputElement>("combobox", { name: "场景所属章节" });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "12" } });
  expect(screen.getByRole("option", { name: "第一卷 / 第十二章 渡口" })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: "第二卷 / 第十二章 渡口" }));
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe(target.id));
  fireEvent.click(within(detail()).getByRole("button", { name: "打开本章正文" }));
  expect(base.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: later.id,
    returnTo: { moduleId: "scenePlanning", sceneId: target.id } });
});

beforeEach(() => {
  vi.clearAllMocks();
  current = { sceneRevision: 1, scenes: [first, target], links: [] };
  api.novelScenePlanningSnapshot.mockImplementation(async () => current);
  api.novelChapterList.mockResolvedValue({ chapters: [chapter, { ...chapter, id: "chapter-2", title: "第二章", volumeId: "volume-2", sortOrder: 1 }] });
  api.novelVolumeList.mockResolvedValue({ volumes: [
    { id: "volume-1", projectId: "p1", title: "第一卷", sortOrder: 0 },
    { id: "volume-2", projectId: "p1", title: "第二卷", sortOrder: 1 },
  ] });
  api.novelCharacterList.mockResolvedValue({ characters: [] });
  api.novelWorldviewList.mockResolvedValue({ entries: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [] });
  api.novelSceneSave.mockImplementation(async (_projectId, draft, sceneId, revision, links) => {
    const saved = { ...target, ...draft, id: sceneId, revision: revision + 1, links };
    current = { sceneRevision: saved.revision, scenes: current.scenes.map(row => row.id === sceneId ? saved : row), links };
    return saved;
  });
});
afterEach(cleanup);

it("窄栏跳转仅在显式触发时聚焦详情，返回优先原场景，筛掉场景后回列表标题", async () => {
  render(<ScenePlanningPanel {...props({ navigationRequest: request() })} />);
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe(target.id));
  const rail = screen.getByRole("complementary", { name: "章节与场景列表" });
  const title = within(detail()).getByRole("heading", { name: target.title });
  const selectedRow = await waitFor(() => {
    const current = rail.querySelector<HTMLElement>(`[data-scene-tree-id="${target.id}"]`);
    if (!current) throw new Error("目标场景尚未显示在目录");
    return current;
  });
  const toDetail = within(rail).getByRole("button", { name: "查看场景详情" });
  const toList = within(detail()).getByRole("button", { name: "返回场景列表" });
  const search = within(rail).getByRole("textbox", { name: "搜索章节或场景" });
  selectedRow.focus();
  fireEvent.click(selectedRow);
  expect(document.activeElement).toBe(selectedRow);
  fireEvent.click(toDetail);
  expect(document.activeElement).toBe(title);
  fireEvent.click(toList);
  expect(document.activeElement).toBe(selectedRow);

  search.focus();
  fireEvent.change(search, { target: { value: "不会匹配的场景" } });
  expect(document.activeElement).toBe(search);
  expect(rail.querySelector(`[data-scene-tree-id="${target.id}"]`)).toBeNull();
  fireEvent.click(toDetail);
  fireEvent.click(toList);
  expect(document.activeElement).toBe(within(rail).getByRole("heading", { name: "章节列表" }));
  expect((search as HTMLInputElement).value).toBe("不会匹配的场景");
  expect(detail().getAttribute("data-scene-id")).toBe(target.id);
  expect(api.novelSceneSave).not.toHaveBeenCalled();
});

it("旧场景补写前置条件，按正文返回目标准确回读，再单独清除此字段", async () => {
  const legacy = { ...target, sceneGoal: "进入北门", conflict: "城门落锁", outcome: "改走水路" };
  delete legacy.preconditions;
  current.scenes = [first, legacy];
  const navigateTo = vi.fn<NonNullable<CreativeModuleProps["navigateTo"]>>();
  const base = props({ navigationRequest: request(), navigateTo });
  const view = render(<ScenePlanningPanel {...base} />);
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe(target.id));
  const field = () => within(detail()).getByRole<HTMLTextAreaElement>("textbox", { name: "前置条件" });
  const save = () => within(detail()).getByRole("button", { name: "保存场景" });
  const open = within(detail()).getByRole<HTMLButtonElement>("button", { name: "打开本章正文" });
  expect(field().value).toBe("");
  fireEvent.change(field(), { target: { value: "🌊".repeat(2001) } });
  expect(field().getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(field().getAttribute("aria-describedby")!)?.textContent).toBe("前置条件最多 2000 字符");
  fireEvent.click(save());
  expect(api.novelSceneSave).not.toHaveBeenCalled();

  const preconditions = "北门守卫已换班\n巡船已离港";
  fireEvent.change(field(), { target: { value: preconditions } });
  expect(field().getAttribute("aria-invalid")).toBe("false");
  expect(dirtyModuleGuard()?.label()).toBe("场景编辑");
  expect(open.disabled).toBe(true);
  fireEvent.click(save());
  await waitFor(() => expect(open.disabled).toBe(false));
  expect(api.novelSceneSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({
    preconditions, sceneGoal: legacy.sceneGoal, conflict: legacy.conflict, outcome: legacy.outcome, summary: legacy.summary,
  }), target.id, 1, []);
  fireEvent.click(open);
  const destination = navigateTo.mock.calls[0]?.[0];
  if (destination?.moduleId !== "manuscript") throw new Error("未打开所属章");
  expect(destination.chapterId).toBe(target.chapterId);
  view.unmount();
  render(<ScenePlanningPanel {...base} navigationRequest={{ id: "return-from-chapter", createdAt: Date.now(), target: destination.returnTo }} />);
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe(target.id));
  expect(field().value).toBe(preconditions);
  fireEvent.change(field(), { target: { value: "" } });
  fireEvent.click(save());
  await waitFor(() => expect(api.novelSceneSave).toHaveBeenLastCalledWith("p1", expect.objectContaining({
    preconditions: "", sceneGoal: legacy.sceneGoal, conflict: legacy.conflict, outcome: legacy.outcome,
  }), target.id, 2, []));
});

it("核心数据到达前不消费请求，按稳定ID选中同名目标场景并一次性对焦", async () => {
  let resolveCore!: (snapshot: NovelScenePlanningSnapshot) => void;
  api.novelScenePlanningSnapshot.mockReturnValueOnce(new Promise<NovelScenePlanningSnapshot>(resolve => { resolveCore = resolve; }));
  const base = props({ navigationRequest: request() });
  const view = render(<ScenePlanningPanel {...base} />);
  expect(base.onNavigationConsumed).not.toHaveBeenCalled();
  await act(async () => resolveCore(current));
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe("scene-2"));
  expect(screen.getByRole<HTMLInputElement>("combobox", { name: "场景所属章节" }).value).toBe("第二卷 / 第二章");
  expect(within(detail()).getByText("第二章的目标场景", { selector: "p" })).toBeTruthy();
  expect(document.activeElement).toBe(within(detail()).getByRole("heading", { name: target.title }));
  expect(base.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("scene-entry");
  const input = screen.getByRole("textbox", { name: "场景标题" });
  input.focus();
  view.rerender(<ScenePlanningPanel {...base} />);
  expect(document.activeElement).toBe(input);
  expect(base.onNavigationConsumed).toHaveBeenCalledOnce();
});

it("定位会清除妨碍目标的搜索、展开目标卷并回到场景信息页签", async () => {
  const base = props();
  const view = render(<ScenePlanningPanel {...base} />);
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe("scene-1"));
  fireEvent.click(screen.getByRole("tab", { name: "关联" }));
  fireEvent.click(screen.getByRole("button", { name: /^第二卷/ }));
  expect(screen.getByRole("button", { name: /^第二卷/ }).getAttribute("aria-expanded")).toBe("false");
  fireEvent.change(screen.getByRole("textbox", { name: "搜索章节或场景" }), { target: { value: "查不到任何场景" } });
  await screen.findByText(/没有匹配「查不到任何场景」/);
  view.rerender(<ScenePlanningPanel {...base} navigationRequest={request()} />);
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe("scene-2"));
  expect((screen.getByRole("textbox", { name: "搜索章节或场景" }) as HTMLInputElement).value).toBe("");
  expect(screen.getByRole("button", { name: /^第二卷/ }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: "场景 同名场景" }).getAttribute("aria-current")).toBe("true");
  expect(screen.getByRole("tab", { name: "场景信息" }).getAttribute("aria-selected")).toBe("true");
});

it("编辑目标后先保存并回读，再精确返回原连续性发现", async () => {
  const base = props({ navigationRequest: request() });
  render(<ScenePlanningPanel {...base} />);
  const back = await screen.findByRole("button", { name: "返回连续性发现" });
  fireEvent.change(screen.getByRole("textbox", { name: "场景标题" }), { target: { value: "修正后的第二场景" } });
  expect(dirtyModuleGuard()?.label()).toBe("场景编辑");
  expect((back as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(back);
  expect(base.navigateTo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存场景" }));
  await screen.findByRole("heading", { name: "修正后的第二场景" });
  await waitFor(() => expect((back as HTMLButtonElement).disabled).toBe(false));
  expect(api.novelSceneSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({ chapterId: "chapter-2", title: "修正后的第二场景" }), "scene-2", 1, []);
  expect(dirtyModuleGuard()).toBeNull();
  fireEvent.click(back);
  expect(base.navigateTo).toHaveBeenCalledExactlyOnceWith(returnTo);
});

it.each(["missing-scene", "other-project-scene"])("找不到当前项目的稳定ID %s 时保留原选择，不回退同名场景", async sceneId => {
  current.scenes.push({ ...target, id: "other-project-scene", projectId: "p2" });
  const base = props();
  const view = render(<ScenePlanningPanel {...base} />);
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe("scene-1"));
  view.rerender(<ScenePlanningPanel {...base} navigationRequest={request(sceneId)} />);
  await waitFor(() => expect(base.onNotice).toHaveBeenCalledWith("info", "当前项目已找不到这条关联记录。"));
  expect(detail().getAttribute("data-scene-id")).toBe("scene-1");
  expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
  expect(base.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("scene-entry");
});

it("已有脏稿时不处理新的目标场景请求，保留文本与原选择", async () => {
  const base = props();
  const view = render(<ScenePlanningPanel {...base} />);
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe("scene-1"));
  fireEvent.change(screen.getByRole("textbox", { name: "场景标题" }), { target: { value: "仍未保存的场景" } });
  view.rerender(<ScenePlanningPanel {...base} navigationRequest={request()} />);
  await waitFor(() => expect(base.onNavigationConsumed).toHaveBeenCalledOnce());
  expect((screen.getByRole("textbox", { name: "场景标题" }) as HTMLInputElement).value).toBe("仍未保存的场景");
  expect(detail().getAttribute("data-scene-id")).toBe("scene-1");
  expect(base.onNotice).toHaveBeenCalledWith("info", "当前记录有未完成的修改，请先处理后再打开连续性证据。");
  expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
});

it("归档项目仍可定位和返回，场景字段保持只读", async () => {
  current.scenes = [first, { ...target, preconditions: "渡船已到岸" }];
  const base = props({ archived: true, navigationRequest: request() });
  render(<ScenePlanningPanel {...base} />);
  const back = await screen.findByRole("button", { name: "返回连续性发现" });
  expect(detail().getAttribute("data-scene-id")).toBe("scene-2");
  expect((screen.getByRole("textbox", { name: "场景标题" }) as HTMLInputElement).disabled).toBe(true);
  const preconditions = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "前置条件" });
  expect(preconditions.value).toBe("渡船已到岸");
  expect(preconditions.disabled).toBe(true);
  expect((screen.getByRole("button", { name: "保存场景" }) as HTMLButtonElement).disabled).toBe(true);
  expect((back as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(back);
  expect(base.navigateTo).toHaveBeenCalledExactlyOnceWith(returnTo);
  expect(api.novelSceneSave).not.toHaveBeenCalled();
});

it("返回原大纲节点；正式关联通过各自的节点 ID 打开，草稿关联须保存后才能跳转", async () => {
  const source = { moduleId: "storyPlanning" as const, outlineNodeId: "node-b" };
  const nodes = ["a", "b", "c"].map(key => ({ id: `node-${key}`, projectId: "p1", title: key === "c" ? "待勾选节点" : "同名节点" }));
  api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes, plotlines: [] });
  current.links = nodes.slice(0, 2).map(node => ({ id: `link-${node.id}`, projectId: "p1", sceneId: target.id,
    entityType: "outline_node", entityId: node.id, role: "转折", note: "", createdAt: "t" }));
  const base = props({ navigationRequest: { id: "from-outline", createdAt: Date.now(),
    target: { moduleId: "scenePlanning", sceneId: target.id, returnTo: source } } });
  render(<ScenePlanningPanel {...base} />);
  const back = await screen.findByRole<HTMLButtonElement>("button", { name: "返回大纲节点" });
  expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
  fireEvent.click(within(detail()).getByRole("button", { name: "打开本章正文" }));
  expect(base.navigateTo).toHaveBeenLastCalledWith({ moduleId: "manuscript", chapterId: target.chapterId,
    returnTo: { moduleId: "scenePlanning", sceneId: target.id, returnTo: source } });
  fireEvent.click(back);
  expect(base.navigateTo).toHaveBeenLastCalledWith(source);
  const aside = within(screen.getByRole("region", { name: "场景关联" }));
  const buttons = await aside.findAllByRole<HTMLButtonElement>("button", { name: "打开大纲节点：同名节点" });
  const sibling = buttons.find(button => button.dataset.outlineNodeId === "node-a")!;
  fireEvent.click(sibling);
  expect(base.navigateTo).toHaveBeenLastCalledWith({ moduleId: "storyPlanning", outlineNodeId: "node-a" });
  fireEvent.click(screen.getByRole("tab", { name: "关联" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "待勾选节点" }));
  expect(aside.getByText("待保存")).toBeTruthy();
  expect(aside.queryByRole("button", { name: /打开大纲节点：待勾选节点/ })).toBeNull();
  expect(back.disabled).toBe(true);
  expect(sibling.disabled).toBe(true);
});

it("由世界观反查打开场景，修改未保存时禁返，放弃后精确返回原设定及筛选", async () => {
  const origin = { moduleId: "worldview" as const, entryId: "place",
    sceneReturn: { projectId: "p1", sceneId: target.id, kindFilter: "location" as const, search: "渡口", referenceOffset: 25 } };
  current = { ...current, scenes: [first, { ...target, locationId: origin.entryId }] };
  const base = props({ navigationRequest: { id: "world-to-scene", createdAt: Date.now(), target: {
    moduleId: "scenePlanning", sceneId: target.id, returnTo: origin } } });
  render(<ScenePlanningPanel {...base} />);
  const backButton = await screen.findByRole<HTMLButtonElement>("button", { name: "返回世界观条目" });
  expect(detail().getAttribute("data-scene-id")).toBe(target.id);
  fireEvent.change(screen.getByRole("textbox", { name: "场景标题" }), { target: { value: "尚未保存场景" } });
  expect(backButton.disabled).toBe(true);
  fireEvent.click(backButton);
  expect(base.navigateTo).not.toHaveBeenCalled();
  // 保留正常的显式保存/放弃路径，只有处理好草稿才返回。
  const saved = { ...target, locationId: origin.entryId, title: "尚未保存场景", revision: 2 };
  api.novelSceneSave.mockImplementationOnce(async () => { current = { ...current, sceneRevision: 2, scenes: [first, saved] }; return { ...saved, links: [] }; });
  fireEvent.click(screen.getByRole("button", { name: "保存场景" }));
  await waitFor(() => expect(backButton.disabled).toBe(false));
  fireEvent.click(backButton);
  expect(base.navigateTo).toHaveBeenCalledExactlyOnceWith(origin);
});

it("切换期间世界观关联已解除，则不以同名场景补位或显示旧返回入口", async () => {
  const origin = { moduleId: "worldview" as const, entryId: "gone",
    sceneReturn: { projectId: "p1", sceneId: target.id, kindFilter: "all" as const, search: "", referenceOffset: 0 } };
  const base = props({ navigationRequest: { id: "removed-link", createdAt: Date.now(), target: {
    moduleId: "scenePlanning", sceneId: target.id, returnTo: origin } } });
  render(<ScenePlanningPanel {...base} />);
  await waitFor(() => expect(base.onNotice).toHaveBeenCalledWith("info", "当前项目已找不到这条关联记录。"));
  expect(screen.queryByRole("button", { name: "返回世界观条目" })).toBeNull();
  expect(base.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("removed-link");
});
