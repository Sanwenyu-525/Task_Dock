// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AgentConsoleSessions, {
  agentConsoleStatus, groupAgentConsoleSessions, type AgentConsoleCandidateRow,
} from "./AgentConsoleSessions";
import type { DevAgentRunCandidate } from "./types";

function makeRow(
  candidate: Partial<DevAgentRunCandidate> = {},
  taskId = "task-a",
  taskTitle = "任务甲",
): AgentConsoleCandidateRow {
  return { taskId, taskTitle, candidate: {
    sourceId: "codex-source",
    sessionId: "database-session",
    sessionExternalId: "external-1",
    sessionTitle: "真实会话",
    sessionStatus: "idle",
    linkOrigin: "user",
    runExternalId: "round-1",
    runTaskTitle: "首轮",
    runStatus: "completed",
    endedAt: "2026-12-10T10:00:00Z",
    updatedAt: "2026-12-10T11:00:00Z",
    acceptedRecordId: null,
    acceptedVerdict: null,
    acceptedAt: null,
    ...candidate,
  } };
}

afterEach(cleanup);

describe("Agent 接续：当前项目可核对会话", () => {
  it("按来源和外部会话 ID 分组，保留多任务并使用最新轮次和会话状态", () => {
    const sessions = groupAgentConsoleSessions([
      makeRow(),
      makeRow({ runExternalId: "round-2", sessionStatus: "running", updatedAt: "2026-12-11T11:00:00Z" }, "task-b", "任务乙"),
      makeRow({ sourceId: "another-source", updatedAt: "invalid", endedAt: null }),
      makeRow(),
    ]);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].latest).toMatchObject({ runExternalId: "round-2", sessionStatus: "running" });
    expect(sessions[0].tasks).toEqual([{ id: "task-a", title: "任务甲" }, { id: "task-b", title: "任务乙" }]);
    expect(sessions[1].latest.sourceId).toBe("another-source");
    expect(agentConsoleStatus("idle")).toEqual({ label: "空闲", tone: "neutral" });
    expect(agentConsoleStatus("external-status")).toEqual({ label: "external-status", tone: "neutral" });
  });

  it("按真实会话状态筛选并显式选择多任务，不将轮次结论冒充会话状态", () => {
    const onPickTask = vi.fn(), onOpenSession = vi.fn(), onStatusFilterChange = vi.fn();
    render(<AgentConsoleSessions loading={false} partial={false}
      rows={[
        makeRow(),
        makeRow({ sessionStatus: "running", runExternalId: "round-2", updatedAt: "2026-12-11T11:00:00Z" }, "task-b", "任务乙"),
        makeRow({ sessionTitle: "其他会话", sessionExternalId: "external-2" }, "task-c", "任务丙"),
      ]}
      onPickTask={onPickTask} onOpenSession={onOpenSession} onStatusFilterChange={onStatusFilterChange} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    const header = screen.getByRole("heading", { name: "可核对会话" }).parentElement!;
    expect(within(header).getByText("已读取 2 个会话")).toBeTruthy();
    expect(within(header).getByRole("combobox", { name: "会话状态" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "当前项目的已读取会话" })).getByText("进行中")).toBeTruthy();
    expect(screen.queryByText("已完成")).toBeNull();
    expect(onPickTask).not.toHaveBeenCalled();

    // 状态筛选是全局 Select（combobox + listbox），展开后选「进行中」。
    fireEvent.click(screen.getByRole("combobox", { name: "会话状态" }));
    fireEvent.click(screen.getByRole("option", { name: "进行中" }));
    expect(onStatusFilterChange).toHaveBeenCalledWith("running");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(within(header).getByText("已读取 2 个会话")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "其他会话" })).toBeNull();
    const tasks = within(screen.getByRole("group", { name: "真实会话的关联任务" }));
    expect(tasks.getByRole("button", { name: "任务甲" })).toBeTruthy();
    fireEvent.click(tasks.getByRole("button", { name: "任务乙" }));
    expect(onPickTask).toHaveBeenCalledExactlyOnceWith("task-b");

    fireEvent.click(screen.getByRole("button", { name: "打开会话：真实会话" }));
    expect(onOpenSession).toHaveBeenCalledExactlyOnceWith("codex-source", "external-1");
  });

  it("区分空列表、仅读部分与仍在读取，且从不渲染假会话入口", () => {
    const onPickTask = vi.fn();
    const view = render(<AgentConsoleSessions rows={[]} loading={false} partial={false} onPickTask={onPickTask} />);
    expect(screen.getByText("当前项目暂无可核对会话")).toBeTruthy();
    expect(screen.getByText("关联任务产生的 Agent 轮次候选将在这里展示")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/不是全量运行队列/)).toBeTruthy();
    view.rerender(<AgentConsoleSessions rows={[]} loading={false} partial onPickTask={onPickTask} />);
    expect(screen.getByText(/只读取了部分关联任务/)).toBeTruthy();
    expect(screen.getByText("已读取范围内暂无可核对会话")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /打开会话/ })).toBeNull();
    view.rerender(<AgentConsoleSessions rows={[]} loading partial={false} onPickTask={onPickTask} />);
    expect(screen.queryByText("已读取 0 个会话")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("正在读取项目关联会话");
    expect(screen.queryByText("当前项目暂无可核对会话")).toBeNull();
  });
});
