/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScenePlanningPanel } from "./ScenePlanningPanel";
import { entityDeletePreview } from "./entityDeleteFixtures";
import { entityDeleteText } from "./entityDeleteText";
import { emptySceneDraft, type NovelSceneLink, type SceneLinkDraft, type ScenePlanDraft } from "./timelineScene";
import type { WorldviewKind } from "./types";

const api = vi.hoisted(() => ({
  novelScenePlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(),
  novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelWorldviewGet: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(), novelSceneSave: vi.fn(),
}));
const operation = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({
  useProjectOperationRefresh: (_id: string, _kinds: string[], refresh: () => void) => { operation.refresh = refresh; },
}));

const props = { projectId: "p", projectName: "书", kind: "novel" as const, rootPath: null,
  rootExists: false, devProjectId: null, archived: false, onNotice: vi.fn(), switchModule: vi.fn() };
const scene = { ...emptySceneDraft("chapter"), title: "城门", locationId: "main", id: "scene",
  projectId: "p", createdAt: "t", updatedAt: "t" };
const entry = (id: string, kind: WorldviewKind, name: string) => ({ id, kind, name, projectId: "p", tags: [] });
const main = entry("main", "location", "城门广场");
const item = entry("item", "item", "回声");
const place = entry("place", "location", "回声");
const kept: SceneLinkDraft = { entityType: "character", entityId: "hero", role: "目击", note: "留下线索" };
const linkRecords = (links: SceneLinkDraft[]): NovelSceneLink[] => links.map((link, i) => ({
  ...link, id: `link-${i}`, sceneId: scene.id, projectId: "p", createdAt: "t",
}));
let links: NovelSceneLink[];
let revision: number;
let entries: ReturnType<typeof entry>[];
function panel() { return within(screen.getByRole("tabpanel", { name: "关联" })); }
function mainSection() { return within(screen.getByRole("region", { name: "场景详情" })); }
function aside() { return within(screen.getByRole("region", { name: "场景关联" })); }

beforeEach(() => {
  vi.resetAllMocks();
  links = linkRecords([kept]); revision = 3; entries = [main, item, place];
  api.novelScenePlanningSnapshot.mockImplementation(async () => ({ scenes: [scene], links, sceneRevision: revision }));
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "chapter", projectId: "p", title: "第一章", wordCount: 0 }] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelCharacterList.mockResolvedValue({ characters: [{ id: "hero", name: "证人" }] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes: [], plotlines: [] });
  api.novelWorldviewList.mockImplementation(async (_id, _kind, query) => {
    const rows = query ? entries.filter(row => row.name.includes(query)) : [main];
    return { entries: rows, filteredTotal: rows.length, total: 251, truncated: !query };
  });
  api.novelWorldviewGet.mockImplementation(async id => ({ entry: entries.find(row => row.id === id) }));
  api.novelSceneSave.mockImplementation(async (_id, draft: ScenePlanDraft, _sceneId, expected: number, update: SceneLinkDraft[]) => {
    if (expected !== revision) throw new Error("场景版本冲突");
    links = linkRecords(update);
    return { ...scene, ...draft, revision: ++revision, links };
  });
});
afterEach(cleanup);

it("世界观删除预览分别显示场景设定关联和主地点绑定，人物仍显示参与关联", () => {
  const setting = entityDeletePreview("p", "main", "城门广场", "worldview");
  setting.impact.sceneLinksRemoved = 2;
  setting.impact.sceneLocationsDetached = 1;
  expect(entityDeleteText(setting, "地点")).toContain("场景设定关联 2 项；场景地点绑定 1 项");
  const character = entityDeletePreview("p", "hero", "证人", "character");
  character.impact.sceneLinksRemoved = 1;
  expect(entityDeleteText(character, "人物")).toContain("场景参与关联 1 项");
});

it("通过全书搜索辨认同名道具和额外地点；保存、重开、改名及解除均保留主地点和其他关联", async () => {
  const navigateTo = vi.fn();
  const view = render(<ScenePlanningPanel {...props} navigateTo={navigateTo} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关联" }));
  fireEvent.change(panel().getByLabelText("搜索场景关联设定"), { target: { value: "回声" } });
  fireEvent.click(await panel().findByRole("checkbox", { name: "回声（物品道具）" }));
  fireEvent.click(panel().getByRole("checkbox", { name: "回声（地点）" }));
  expect(aside().getAllByText("待保存")).toHaveLength(2);
  expect(aside().queryByRole("button", { name: /打开设定/ })).toBeNull();
  expect(api.novelWorldviewList).toHaveBeenLastCalledWith("p", null, "回声", { limit: 50, includeKindCounts: false });
  const settingLink = (entityId: string): SceneLinkDraft => ({ entityType: "worldview", entityId, role: "", note: "" });
  fireEvent.click(mainSection().getByRole("button", { name: "保存关联" }));
  await waitFor(() => expect(api.novelSceneSave).toHaveBeenCalledWith("p", expect.objectContaining({ locationId: "main" }),
    scene.id, 3, [kept, settingLink("item"), settingLink("place")]));
  await waitFor(() => expect(aside().getByText("回声（地点）")).toBeTruthy());
  view.unmount();
  render(<ScenePlanningPanel {...props} navigateTo={navigateTo} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关联" }));
  await panel().findByRole("button", { name: "移除「回声（物品道具）」" });
  fireEvent.click(aside().getByRole("button", { name: "打开设定：回声（地点）" }));
  expect(navigateTo).toHaveBeenCalledWith({ moduleId: "worldview", entryId: "place" });
  entries = [main, { ...item, name: "钟声" }, place];
  act(() => operation.refresh());
  const remove = await panel().findByRole("button", { name: "移除「钟声（物品道具）」" });
  fireEvent.click(aside().getByRole("button", { name: "打开设定：钟声（物品道具）" }));
  expect(navigateTo).toHaveBeenLastCalledWith({ moduleId: "worldview", entryId: "item" });
  fireEvent.click(remove);
  const blocked = aside().getByRole<HTMLButtonElement>("button", { name: "打开设定：回声（地点）" });
  expect(blocked.disabled).toBe(true);
  fireEvent.click(blocked);
  expect(navigateTo).toHaveBeenCalledTimes(2);
  fireEvent.click(mainSection().getByRole("button", { name: "保存关联" }));
  await waitFor(() => expect(api.novelSceneSave).toHaveBeenLastCalledWith("p", expect.objectContaining({ locationId: "main" }),
    scene.id, 4, [kept, settingLink("place")]));
  expect(aside().queryByText("钟声（物品道具）")).toBeNull();
  expect(aside().getByText("证人")).toBeTruthy();
});

it("归档时仍按 ID 读首屏之外的设定；拒绝错项目回显并允许重试", async () => {
  links = linkRecords([{ entityType: "worldview", entityId: "item", role: "", note: "" }]);
  api.novelWorldviewGet.mockResolvedValueOnce({ entry: { ...item, projectId: "other", name: "其他项目私有名称" } });
  const navigateTo = vi.fn();
  render(<ScenePlanningPanel {...props} archived navigateTo={navigateTo} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关联" }));
  const error = await panel().findByRole("alert");
  expect(error.textContent).toContain("当前项目或条目不匹配");
  expect(screen.queryByText(/其他项目私有名称/)).toBeNull();
  expect(aside().getByRole<HTMLButtonElement>("button", { name: /打开设定/ }).disabled).toBe(true);
  fireEvent.click(within(error).getByRole("button", { name: "重试" }));
  expect((await panel().findByRole<HTMLButtonElement>("button", { name: "移除「回声（物品道具）」" })).disabled).toBe(true);
  expect(mainSection().getByRole<HTMLButtonElement>("button", { name: "保存关联" }).disabled).toBe(true);
  expect(panel().getByLabelText<HTMLInputElement>("搜索场景关联设定").disabled).toBe(true);
  fireEvent.click(aside().getByRole("button", { name: "打开设定：回声（物品道具）" }));
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "worldview", entryId: "item" });
  expect(api.novelSceneSave).not.toHaveBeenCalled();
});

it("同名候选超过一页时保留首批选择，失败后可从同一位置继续查找", async () => {
  const first = Array.from({ length: 50 }, (_, i) => entry(`gate-${i}`, "location", `城门 ${i}`));
  const later = entry("law", "ability", "城门禁令");
  entries = [main, ...first, later];
  let attempts = 0;
  api.novelWorldviewList.mockImplementation(async (_id, _kind, query, options) => {
    if (!query) return { entries: [main], total: 52, truncated: true };
    if (!options.offset) return { entries: first, filteredTotal: 51, truncated: true };
    if (++attempts === 1) throw new Error("读取中断");
    return { entries: [later], filteredTotal: 51, truncated: false };
  });
  render(<ScenePlanningPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关联" }));
  fireEvent.change(panel().getByLabelText("搜索场景关联设定"), { target: { value: "城门" } });
  fireEvent.click(await panel().findByRole("checkbox", { name: "城门 0（地点）" }));
  fireEvent.click(panel().getByRole("button", { name: "加载更多候选" }));
  expect((await panel().findByRole("alert")).textContent).toContain("读取中断");
  fireEvent.click(panel().getByRole("button", { name: "重试加载候选" }));
  fireEvent.click(await panel().findByRole("checkbox", { name: "城门禁令（能力与规则体系）" }));
  expect(panel().getByRole<HTMLInputElement>("checkbox", { name: "城门 0（地点）" }).checked).toBe(true);
  expect(aside().getByText("城门禁令（能力与规则体系）")).toBeTruthy();
  const pages = api.novelWorldviewList.mock.calls.filter(call => call[3]?.offset === 50);
  expect(pages).toHaveLength(2);
});
