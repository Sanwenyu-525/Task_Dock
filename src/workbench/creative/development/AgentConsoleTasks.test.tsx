// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentConsoleTasks } from "./AgentConsoleTasks";
import type { DwsTaskRef } from "./types";

const first: DwsTaskRef = {
  taskId: "t1", title: "任务一", status: "in_progress", priority: 1, dueAt: null,
  linkOrigin: "workspace_link", linkOrigins: ["workspace_link"], planPhaseId: null, planPhaseCurrent: false,
};
const second = { ...first, taskId: "t2", title: "任务二", status: "completed" };

afterEach(cleanup);

describe("AgentConsoleTasks", () => {
  it("标题展示总数，滚动区中的任务仍能定位，任务关联入口照常", () => {
    const onSelectTask = vi.fn();
    const onManage = vi.fn();
    render(<AgentConsoleTasks tasks={[first, second]} handoffs={{}} selectedTaskId="t1"
      onSelectTask={onSelectTask} onManage={onManage} />);
    expect(screen.getByRole("heading", { name: /协作任务.*2 项/ })).toBeTruthy();
    const scroll = screen.getByRole("region", { name: "关联任务滚动区" });
    expect(scroll.tabIndex).toBe(0);
    expect(within(scroll).getByRole("button", { name: "任务一" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(scroll).getByRole("button", { name: "任务二" }));
    fireEvent.click(screen.getByRole("button", { name: "管理任务关联" }));
    expect(onSelectTask).toHaveBeenCalledWith("t2");
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it("已关联但筛选无结果时给出不同提示，清单总数不变", () => {
    render(<AgentConsoleTasks tasks={[first]} handoffs={{}} selectedTaskId={null}
      onSelectTask={vi.fn()} onManage={vi.fn()} />);
    fireEvent.click(screen.getByRole("combobox", { name: "协作任务筛选" }));
    fireEvent.click(screen.getByRole("option", { name: "已完成任务" }));
    expect(screen.getByRole("status").textContent).toContain("没有符合当前筛选的任务。");
    expect(screen.getByRole("heading", { name: /协作任务.*1 项/ })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "关联任务滚动区" })).toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: "协作任务筛选" }));
    fireEvent.click(screen.getByRole("option", { name: "候选会话进行中" }));
    expect(screen.getByRole("status").textContent).toContain("部分任务的接续数据尚未读取。");
    expect(screen.queryByText("没有符合当前筛选的任务。")).toBeNull();
  });

  it("传入 searchSlot 与 headingLabel 时搜索框落在清单卡内且任务按钮可访问名不变", () => {
    render(<AgentConsoleTasks tasks={[first, second]} handoffs={{}} selectedTaskId="t1"
      onSelectTask={vi.fn()} onManage={vi.fn()} headingLabel="关联任务"
      searchSlot={<input type="search" aria-label="搜索协作任务" />} />);
    const card = screen.getByRole("region", { name: "关联任务清单" });
    expect(screen.getByRole("heading", { name: /关联任务.*2 项/ })).toBeTruthy();
    expect(card.contains(screen.getByRole("searchbox", { name: "搜索协作任务" }))).toBe(true);
    expect(within(card).getByRole("button", { name: "任务一" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(card).getByRole("button", { name: "任务二" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("combobox", { name: "协作任务筛选" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "管理任务关联" })).toBeTruthy();
  });
});
