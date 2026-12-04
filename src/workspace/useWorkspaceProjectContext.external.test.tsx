// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentOperation, WorkspaceItem } from "../lib/bridge";
const visibility = vi.hoisted(() => ({ visible: true }));
const bridge = vi.hoisted(() => ({
  workspaceInstanceGet: vi.fn(), workspaceInstanceSave: vi.fn(), workspaceItemList: vi.fn(),
  workspaceItemSave: vi.fn(), workspaceItemDelete: vi.fn(), workspaceTaskLinkList: vi.fn(),
  workspaceTaskLinkAdd: vi.fn(), workspaceTaskUnlink: vi.fn(), listTasks: vi.fn(),
  devProjectList: vi.fn(), devProjectProbe: vi.fn(),
}));
vi.mock("../lib/bridge", () => bridge);
vi.mock("../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => visibility.visible }));
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { useWorkspaceProjectContext } from "./useWorkspaceProjectContext";
import { WORKSPACE_PROFILES } from "./workspaceProfiles";

const item = (title: string): WorkspaceItem => ({ id: "item", projectId: "n", title, stage: "章节", status: "todo", parentId: null, sortOrder: 0, metadataJson: "{}", revision: 1, createdAt: "", updatedAt: "" });
function publish(id: string, patch: Partial<AgentOperation> = {}) {
  act(() => useAgentOperationsStore.setState({ recent: [{ id, projectId: "n", status: "committed", resourceKind: "development.item", ...patch } as AgentOperation] }));
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); visibility.visible = true;
  useAgentOperationsStore.setState({ recent: [] });
  bridge.workspaceInstanceGet.mockImplementation(async (pid) => ({ instance: { projectId: pid, layoutJson: "{}" } }));
  bridge.workspaceItemList.mockResolvedValue({ items: [item("原事项")] });
  bridge.workspaceTaskLinkList.mockResolvedValue({ links: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("公共 CLI 事项与任务关联提交后刷新；忽略其他项目、失败和专业资料操作", async () => {
  const hook = renderHook(() => useWorkspaceProjectContext("n", WORKSPACE_PROFILES.novel)); await flush();
  expect(hook.result.current.items[0].title).toBe("原事项");
  const initial = bridge.workspaceItemList.mock.calls.length;
  publish("foreign", { projectId: "other" });
  publish("failed", { status: "failed" });
  publish("character", { resourceKind: "novel.character" });
  act(() => vi.advanceTimersByTime(250)); await flush();
  expect(bridge.workspaceItemList).toHaveBeenCalledTimes(initial);
  bridge.workspaceItemList.mockResolvedValue({ items: [item("CLI 更新事项")] });
  publish("item"); act(() => vi.advanceTimersByTime(250)); await flush();
  expect(hook.result.current.items[0].title).toBe("CLI 更新事项");
  const layouts = bridge.workspaceInstanceGet.mock.calls.length;
  publish("link", { resourceKind: "task_link" }); act(() => vi.advanceTimersByTime(250)); await flush();
  expect(bridge.workspaceTaskLinkList.mock.calls.length).toBeGreaterThan(1);
  expect(bridge.workspaceInstanceGet).toHaveBeenCalledTimes(layouts);
});

it("隐藏期间暂停，恢复补读；项目切换不接收旧项目的刷新结果", async () => {
  const hook = renderHook(({ pid }) => useWorkspaceProjectContext(pid, WORKSPACE_PROFILES.novel), { initialProps: { pid: "n" } }); await flush();
  visibility.visible = false; hook.rerender({ pid: "n" }); const initial = bridge.workspaceItemList.mock.calls.length;
  publish("hidden"); act(() => vi.advanceTimersByTime(250)); await flush();
  expect(bridge.workspaceItemList).toHaveBeenCalledTimes(initial);
  bridge.workspaceItemList.mockResolvedValue({ items: [item("恢复更新")] });
  visibility.visible = true; hook.rerender({ pid: "n" }); await flush();
  expect(hook.result.current.items[0].title).toBe("恢复更新");
  let resolve!: (value: { items: WorkspaceItem[] }) => void;
  bridge.workspaceItemList.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  publish("slow"); act(() => vi.advanceTimersByTime(250)); await flush();
  bridge.workspaceItemList.mockResolvedValue({ items: [{ ...item("新项目"), projectId: "new" }] });
  hook.rerender({ pid: "new" }); await flush();
  await act(async () => resolve({ items: [item("旧项目慢响应")] }));
  expect(hook.result.current.projectId).toBe("new"); expect(hook.result.current.items[0].title).toBe("新项目");
});

it("同项目连续外部提交时旧读取不能覆盖新读取，卸载后不再读取", async () => {
  const hook = renderHook(() => useWorkspaceProjectContext("n", WORKSPACE_PROFILES.novel)); await flush();
  let resolve!: (value: { items: WorkspaceItem[] }) => void;
  bridge.workspaceItemList.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  publish("first"); act(() => vi.advanceTimersByTime(250)); await flush();
  bridge.workspaceItemList.mockResolvedValue({ items: [item("最新提交")] });
  publish("second"); act(() => vi.advanceTimersByTime(250)); await flush();
  await act(async () => resolve({ items: [item("较早提交")] }));
  expect(hook.result.current.items[0].title).toBe("最新提交");
  const reads = bridge.workspaceItemList.mock.calls.length; hook.unmount();
  publish("unmounted"); act(() => vi.advanceTimersByTime(250)); await flush();
  expect(bridge.workspaceItemList).toHaveBeenCalledTimes(reads);
});

it("任务关联的独立刷新不会丢弃仍在途的事项读取", async () => {
  const hook = renderHook(() => useWorkspaceProjectContext("n", WORKSPACE_PROFILES.novel)); await flush();
  let resolve!: (value: { items: WorkspaceItem[] }) => void;
  bridge.workspaceItemList.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  publish("item-inflight"); act(() => vi.advanceTimersByTime(250)); await flush();
  bridge.workspaceTaskLinkAdd.mockResolvedValue({ ok: true });
  bridge.workspaceTaskLinkList.mockResolvedValue({ links: [{ projectId: "n", taskId: "task", title: "CLI 任务" }] });
  await act(async () => { await hook.result.current.addTaskLink("task"); });
  await act(async () => resolve({ items: [item("事项新结果")] }));
  expect(hook.result.current.items[0].title).toBe("事项新结果");
  expect(hook.result.current.links[0].taskId).toBe("task");
});
