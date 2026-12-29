/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelStoryPlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelOutlineNodeSave: vi.fn(), novelOutlineNodeDeleteImpact: vi.fn(), novelOutlineNodeDelete: vi.fn(), novelOutlineNodeMove: vi.fn(), novelOutlineReorder: vi.fn(), novelOutlineNodePlotlinesSet: vi.fn() }));
vi.mock("./ipc", () => api);
import { StoryPlanningPanel } from "./StoryPlanningPanel";
import type { NovelStoryPlanningSnapshot } from "./storyPlanning";
const node = { id: "a", projectId: "p1", title: "幕一", summary: "", nodeKind: "act" as const, status: "planned" as const, sortOrder: 0, parentId: null, targetChapterId: null, createdAt: "t", updatedAt: "t" };
const snapshot: NovelStoryPlanningSnapshot = { brief: null, outlineRevision: 1, nodes: [node], plotlines: [{ id: "plot", projectId: "p1", name: "主线", kind: "main", status: "planned", summary: "", coreQuestion: "", sortOrder: 0, createdAt: "t", updatedAt: "t" }], nodePlotlines: [] };
const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, rootPath: null, rootExists: false, devProjectId: null, switchModule: vi.fn(), archived: false, onNotice: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks(); api.novelStoryPlanningSnapshot.mockResolvedValue(snapshot); api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelOutlineNodeDelete.mockResolvedValue({ ok: true });
  api.novelOutlineNodeDeleteImpact.mockResolvedValue({
    projectId: "p1", target: { ...node, revision: 1, plotlineIds: [] }, previewHash: "hash", nodes: [node],
    impact: { descendants: 0, nodesDeleted: 1, nodeLinksRemoved: 2, arcNodesDetached: 3, arcsTouched: 1, chaptersDeleted: 0, sceneLinksRemoved: 2, eventLinksRemoved: 1, scenesTouched: 1, timelineEventsTouched: 1, briefRefsRemoved: 5, briefRefVersionsRemoved: 2 },
    currentReferences: {
      scenes: [{ id: "s", title: "港口送别", updatedAt: "t" }],
      timelineEvents: [{ id: "e", title: "出海", updatedAt: "t" }],
    },
  });
});
afterEach(cleanup);
it("仅修改关联也锁住内部页签与选择操作，保存只调用一个带版本IPC", async () => {
  api.novelOutlineNodeSave.mockResolvedValue({ ...node, revision: 2, plotlineIds: ["plot"] });
  render(<StoryPlanningPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));
  fireEvent.click(await screen.findByRole("checkbox"));
  expect((screen.getByRole("tab", { name: /剧情线/ }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "新建子节点" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "保存节点" }));
  await waitFor(() => expect(api.novelOutlineNodeSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({ title: "幕一" }), "a", 1, ["plot"]));
  expect(api.novelOutlineNodePlotlinesSet).not.toHaveBeenCalled();
});
it("删除先展示真实影响，再提交同一预览版本和指纹", async () => {
  render(<StoryPlanningPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: /大纲/ }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("2 条剧情线关联"); expect(dialog.textContent).toContain("3 个弧光节点");
  expect(dialog.textContent).toContain("1 个场景（「港口送别」）将解除 2 条关联");
  expect(dialog.textContent).toContain("1 个时间事件（「出海」）将解除 1 条关联");
  expect(dialog.textContent).toContain("另将删除 5 条企划字段引用和 2 条引用版本记录");
  expect(dialog.textContent).toContain("企划原文保留");
  expect(api.novelOutlineNodeDelete).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "级联删除" }));
  await waitFor(() => expect(api.novelOutlineNodeDelete).toHaveBeenCalledExactlyOnceWith("p1", "a", true, 1, "hash"));
  expect(await screen.findByText("还没有建立结构化大纲")).toBeTruthy();
});

it.each([
  [undefined, undefined, "未提供完整企划引用影响"],
  [4, undefined, "已核实：4 条企划字段引用"],
  [undefined, 2, "已核实：2 条引用版本记录"],
  [0, 0, "另将删除 0 条企划字段引用和 0 条引用版本记录"],
  [-1, 2, "未提供完整企划引用影响"],
] as const)("删除大纲时，企划引用 %s 与版本 %s 分别区分真实数量与未知影响", async (briefRefsRemoved, briefRefVersionsRemoved, message) => {
  api.novelOutlineNodeDeleteImpact.mockResolvedValueOnce({
    projectId:"p1", target:{...node,revision:1,plotlineIds:[]}, previewHash:"actual-preview", nodes:[node],
    impact:{descendants:0,nodesDeleted:1,nodeLinksRemoved:0,arcNodesDetached:0,arcsTouched:1,chaptersDeleted:0,
      briefRefsRemoved,briefRefVersionsRemoved},
  });
  render(<StoryPlanningPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab",{name:/大纲/}));
  fireEvent.click(await screen.findByRole("button",{name:"删除"}));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(message);
  expect(dialog.textContent).toContain("企划原文保留");
  const button = within(dialog).getByRole("button",{name:"级联删除"}) as HTMLButtonElement;
  if (briefRefsRemoved !== 0 || briefRefVersionsRemoved !== 0) {
    expect(dialog.textContent).not.toContain("另将删除 0 条企划字段引用和 0 条引用版本记录");
    expect(dialog.textContent).toContain("无法核实");
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  } else expect(button.disabled).toBe(false);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(api.novelOutlineNodeDelete).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button",{name:"取消"}));
  expect(api.novelOutlineNodeDelete).not.toHaveBeenCalled();
});
