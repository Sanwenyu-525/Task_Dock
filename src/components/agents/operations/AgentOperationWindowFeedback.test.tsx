// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
  if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
  else Reflect.deleteProperty(document, "visibilityState");
});

describe("AgentOperationWindowFeedback", () => {
  it("只由外部 Agent 的真实运行态触发，与本机用户、系统及终态隔离", () => {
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

  it("多 Agent 只绘制一层，最后一个运行操作结束后移除", () => {
    act(() => {
      useAgentOperationsStore.getState().ingest(operation());
      useAgentOperationsStore.getState().ingest(operation({ id: "external-2", agentId: "other", interface: "cli" }));
    });
    const { container } = render(<AgentOperationWindowFeedback />);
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
