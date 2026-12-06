// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentOperation } from "../../../lib/bridge";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import { AgentOperationWindowFeedback } from "./AgentOperationWindowFeedback";

const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
function operation(patch: Partial<AgentOperation> = {}): AgentOperation {
  return {
    id: "external-1", agentId: "codex", actorKind: "agent", interface: "mcp",
    action: "task.update", resourceKind: "task", resourceId: "task-1", projectId: "project-1",
    status: "running", phase: "writing", requestId: "", stateRevision: 1,
    startedAt: "2026-12-03T00:00:00Z", updatedAt: "2026-12-03T00:00:00Z",
    errorCode: "", detail: "", ...patch,
  };
}
afterEach(() => {
  cleanup();
  useAgentOperationsStore.getState().reset();
  vi.useRealTimers();
  if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
  else Reflect.deleteProperty(document, "visibilityState");
});

describe("AgentOperationWindowFeedback", () => {
  it("显示外部 Agent 运行态，忽略本机、系统和 MCP 的完成记录", () => {
    const { container } = render(<AgentOperationWindowFeedback />);
    expect(container.firstChild).toBeNull();
    act(() => {
      useAgentOperationsStore.getState().ingest(operation({ id: "local", actorKind: "local", interface: "ui" }));
      useAgentOperationsStore.getState().ingest(operation({ id: "system", actorKind: "system", interface: "system" }));
      useAgentOperationsStore.getState().ingest(operation({ id: "agent-ui", interface: "ui" }));
      useAgentOperationsStore.getState().ingest(operation({ id: "finished", status: "committed", phase: "done" }));
    });
    expect(container.firstChild).toBeNull();
    act(() => useAgentOperationsStore.getState().ingest(operation()));
    expect(container.querySelectorAll(".agent-op-window-feedback")).toHaveLength(1);
    expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });

  it("首次见到 CLI 完成态时短暂点亮，保持真实状态且相同记录不续时", () => {
    vi.useFakeTimers();
    const { container } = render(<AgentOperationWindowFeedback />);
    const done = operation({ interface: "cli", status: "committed", phase: "done" });
    const store = useAgentOperationsStore.getState();
    act(() => store.ingest(done));
    expect(container.querySelectorAll(".agent-op-window-feedback")).toHaveLength(1);
    expect(useAgentOperationsStore.getState().activeCount).toBe(0);
    expect(useAgentOperationsStore.getState().index["task:task-1"]?.[0].status).toBe("committed");
    act(() => { vi.advanceTimersByTime(700); store.ingest(done); });
    act(() => vi.advanceTimersByTime(499));
    expect(container.childElementCount).toBe(1);
    act(() => vi.advanceTimersByTime(1));
    expect(container.firstChild).toBeNull();
    expect(useAgentOperationsStore.getState().index["task:task-1"]?.[0].status).toBe("committed");
    act(() => vi.advanceTimersByTime(3100));
    expect(useAgentOperationsStore.getState().index["task:task-1"]).toBeUndefined();
  });

  it("启动历史和普通 CLI 终态不亮，连续的 Agent 短操作共用一层直到最新提示到期", () => {
    vi.useFakeTimers();
    const { container } = render(<AgentOperationWindowFeedback />);
    const done = operation({ interface: "cli", status: "committed", phase: "done" });
    const store = useAgentOperationsStore.getState();
    act(() => {
      store.ingest({ ...done, id: "history" }, { flash: false });
      store.ingest({ ...done, id: "local-cli", actorKind: "local" });
    });
    expect(container.firstChild).toBeNull();
    act(() => store.ingest(done));
    act(() => vi.advanceTimersByTime(800));
    act(() => store.ingest({ ...done, id: "second" }));
    act(() => vi.advanceTimersByTime(500));
    expect(container.childElementCount).toBe(1);
    act(() => vi.advanceTimersByTime(700));
    expect(container.firstChild).toBeNull();
  });

  it("CLI 在两次通知间快速完成时，从首次亮起计时，任务行立即显示真实结果", () => {
    vi.useFakeTimers();
    const { container } = render(<AgentOperationWindowFeedback />);
    const running = operation({ interface: "cli" });
    const store = useAgentOperationsStore.getState();
    act(() => store.ingest(running));
    act(() => vi.advanceTimersByTime(30));
    act(() => store.ingest({ ...running, status: "committed", phase: "done", stateRevision: 2 }));
    expect(useAgentOperationsStore.getState().activeCount).toBe(0);
    expect(useAgentOperationsStore.getState().index["task:task-1"]?.[0].status).toBe("committed");
    expect(container.childElementCount).toBe(1);
    act(() => vi.advanceTimersByTime(1170));
    expect(container.firstChild).toBeNull();
  });

  it("快速写入发生冲突时显示紫边，并在资源上保留冲突结果", () => {
    const { container } = render(<AgentOperationWindowFeedback />);
    const conflict = operation({ interface: "cli", status: "conflict", phase: "done" });
    act(() => useAgentOperationsStore.getState().ingest(conflict));
    expect(container.childElementCount).toBe(1);
    expect(useAgentOperationsStore.getState().activeCount).toBe(0);
    expect(useAgentOperationsStore.getState().index["task:task-1"]?.[0].status).toBe("conflict");
  });

  it("多 Agent 只绘制一层，最后一个运行操作结束后移除", () => {
    vi.useFakeTimers();
    act(() => {
      useAgentOperationsStore.getState().ingest(operation());
      useAgentOperationsStore.getState().ingest(operation({ id: "external-2", agentId: "other", interface: "cli" }));
    });
    const { container } = render(<AgentOperationWindowFeedback />);
    act(() => vi.advanceTimersByTime(1600));
    expect(container.childElementCount).toBe(1);
    act(() => useAgentOperationsStore.getState().ingest(operation({ status: "committed", phase: "done", stateRevision: 2 })));
    expect(container.childElementCount).toBe(1);
    act(() => useAgentOperationsStore.getState().ingest(operation({ id: "external-2", agentId: "other", interface: "cli", status: "conflict", phase: "done", stateRevision: 2 })));
    expect(container.firstChild).toBeNull();
  });

  it("胶囊门控和页面隐藏均停止绘制，恢复时只显示仍在运行的操作", () => {
    act(() => useAgentOperationsStore.getState().ingest(operation()));
    const { container, rerender } = render(<AgentOperationWindowFeedback visible={false} />);
    expect(container.firstChild).toBeNull();
    rerender(<AgentOperationWindowFeedback />);
    expect(container.childElementCount).toBe(1);
    act(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(container.firstChild).toBeNull();
    act(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(container.childElementCount).toBe(1);
  });
});
