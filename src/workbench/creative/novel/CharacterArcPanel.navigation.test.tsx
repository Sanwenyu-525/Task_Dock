/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreativeModuleProps, CreativeNavigationRequest } from "../types";
import { arc, node } from "./arcCliFixtures";
import type { NovelCharacterArcSnapshot } from "./arcsThreads";
import { CharacterArcPanel } from "./CharacterArcPanel";

const api = vi.hoisted(() => ({
  novelCharacterArcSnapshot: vi.fn(), novelCharacterRelationList: vi.fn(), novelChapterList: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(), novelStoryPlanningSnapshot: vi.fn(),
}));
vi.mock("./ipc", () => api);

const origin = { moduleId: "characterArcs" as const, arcId: "arc-2", nodeId: "node-2", fromChapterId: "ch-2" };
const secondArc = { ...arc, id: origin.arcId, characterId: "char-2", characterName: "苏明" };
const firstNode = { ...node, chapterId: "ch-1", chapterTitle: "渡口" };
const targetNode = { ...firstNode, id: origin.nodeId, arcId: origin.arcId, chapterId: origin.fromChapterId };
const chapter = { id: "ch-1", projectId: "p1", volumeId: "v1", title: "渡口", sortOrder: 0, wordCount: 10, createdAt: "t", updatedAt: "t" };
const volumes = [{ id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0 }, { id: "v2", projectId: "p1", title: "第二卷", sortOrder: 1 }];
let snapshot: NovelCharacterArcSnapshot;
function props(overrides: Partial<CreativeModuleProps> = {}) {
  return { projectId: "p1", projectName: "小说", kind: "novel" as const, archived: false, rootPath: null, rootExists: false,
    devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(), navigateTo: vi.fn(), onNavigationConsumed: vi.fn(), ...overrides };
}
function request(id = "return"): CreativeNavigationRequest {
  return { id, createdAt: Date.now(), target: origin };
}
function deferSnapshot() {
  let resolve!: (value: NovelCharacterArcSnapshot) => void;
  const promise = new Promise<NovelCharacterArcSnapshot>(done => { resolve = done; });
  api.novelCharacterArcSnapshot.mockReturnValueOnce(promise);
  return resolve;
}
beforeEach(() => {
  vi.resetAllMocks();
  snapshot = { arcs: [arc, secondArc], nodes: [firstNode, targetNode], relationStages: [] };
  api.novelCharacterArcSnapshot.mockImplementation(async () => snapshot);
  api.novelChapterList.mockResolvedValue({ chapters: [chapter, { ...chapter, id: origin.fromChapterId, volumeId: "v2" }], volumes });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ plotlines: [], nodes: [] });
});
afterEach(cleanup);

it("归档长篇的同名卷章按完整目录区分，返回精确原节点并保留只读查看", async () => {
  const firstPage = Array.from({ length: 1000 }, (_, i) => i === 0 ? chapter : { ...chapter, id: `other-${i}`, title: `第${i}章`, sortOrder: i });
  api.novelChapterList.mockImplementation(async (_project, page) => page.offset === 0
    ? { chapters: firstPage, volumes, truncated: true, pageTokens: ["page-two"] }
    : { chapters: [{ ...chapter, id: origin.fromChapterId, volumeId: "v2" }], truncated: false });
  const base = props({ archived: true, navigationRequest: request() });
  const { container } = render(<CharacterArcPanel {...base} />);
  const marker = await screen.findByText("已从正文返回此节点");
  const card = marker.closest("li")!;
  expect(container.querySelectorAll('[aria-current="location"]')).toHaveLength(1);
  expect(card.dataset.arcNodeId).toBe(origin.nodeId);
  const title = within(card).getByRole("button", { name: `编辑弧光节点 ${node.title}` });
  expect(document.activeElement).toBe(title);
  const open = await within(card).findByRole("button", { name: "打开正文 · 第二卷 / 渡口" });
  fireEvent.click(open);
  await waitFor(() => expect(base.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "manuscript", chapterId: origin.fromChapterId, returnTo: origin }));
  expect(base.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("return");
  fireEvent.click(title);
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "节点标题" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存节点" }).disabled).toBe(true);
});

it.each([
  ["解绑", { chapterId: null }, "原弧光节点已解除章节关联。"],
  ["移章", { chapterId: "ch-1" }, "原弧光节点已改为关联其他章节。"],
  ["改挂弧光", { arcId: arc.id }, "原弧光中找不到这个节点。"],
  ["同名节点替换", { id: "replacement" }, "原弧光中找不到这个节点。"],
  ["其他项目记录", { projectId: "p2" }, "原弧光中找不到这个节点。"],
] as const)("返回时遇到%s，明确反馈且不标记同名替代项", async (_case, patch, message) => {
  snapshot.nodes = [firstNode, { ...targetNode, ...patch }];
  const base = props({ navigationRequest: request() });
  const { container } = render(<CharacterArcPanel {...base} />);
  await waitFor(() => expect(base.onNotice).toHaveBeenCalledWith("info", message));
  expect(container.querySelector('[aria-current="location"]')).toBeNull();
  expect(base.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("return");
});

it("打开前重读已保存节点，外部移章后留在原页并更新卷章名", async () => {
  const base = props();
  render(<CharacterArcPanel {...base} />);
  const open = await screen.findByRole("button", { name: "打开正文 · 第一卷 / 渡口" });
  snapshot.nodes = [{ ...firstNode, chapterId: origin.fromChapterId }, targetNode];
  fireEvent.click(open);
  await waitFor(() => expect(base.onNotice).toHaveBeenCalledWith("error", "无法打开正文：原弧光节点已改为关联其他章节。"));
  expect(base.navigateTo).not.toHaveBeenCalled();
  expect(await screen.findByRole("button", { name: "打开正文 · 第二卷 / 渡口" })).toBeTruthy();
});

it("正文归属核对期间编辑节点，晚到的读取不会跳页或覆盖草稿", async () => {
  const base = props();
  const view = render(<CharacterArcPanel {...base} />);
  const open = await screen.findByRole("button", { name: "打开正文 · 第一卷 / 渡口" });
  const resolve = deferSnapshot();
  fireEvent.click(open);
  fireEvent.click(screen.getByRole("button", { name: `编辑弧光节点 ${node.title}` }));
  const title = screen.getByRole("textbox", { name: "节点标题" });
  fireEvent.change(title, { target: { value: "保留输入" } });
  await act(async () => resolve(snapshot));
  expect(base.navigateTo).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "打开正文 · 第一卷 / 渡口" }).disabled).toBe(true);
  view.rerender(<CharacterArcPanel {...base} navigationRequest={request("while-editing")} />);
  await waitFor(() => expect(base.onNotice).toHaveBeenCalledWith("info", "当前有未完成的编辑，请处理后再定位弧光节点。"));
  expect(screen.getByDisplayValue("保留输入")).toBe(title);
});

it("跨项目晚到的正文核对不会导航或在新项目发布提示", async () => {
  const base = props();
  const view = render(<CharacterArcPanel {...base} />);
  const open = await screen.findByRole("button", { name: "打开正文 · 第一卷 / 渡口" });
  const old = snapshot;
  const resolve = deferSnapshot();
  fireEvent.click(open);
  snapshot = { arcs: [], nodes: [], relationStages: [] };
  api.novelChapterList.mockResolvedValue({ chapters: [], volumes: [] });
  view.rerender(<CharacterArcPanel {...base} projectId="p2" />);
  await screen.findByText("还没有人物弧光");
  await act(async () => resolve(old));
  expect(base.onNotice).not.toHaveBeenCalled();
  expect(base.navigateTo).not.toHaveBeenCalled();
});

it("返回读取期间切项目，即使两边记录标识相同也不会在新项目消费旧请求", async () => {
  const old = snapshot;
  const resolve = deferSnapshot();
  const base = props({ navigationRequest: request("old-project") });
  const view = render(<CharacterArcPanel {...base} />);
  snapshot = { arcs: old.arcs.map(row => ({ ...row, projectId: "p2" })), nodes: old.nodes.map(row => ({ ...row, projectId: "p2" })), relationStages: [] };
  api.novelChapterList.mockResolvedValue({ chapters: [], volumes: [] });
  view.rerender(<CharacterArcPanel {...base} projectId="p2" />);
  await screen.findByRole("button", { name: `编辑弧光节点 ${firstNode.title}` });
  await act(async () => resolve(old));
  expect(screen.queryByText("已从正文返回此节点")).toBeNull();
  expect(base.onNavigationConsumed).not.toHaveBeenCalled();
  expect(base.onNotice).not.toHaveBeenCalled();
});

it("退役章节仍显示原名称，但不提供正文跳转；返回也不能把历史标题当活动目录", async () => {
  api.novelChapterList.mockResolvedValue({ chapters: [chapter], volumes });
  const base = props({ navigationRequest: request() });
  render(<CharacterArcPanel {...base} />);
  await waitFor(() => expect(base.onNotice).toHaveBeenCalledWith("info", "原弧光节点关联的章节已不可用。"));
  expect(screen.queryByText("已从正文返回此节点")).toBeNull();
  // 在历史节点所属弧光查看原关联，而不是跳到同名第一卷。
  fireEvent.click(await screen.findByRole("button", { name: "选择人物「苏明」" }));
  expect(await screen.findByText("原章节已不可用")).toBeTruthy();
  expect(screen.getByText("章节 · 渡口")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /打开正文/ })).toBeNull();
  expect(base.navigateTo).not.toHaveBeenCalled();
});

it("正文核验前章节刚退役且节点标题仍存在，阻止跳转并重读活动目录", async () => {
  const base = props();
  render(<CharacterArcPanel {...base} />);
  const open = await screen.findByRole("button", { name: "打开正文 · 第一卷 / 渡口" });
  api.novelChapterList.mockResolvedValue({ chapters: [{ ...chapter, id: origin.fromChapterId, volumeId: "v2" }], volumes });
  fireEvent.click(open);
  await waitFor(() => expect(base.onNotice).toHaveBeenCalledWith("error", "无法打开正文：原弧光节点关联的章节已不可用。"));
  expect(base.navigateTo).not.toHaveBeenCalled();
  await screen.findByText("原章节已不可用");
  expect(screen.queryByRole("button", { name: "打开正文 · 第一卷 / 渡口" })).toBeNull();
});
