// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentConsoleActivity, type AgentConsoleEvent } from "./AgentConsoleActivity";

afterEach(cleanup);

describe("Agent 接续动态", () => {
  it("真实交接和验收按时间倒序，重复的来源记录只出现一次，打开对应任务", () => {
    const handoff: AgentConsoleEvent = { kind: "handoff", id: "same", taskId: "task-a", taskTitle: "甲任务", at: "2026-12-10T01:00:00+08:00", title: "交接包一" };
    const acceptance: AgentConsoleEvent = { kind: "acceptance", id: "same", taskId: "task-b", taskTitle: "乙任务", at: "2026-12-10T07:00:00Z", verdict: "fail" };
    const pick = vi.fn();
    render(<AgentConsoleActivity events={[handoff, acceptance, handoff]} loading={false} partial={false} onSelectTask={pick} />);
    const rows = within(screen.getByRole("list", { name: "动态列表" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0].firstElementChild).toHaveProperty("dateTime", acceptance.at);
    expect(rows[1].firstElementChild).toHaveProperty("dateTime", handoff.at);
    expect(within(rows[0]).getByText("人工验收 · 未通过")).toBeTruthy();
    fireEvent.click(within(rows[1]).getByRole("button", { name: /甲任务/ }));
    expect(pick).toHaveBeenCalledWith("task-a");
  });

  it("成功读取且没有记录时展示紧凑空态；加载中不冒充没有记录", () => {
    const onSelectTask = vi.fn();
    const { rerender } = render(<AgentConsoleActivity events={[]} loading partial={false} onSelectTask={onSelectTask} />);
    expect(screen.getByRole("status").textContent).toBe("正在读取协作动态…");
    expect(screen.queryByText("暂无交接或人工验收记录")).toBeNull();

    rerender(<AgentConsoleActivity events={[]} loading={false} partial={false} onSelectTask={onSelectTask} />);
    const empty = screen.getByText("暂无交接或人工验收记录").closest(".d1-agent-compact-empty");
    expect(empty?.querySelector(".d1-agent-compact-empty-icon")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("读部分数据时的无记录不冒充完整项目没有记录", () => {
    render(<AgentConsoleActivity events={[]} loading={false} partial onSelectTask={vi.fn()} />);
    expect(screen.getByText("已读取的任务中没有交接或验收记录。")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });
});
