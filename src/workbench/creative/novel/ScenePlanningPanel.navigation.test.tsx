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

it("核心数据到达前不消费请求，按稳定ID选中同名目标场景并一次性对焦", async () => {
  let resolveCore!: (snapshot: NovelScenePlanningSnapshot) => void;
  api.novelScenePlanningSnapshot.mockReturnValueOnce(new Promise<NovelScenePlanningSnapshot>(resolve => { resolveCore = resolve; }));
  const base = props({ navigationRequest: request() });
  const view = render(<ScenePlanningPanel {...base} />);
  expect(base.onNavigationConsumed).not.toHaveBeenCalled();
  await act(async () => resolveCore(current));
  await waitFor(() => expect(detail().getAttribute("data-scene-id")).toBe("scene-2"));
  expect(screen.getByRole("combobox", { name: "场景所属章节" }).textContent).toContain("第二章");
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
  const base = props({ archived: true, navigationRequest: request() });
  render(<ScenePlanningPanel {...base} />);
  const back = await screen.findByRole("button", { name: "返回连续性发现" });
  expect(detail().getAttribute("data-scene-id")).toBe("scene-2");
  expect((screen.getByRole("textbox", { name: "场景标题" }) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "保存场景" }) as HTMLButtonElement).disabled).toBe(true);
  expect((back as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(back);
  expect(base.navigateTo).toHaveBeenCalledExactlyOnceWith(returnTo);
  expect(api.novelSceneSave).not.toHaveBeenCalled();
});
