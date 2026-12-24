/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelPlotlineSave: vi.fn(), novelPlotlineReorder: vi.fn(), novelPlotlineDelete: vi.fn(), novelPlotlineDeleteImpact: vi.fn() }));
vi.mock("./ipc", () => api);
import { PlotlineBoard } from "./PlotlineBoard";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import type { NovelOutlineNode, NovelPlotline, NovelStoryPlanningSnapshot } from "./storyPlanning";
const a: NovelPlotline = { id: "a", projectId: "p1", name: "主线", kind: "main", status: "planned", summary: "", coreQuestion: "", sortOrder: 0, createdAt: "t", updatedAt: "t" };
const b: NovelPlotline = { ...a, id: "b", name: "支线", kind: "sub", sortOrder: 1 };
const snapshot: NovelStoryPlanningSnapshot = { brief: null, plotlineRevision: 1, nodes: [], plotlines: [a, b], nodePlotlines: [] };
const props = { projectId: "p1", snapshot, archived: false, refresh: vi.fn(), onNotice: vi.fn() };
const preview = (revision = 1) => ({
  projectId: "p1", target: { ...a, revision }, previewHash: `hash-${revision}`,
  impact: { nodeLinksRemoved: 2, weakThreadLinksPreserved: 1, nodesDeleted: 0, chaptersDeleted: 0, eventLinksRemoved: 1, timelineEventsTouched: 1 },
  currentReferences: { timelineEvents: [{ id: "e", title: "收到信", updatedAt: "t" }] },
});
beforeEach(() => {
  vi.clearAllMocks(); props.refresh.mockResolvedValue(undefined);
  api.novelPlotlineSave.mockResolvedValue(a); api.novelPlotlineReorder.mockResolvedValue([b, a]);
  api.novelPlotlineDelete.mockResolvedValue({ ok: true }); api.novelPlotlineDeleteImpact.mockResolvedValue(preview());
});
afterEach(cleanup);

it("空态只保留一个主操作：顶栏新建降为次级描边", () => {
  render(<PlotlineBoard {...props} snapshot={{ ...snapshot, plotlines: [] }} />);
  expect(screen.getByText("还没有剧情线")).toBeTruthy();
  expect(screen.getByRole("button", { name: "新建剧情线" }).className).toContain("novel-btn-ghost");
  expect(screen.getByRole("button", { name: "新建第一条剧情线" }).className).not.toContain("novel-btn-ghost");
});

it("外部更新或删除时保留草稿，显式放弃后才接受新基线", async () => {
  const view = render(<PlotlineBoard {...props} />);
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "保留草稿" } });
  view.rerender(<PlotlineBoard {...props} snapshot={{ ...snapshot, plotlines: [b], plotlineRevision: 2 }} />);
  expect(screen.getByDisplayValue("保留草稿")).toBeTruthy();
  expect((screen.getByRole("button", { name: "保存剧情线" }) as HTMLButtonElement).disabled).toBe(true);
  expect(activeModuleGuard()?.isDirty()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  expect(await screen.findByDisplayValue("支线")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "保存剧情线" }));
  await waitFor(() => expect(api.novelPlotlineSave).toHaveBeenCalledWith("p1", expect.objectContaining({ name: "支线" }), "b", 2));
});
it("删除预览列明需要解除的现行关联和保留的伏笔引用，刷新后重新预览", async () => {
  const view = render(<PlotlineBoard {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  let dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("2 个节点关联"); expect(dialog.textContent).toContain("1 个伏笔弱引用");
  expect(dialog.textContent).toContain("1 个时间事件（「收到信」）将解除 1 条关联");
  view.rerender(<PlotlineBoard {...props} snapshot={{ ...snapshot, plotlineRevision: 2 }} />);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  api.novelPlotlineDeleteImpact.mockResolvedValue(preview(2));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "删除剧情线" }));
  await waitFor(() => expect(api.novelPlotlineDelete).toHaveBeenCalledWith("p1", "a", 2, "hash-2"));
});
it("删除冲突不重试旧指纹，并保留可重新预览的对象", async () => {
  api.novelPlotlineDelete.mockRejectedValue(new Error("关联已变化，请重新预览并确认"));
  render(<PlotlineBoard {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "删除剧情线" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.getByDisplayValue("主线")).toBeTruthy();
  expect(api.novelPlotlineDelete).toHaveBeenCalledTimes(1);
});
it("排序提交完整列表与版本，刷新后可继续基于新版本保存", async () => {
  let view: ReturnType<typeof render>;
  props.refresh.mockImplementation(async () => { view.rerender(<PlotlineBoard {...props} snapshot={{ ...snapshot, plotlineRevision: 2, plotlines: [b, a] }} />); });
  view = render(<PlotlineBoard {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "下移" }));
  await waitFor(() => expect(api.novelPlotlineReorder).toHaveBeenCalledWith("p1", ["b", "a"], 1));
  await waitFor(() => expect((screen.getByRole("button", { name: "保存剧情线" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "排序后编辑" } });
  fireEvent.click(screen.getByRole("button", { name: "保存剧情线" }));
  await waitFor(() => expect(api.novelPlotlineSave).toHaveBeenCalledWith("p1", expect.objectContaining({ name: "排序后编辑" }), "a", 2));
});
it("缺版本禁止写入，归档后仍保护未保存草稿", () => {
  const view = render(<PlotlineBoard {...props} snapshot={{ ...snapshot, plotlineRevision: undefined }} />);
  expect((screen.getByRole("button", { name: "保存剧情线" }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<PlotlineBoard {...props} />);
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "归档草稿" } });
  view.rerender(<PlotlineBoard {...props} archived />);
  expect(screen.getByDisplayValue("归档草稿")).toBeTruthy(); expect(activeModuleGuard()?.isDirty()).toBe(true);
});
it("重复提交只写一次，卸载后的响应不通知或刷新", async () => {
  let resolve!: (value: NovelPlotline) => void;
  api.novelPlotlineSave.mockImplementation(() => new Promise<NovelPlotline>((done) => { resolve = done; }));
  const view = render(<PlotlineBoard {...props} />);
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "保存中草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "保存剧情线" }));
  fireEvent.click(screen.getByRole("button", { name: "保存中…" }));
  expect(api.novelPlotlineSave).toHaveBeenCalledTimes(1);
  view.unmount(); await act(async () => resolve(a));
  expect(props.refresh).not.toHaveBeenCalled(); expect(props.onNotice).not.toHaveBeenCalled();
});
it("提交成功但未取得新快照时，不倒退到旧稿或复活已删除对象", async () => {
  api.novelPlotlineSave.mockResolvedValue({ ...a, name: "已提交的新稿" });
  const view = render(<PlotlineBoard {...props} />);
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "已提交的新稿" } });
  fireEvent.click(screen.getByRole("button", { name: "保存剧情线" }));
  await waitFor(() => expect(props.refresh).toHaveBeenCalled());
  expect(screen.getByDisplayValue("已提交的新稿")).toBeTruthy();
  expect((screen.getByRole("button", { name: "保存剧情线" }) as HTMLButtonElement).disabled).toBe(true);
  view.unmount();
  render(<PlotlineBoard {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "删除剧情线" }));
  await waitFor(() => expect(api.novelPlotlineDelete).toHaveBeenCalled());
  expect(screen.queryByDisplayValue("主线")).toBeNull();
  expect(screen.queryByText("主线")).toBeNull();
});
it("旧后端只返回普通快照时拒绝删除，保留当前对象", async () => {
  api.novelPlotlineDeleteImpact.mockResolvedValue(snapshot);
  render(<PlotlineBoard {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  expect((await screen.findByRole("alert")).textContent).toContain("未取得完整删除预览");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.novelPlotlineDelete).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("主线")).toBeTruthy();
});

function node(id: string, title: string, parentId: string | null = null, sortOrder = 0): NovelOutlineNode {
  return { id, title, parentId, sortOrder, projectId: "p1", nodeKind: "beat", status: "planned",
    summary: "", targetChapterId: null, createdAt: "t", updatedAt: "t" };
}
function link(nodeId: string, plotlineId = "a", projectId = "p1") {
  return { id: `${projectId}:${plotlineId}:${nodeId}`, nodeId, plotlineId, projectId, createdAt: "t" };
}

it("按真实关联和大纲顺序展示本项目节点，同名节点以层级位置区分，归档仍可查看", () => {
  const onOpen = vi.fn();
  const linked = {
    ...snapshot, plotlines: [{ ...a, id: "foreign", projectId: "p2", name: "别书剧情线" }, a, b],
    nodes: [node("z", "交锋", "act2"), node("act2", "追击", null, 1), node("y", "交锋", "act1", 1),
      node("only-b", "旁观"), node("act1", "启程"), node("x", "交锋", "act1"),
      { ...node("foreign-node", "别书节点"), projectId: "p2" }],
    nodePlotlines: [link("z"), link("y"), link("x"), link("x"), link("missing"), link("foreign-node"),
      link("only-b", "a", "p2"), link("only-b", "b"), link("z", "b")],
  };
  render(<PlotlineBoard {...props} snapshot={linked} archived onOpenOutlineNode={onOpen} />);
  expect(screen.queryByText("别书剧情线")).toBeNull();
  expect(screen.getByRole("button", { name: /主线.*3 个节点/ })).toBeTruthy();
  const section = within(screen.getByRole("region", { name: "关联大纲节点" }));
  const buttons = section.getAllByRole("button", { name: /打开大纲节点/ });
  expect(buttons.map(row => row.getAttribute("data-outline-node-id"))).toEqual(["x", "y", "z"]);
  expect(buttons.map(row => row.textContent)).toEqual([
    expect.stringContaining("1.1 · 启程"), expect.stringContaining("1.2 · 启程"), expect.stringContaining("3.1 · 追击"),
  ]);
  fireEvent.click(buttons[1]);
  expect(onOpen).toHaveBeenLastCalledWith("y", "a", expect.any(Function));
  expect((screen.getByRole("button", { name: "保存剧情线" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /支线.*2 个节点/ }));
  fireEvent.click(screen.getByRole("button", { name: /打开大纲节点：交锋/ }));
  expect(onOpen).toHaveBeenLastCalledWith("z", "b", expect.any(Function));
});

it("长清单能展开和检索全部位置，清除搜索和变更剧情线后恢复相应清单", () => {
  const parent = node("parent", "尾声", null, 99);
  const nodes = Array.from({ length: 25 }, (_, i) => node(`n${i}`, `证词 ${i}`, i === 24 ? parent.id : null, i));
  const linked = { ...snapshot, nodes: [...nodes, parent], nodePlotlines: nodes.map(row => link(row.id)) };
  const onOpen = vi.fn();
  render(<PlotlineBoard {...props} snapshot={linked} onOpenOutlineNode={onOpen} />);
  const section = () => within(screen.getByRole("region", { name: "关联大纲节点" }));
  expect(section().getAllByRole("button", { name: /打开大纲节点/ })).toHaveLength(20);
  fireEvent.click(section().getByRole("button", { name: /显示更多节点/ }));
  expect(section().getAllByRole("button", { name: /打开大纲节点/ })).toHaveLength(25);
  const search = section().getByRole("textbox", { name: "搜索关联大纲节点" });
  fireEvent.change(search, { target: { value: "不存在" } });
  expect(section().getByRole("status").textContent).toBe("没有匹配的大纲节点。");
  fireEvent.change(search, { target: { value: "尾声" } });
  expect(section().getByRole("status").textContent).toBe("找到 1 个，共 25 个");
  fireEvent.click(section().getByRole("button", { name: /打开大纲节点：证词 24/ }));
  expect(onOpen).toHaveBeenLastCalledWith("n24", "a", expect.any(Function));
  fireEvent.click(section().getByRole("button", { name: "清除搜索" }));
  expect(section().getAllByRole("button", { name: /打开大纲节点/ })).toHaveLength(20);
  fireEvent.change(search, { target: { value: "证词 1" } });
  fireEvent.click(screen.getByRole("button", { name: /支线.*0 个节点/ }));
  expect(section().getByText("尚未关联大纲节点。")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /主线.*25 个节点/ }));
  expect(section().getByRole<HTMLInputElement>("textbox").value).toBe("");
});

it("草稿阻止节点跳转并取消先前的定位请求，新建剧情线不会带出之前的节点", () => {
  const linked = { ...snapshot, nodes: [node("n", "重逢")], nodePlotlines: [link("n")] };
  const onOpen = vi.fn();
  render(<PlotlineBoard {...props} snapshot={linked} onOpenOutlineNode={onOpen} />);
  const open = screen.getByRole<HTMLButtonElement>("button", { name: /打开大纲节点：重逢/ });
  fireEvent.click(open);
  const isCurrent = onOpen.mock.calls[0][2];
  expect(isCurrent()).toBe(true);
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "未保存的新线名" } });
  expect(isCurrent()).toBe(false);
  expect(open.disabled).toBe(true);
  fireEvent.click(open);
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(screen.getByDisplayValue("未保存的新线名")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  expect(open.disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "新建剧情线" }));
  expect(screen.queryByRole("region", { name: "关联大纲节点" })).toBeNull();
});
