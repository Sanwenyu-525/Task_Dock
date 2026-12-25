import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOperation } from "../lib/bridge";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import * as bridge from "./agentOperationRefresh";

const mocks = vi.hoisted(() => ({
  sync: vi.fn(), task: vi.fn(), note: vi.fn(), planning: vi.fn(),
}));
vi.mock("../lib/bridge", () => ({ agentOperationsSync: mocks.sync }));
vi.mock("../store/useTasksStore", () => ({ useTasksStore: { getState: () => ({ refresh: mocks.task }) } }));
vi.mock("../store/useNotesStore", () => ({ useNotesStore: { getState: () => ({ load: mocks.note }) } }));
vi.mock("../store/usePlanningStore", () => ({ refreshPlanningFromExternalChange: mocks.planning }));

function op(id: string, resourceKind: string, projectId: string, extra: Partial<AgentOperation> = {}): AgentOperation {
  return { id, resourceKind, projectId, interface: "rest", status: "committed", ...extra } as AgentOperation;
}
function emit(...recent: AgentOperation[]): void {
  for (const operation of recent) useAgentOperationsStore.getState().ingest(operation);
}

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => {
  bridge.disposeAgentOperationBusinessRefresh();
  useAgentOperationsStore.getState().reset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("外部操作业务刷新", () => {
  it("先订阅再收到启动历史，仅同轮带游标的增量触发刷新", async () => {
    bridge.ensureAgentOperationBusinessRefresh();
    mocks.sync.mockResolvedValueOnce({
      operations: [op("old", "task", "a")], cursor: { id: "old", updatedAt: "1" }, hasMore: true,
    }).mockResolvedValueOnce({
      operations: [op("new", "note", "b")], cursor: { id: "new", updatedAt: "2" }, hasMore: false,
    });
    await useAgentOperationsStore.getState().syncNow();
    vi.advanceTimersByTime(250);
    expect(useAgentOperationsStore.getState().recent.map((item) => item.id)).toEqual(["new", "old"]);
    expect(mocks.task).not.toHaveBeenCalled();
    expect(mocks.note).toHaveBeenCalledOnce();
  });
  it("启动页补齐实时看到的运行中操作时仍须刷新", async () => {
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("live", "task", "a", { status: "running" }));
    mocks.sync.mockResolvedValueOnce({ operations: [op("live", "task", "a")] });
    await useAgentOperationsStore.getState().syncNow();
    vi.advanceTimersByTime(250);
    expect(mocks.task).toHaveBeenCalledOnce();
  });
  it("增量提交关闭资源闪烁时仍然刷新业务", () => {
    bridge.ensureAgentOperationBusinessRefresh();
    useAgentOperationsStore.getState().ingest(op("silent", "task", "a"), { flash: false });
    vi.advanceTimersByTime(250);
    expect(mocks.task).toHaveBeenCalledOnce();
    expect(useAgentOperationsStore.getState().byId.silent).toBeUndefined();
  });
  it("后来的笔记操作不会覆盖规划操作归属项目", () => {
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("feature-a", "feature", "a"), op("note-b", "note", "b"));
    vi.advanceTimersByTime(250);
    expect(mocks.planning).toHaveBeenCalledWith("a");
    expect(mocks.note).toHaveBeenCalledOnce();
  });
  it("同一批多个规划项目都获得刷新且同项目合并", () => {
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("a1", "feature", "a"), op("b", "step", "b"), op("a2", "milestone", "a"));
    vi.advanceTimersByTime(250);
    expect(mocks.planning.mock.calls).toEqual([["a"], ["b"]]);
  });
  it("历史终态、MCP 和失败操作不触发业务刷新", () => {
    emit(op("old", "task", "a"));
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("mcp", "task", "a", { interface: "mcp" }), op("failed", "task", "a", { status: "failed" }));
    vi.advanceTimersByTime(250);
    expect(mocks.task).not.toHaveBeenCalled();
  });
  it("释放取消待执行刷新并退订，重新启动不会重放已有历史", () => {
    const subscribe = vi.spyOn(useAgentOperationsStore, "subscribe");
    bridge.ensureAgentOperationBusinessRefresh();
    bridge.ensureAgentOperationBusinessRefresh();
    expect(subscribe).toHaveBeenCalledOnce();
    emit(op("a", "feature", "a"));
    bridge.disposeAgentOperationBusinessRefresh();
    bridge.disposeAgentOperationBusinessRefresh();
    vi.advanceTimersByTime(250);
    emit(op("ignored", "note", "a"));
    vi.advanceTimersByTime(250);
    expect(mocks.note).not.toHaveBeenCalled();
    expect(mocks.planning).not.toHaveBeenCalled();
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("b", "task", "b"));
    vi.advanceTimersByTime(250);
    expect(mocks.task).toHaveBeenCalledOnce();
    expect(mocks.planning).not.toHaveBeenCalled();
    bridge.disposeAgentOperationBusinessRefresh();
  });
  it("中断恢复为提交会刷新，但同一终态详情更新不重复刷新", () => {
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("a", "task", "a", { status: "interrupted" }));
    emit(op("a", "task", "a"));
    vi.advanceTimersByTime(250);
    emit(op("a", "task", "a", { detail: "新详情" }));
    vi.advanceTimersByTime(250);
    expect(mocks.task).toHaveBeenCalledOnce();
    bridge.disposeAgentOperationBusinessRefresh();
  });
});
