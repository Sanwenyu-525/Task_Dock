// @vitest-environment jsdom
//! AgentOperationIndicator / AgentOperationHighlight 的展示契约：
//! 身份、状态、多 Agent、不拦截交互、无操作时不渲染。

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentOperation } from "../../../lib/bridge";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import { AgentOperationHighlight, useAgentOperationSurface } from "./AgentOperationHighlight";
import { AgentOperationIndicator } from "./AgentOperationIndicator";

function op(overrides: Partial<AgentOperation> = {}): AgentOperation {
  return {
    id: "op-1",
    agentId: "codex",
    actorKind: "agent",
    interface: "mcp",
    action: "task.update",
    resourceKind: "task",
    resourceId: "t-1",
    projectId: "p-1",
    status: "running",
    phase: "writing",
    requestId: "",
    startedAt: "2026-11-21T01:00:00.000Z",
    updatedAt: "2026-11-21T01:00:00.000Z",
    errorCode: "",
    detail: "",
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  useAgentOperationsStore.getState().reset();
});

describe("AgentOperationIndicator", () => {
  it("展示 Agent 身份与状态，多于上限时折叠为 +N", () => {
    const ops = [
      op({ id: "a", agentId: "codex" }),
      op({ id: "b", agentId: "claude" }),
      op({ id: "c", agentId: "gemini" }),
    ];
    render(<AgentOperationIndicator operations={ops} max={2} />);
    expect(screen.getByText("codex")).toBeTruthy();
    expect(screen.getByText("claude")).toBeTruthy();
    expect(screen.queryByText("gemini")).toBeNull();
    expect(screen.getByText("+1")).toBeTruthy();
    expect(screen.getAllByText("进行中").length).toBe(2);
  });

  it("没有操作时不渲染任何节点", () => {
    const { container } = render(<AgentOperationIndicator operations={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("窄行优先展示仍在运行的主体，不被较新的结束操作挤到 +N", () => {
    const { container } = render(
      <AgentOperationIndicator operations={[
        op({ id: "finished", agentId: "claude", status: "committed" }),
        op({ id: "active", agentId: "codex" }),
      ]} max={1} />,
    );
    expect(screen.getByText("codex")).toBeTruthy();
    expect(screen.queryByText("claude")).toBeNull();
    expect(screen.getByText("进行中")).toBeTruthy();
    expect(screen.getByText("+1")).toBeTruthy();
    expect(container.firstElementChild?.getAttribute("data-agent-op-status")).toBe("running");
  });
});

describe("AgentOperationHighlight", () => {
  it("自动查找资源操作，并把高亮类名挂到宿主元素上（不新增包裹层）", () => {
    useAgentOperationsStore.getState().ingest(op());
    const { container } = render(
      <AgentOperationHighlight resourceKind="task" resourceId="t-1">
        <div className="task-card">任务内容</div>
      </AgentOperationHighlight>,
    );
    const host = container.querySelector(".task-card");
    expect(host).toBeTruthy();
    expect(host?.className).toContain("agent-op-surface--running");
    expect(host?.className).not.toContain("agent-op-surface--settled");
    expect(host?.getAttribute("data-agent-op")).toBe("running");
    expect(host?.getAttribute("data-agent-op-status")).toBe("running");
    // 宿主仍是唯一子节点：没有插入新的块级包裹层
    expect(container.firstChild).toBe(host);
    expect(host?.textContent).toContain("任务内容");
    expect(host?.textContent).toContain("codex");
  });

  it("其他资源的操作不会命中当前资源", () => {
    useAgentOperationsStore.getState().ingest(op({ resourceId: "t-2" }));
    const { container } = render(
      <AgentOperationHighlight resourceKind="task" resourceId="t-1">
        <div className="task-card">任务内容</div>
      </AgentOperationHighlight>,
    );
    const host = container.querySelector(".task-card");
    expect(host?.className).not.toContain("agent-op-surface--running");
    expect(screen.queryByText("codex")).toBeNull();
  });

  it.each(["committed", "failed", "conflict", "interrupted"] as const)(
    "%s 保留真实结果状态，不把全部结束操作标成成功",
    (status) => {
      useAgentOperationsStore.getState().ingest(op({ status }));
      const { container } = render(
        <AgentOperationHighlight resourceKind="task" resourceId="t-1">
          <div className="task-card">任务内容</div>
        </AgentOperationHighlight>,
      );
      const host = container.querySelector(".task-card");
      expect(host?.getAttribute("data-agent-op")).toBe("settled");
      expect(host?.getAttribute("data-agent-op-status")).toBe(status);
      expect(host?.className).toContain(`agent-op-surface--${status}`);
      expect(host?.className).not.toContain("agent-op-surface--running");
      if (status !== "committed") {
        expect(host?.className).not.toContain("agent-op-surface--committed");
      }
      // 手工拼接 className 的既有宿主也能取到状态，毋须改写业务属性。
      const { result } = renderHook(() => useAgentOperationSurface("task", "t-1"));
      expect(result.current.surfaceProps.className).toContain(`agent-op-surface--${status}`);
    },
  );

  it("保留手动选中属性、焦点与点击，清除操作后不残留状态", () => {
    const click = vi.fn();
    render(
      <AgentOperationHighlight resourceKind="task" resourceId="t-1" indicatorMax={1}>
        <button className="task-card is-selected" data-task-id="t-1" aria-pressed="true" onClick={click}>
          任务内容
        </button>
      </AgentOperationHighlight>,
    );
    const host = screen.getByRole("button");
    host.focus();
    act(() => {
      for (const id of ["a", "b", "c"]) useAgentOperationsStore.getState().ingest(op({ id }));
    });
    expect(host.className).toContain("is-selected");
    expect(host.getAttribute("data-task-id")).toBe("t-1");
    expect(host.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(host);
    expect(host.querySelectorAll(".agent-op-chip-agent")).toHaveLength(1);
    expect(screen.getByText("+2")).toBeTruthy();
    fireEvent.click(host);
    expect(click).toHaveBeenCalledTimes(1);
    act(() => useAgentOperationsStore.getState().reset());
    expect(host.getAttribute("data-agent-op")).toBeNull();
    expect(host.getAttribute("data-agent-op-status")).toBeNull();
    expect(host.className).not.toContain("agent-op-surface--");
    expect(host.querySelector(".agent-op-indicator")).toBeNull();
    expect(host.getAttribute("aria-pressed")).toBe("true");
  });

  it("无宿主时退回内联指示器（用于表格/标题行）", () => {
    useAgentOperationsStore.getState().ingest(op());
    render(<AgentOperationHighlight resourceKind="task" resourceId="t-1" />);
    expect(screen.getByText("codex")).toBeTruthy();
  });
});
