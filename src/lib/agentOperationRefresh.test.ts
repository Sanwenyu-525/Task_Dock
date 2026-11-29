import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOperation } from "./bridge";

const mocks = vi.hoisted(() => ({
  recent: [] as AgentOperation[],
  listener: null as null | ((state: { recent: AgentOperation[] }, prev: { recent: AgentOperation[] }) => void),
  off: vi.fn(), task: vi.fn(), note: vi.fn(), planning: vi.fn(),
}));
vi.mock("../store/useAgentOperationsStore", () => ({ useAgentOperationsStore: {
  getState: () => ({ recent: mocks.recent }),
  subscribe: (listener: typeof mocks.listener) => { mocks.listener = listener; return mocks.off; },
} }));
vi.mock("../store/useTasksStore", () => ({ useTasksStore: { getState: () => ({ refresh: mocks.task }) } }));
vi.mock("../store/useNotesStore", () => ({ useNotesStore: { getState: () => ({ load: mocks.note }) } }));
vi.mock("../store/usePlanningStore", () => ({ refreshPlanningFromExternalChange: mocks.planning }));

function op(id: string, resourceKind: string, projectId: string, extra: Partial<AgentOperation> = {}): AgentOperation {
  return { id, resourceKind, projectId, interface: "rest", status: "committed", ...extra } as AgentOperation;
}
function emit(...recent: AgentOperation[]): void {
  const prev = mocks.recent;
  mocks.recent = recent;
  mocks.listener?.({ recent }, { recent: prev });
}

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); vi.clearAllMocks(); mocks.recent = []; mocks.listener = null; });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("外部操作业务刷新", () => {
  it("后来的笔记操作不会覆盖规划操作归属项目", async () => {
    const bridge = await import("./agentOperationRefresh");
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("feature-a", "feature", "a"), op("note-b", "note", "b"));
    vi.advanceTimersByTime(250);
    expect(mocks.planning).toHaveBeenCalledWith("a");
    expect(mocks.note).toHaveBeenCalledOnce();
  });
  it("同一批多个规划项目都获得刷新且同项目合并", async () => {
    const bridge = await import("./agentOperationRefresh");
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("a1", "feature", "a"), op("b", "step", "b"), op("a2", "milestone", "a"));
    vi.advanceTimersByTime(250);
    expect(mocks.planning.mock.calls).toEqual([["a"], ["b"]]);
  });
  it("历史终态、MCP 和失败操作不触发业务刷新", async () => {
    mocks.recent = [op("old", "task", "a")];
    const bridge = await import("./agentOperationRefresh");
    bridge.ensureAgentOperationBusinessRefresh();
    emit(...mocks.recent, op("mcp", "task", "a", { interface: "mcp" }), op("failed", "task", "a", { status: "failed" }));
    vi.advanceTimersByTime(250);
    expect(mocks.task).not.toHaveBeenCalled();
  });
  it("释放取消待执行刷新并退订，重新启动不会重放已有历史", async () => {
    const bridge = await import("./agentOperationRefresh");
    bridge.ensureAgentOperationBusinessRefresh();
    emit(op("a", "feature", "a"));
    bridge.disposeAgentOperationBusinessRefresh();
    bridge.disposeAgentOperationBusinessRefresh();
    vi.advanceTimersByTime(250);
    expect(mocks.off).toHaveBeenCalledOnce();
    expect(mocks.planning).not.toHaveBeenCalled();
    bridge.ensureAgentOperationBusinessRefresh();
    emit(...mocks.recent, op("b", "task", "b"));
    vi.advanceTimersByTime(250);
    expect(mocks.task).toHaveBeenCalledOnce();
    expect(mocks.planning).not.toHaveBeenCalled();
    bridge.disposeAgentOperationBusinessRefresh();
  });
  it("中断恢复为提交会刷新，但同一终态详情更新不重复刷新", async () => {
    const bridge = await import("./agentOperationRefresh");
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
