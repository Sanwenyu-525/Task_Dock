/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelPlotlineSave: vi.fn(), novelPlotlineReorder: vi.fn(), novelPlotlineDelete: vi.fn(), novelPlotlineDeleteImpact: vi.fn() }));
vi.mock("./ipc", () => api);
import { PlotlineBoard } from "./PlotlineBoard";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import type { NovelPlotline, NovelStoryPlanningSnapshot } from "./storyPlanning";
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
