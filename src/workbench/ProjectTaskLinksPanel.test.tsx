/**
 * @vitest-environment jsdom
 */
//! 任务关联页：读取失败不伪装成 0 / 空态；已关联与可关联各自独立空态；
//! 关联 / 解除关联给出在途反馈；筛选无结果有清除入口。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ProjectTaskLinksPanel from "./ProjectTaskLinksPanel";
import type { ProjectTaskLinksPanelProps } from "./ProjectTaskLinksPanel";
import type { TaskPickerState } from "../workspace/useWorkspaceProjectContext";
import type { Task, WorkspaceTaskLink } from "../lib/contracts/models";

const task: Task = {
  id: "t1",
  title: "整理第二卷大纲",
  description: "",
  priority: 2,
  status: "pending",
  category: "",
  tags: [],
  due_at: null,
  remind_at: null,
  advance_minutes: 0,
  recurrence: null,
  created_at: "2026-11-20T08:00:00+00:00",
  updated_at: "2026-11-20T08:00:00+00:00",
  completed_at: null,
  linked_agents: 0,
};

const link: WorkspaceTaskLink = {
  projectId: "p1",
  taskId: "t1",
  title: "整理第二卷大纲",
  status: "pending",
  priority: 2,
  dueAt: null,
  createdAt: "2026-11-20T08:00:00+00:00",
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function picker(overrides: Partial<TaskPickerState> = {}): TaskPickerState {
  return {
    tasks: [],
    loading: false,
    error: null,
    query: "",
    setQuery: vi.fn(),
    status: "all",
    setStatus: vi.fn(),
    limit: 40,
    canLoadMore: false,
    atWindowLimit: false,
    loadMore: vi.fn(),
    reload: vi.fn(),
    ...overrides,
  };
}

function props(overrides: Partial<ProjectTaskLinksPanelProps> = {}): ProjectTaskLinksPanelProps {
  return {
    links: [],
    picker: picker(),
    status: "ready",
    error: null,
    archived: false,
    subjectLabel: "开发事项",
    onAddLink: vi.fn(),
    onRemoveLink: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

function statValue(testId: string): string {
  return (
    screen.getByTestId(testId).querySelector(".ui-data-card__value")?.textContent ?? ""
  ).replace(/\s+/g, "");
}

afterEach(cleanup);

describe("ProjectTaskLinksPanel", () => {
  it("读取失败且无数据：显示错误与重试，计数显示「—」而不是 0", () => {
    const onRetry = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({ status: "error", error: "db unavailable", onRetry })}
      />,
    );

    expect(screen.getByTestId("workspace-links-error")).toBeTruthy();
    expect(screen.getAllByText("已关联任务读取失败").length).toBeGreaterThan(0);
    expect(screen.getByText("db unavailable")).toBeTruthy();
    expect(screen.queryByTestId("workspace-links-empty")).toBeNull();
    expect(statValue("links-stat-linked")).toBe("—");
    // 状态筛选的计数也不是 0。
    const allSegments = screen.getAllByRole("button", { name: /全部/ });
    expect(allSegments.some((button) => button.textContent?.includes("—"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("真实空数据：已关联与可关联各自显示独立空态，不误报错误", () => {
    render(<ProjectTaskLinksPanel {...props()} />);

    expect(screen.getByTestId("workspace-links-empty")).toBeTruthy();
    expect(screen.getByText("还没有关联任务")).toBeTruthy();
    expect(screen.getByTestId("workspace-picker-empty")).toBeTruthy();
    expect(screen.getByText(/请先到任务页创建任务/)).toBeTruthy();
    expect(statValue("links-stat-linked")).toBe("0");
    expect(screen.queryByTestId("workspace-links-error")).toBeNull();
  });

  it("加载中显示加载提示，不提前显示未关联", () => {
    render(<ProjectTaskLinksPanel {...props({ status: "loading" })} />);

    expect(screen.getByText("正在加载已关联任务…")).toBeTruthy();
    expect(screen.queryByTestId("workspace-links-empty")).toBeNull();
  });

  it("已关联为空但存在可关联任务时，只显示已关联空态且可发起关联", () => {
    const onAddLink = vi.fn(async () => undefined);
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ tasks: [task] }), onAddLink })}
      />,
    );

    expect(screen.getByTestId("workspace-links-empty")).toBeTruthy();
    expect(screen.queryByTestId("workspace-picker-empty")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关联" }));
    expect(onAddLink).toHaveBeenCalledWith("t1");
  });

  it("关联在途时按钮与状态区给出明确反馈，完成后恢复", async () => {
    const pending = deferred();
    const onAddLink = vi.fn(() => pending.promise);
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ tasks: [task] }), onAddLink })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "关联" }));
    expect(screen.getByRole("button", { name: /关联中…/ })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("正在关联「整理第二卷大纲」…");

    pending.resolve();
    await waitFor(() => expect(screen.getByRole("button", { name: "关联" })).toBeTruthy());
    expect(screen.queryByText(/正在关联/)).toBeNull();
  });

  it("解除关联在途时显示反馈，并保留任务系统给的状态文案", async () => {
    const pending = deferred();
    const onRemoveLink = vi.fn(() => pending.promise);
    render(
      <ProjectTaskLinksPanel
        {...props({ links: [link], onRemoveLink })}
      />,
    );

    // 状态来自任务系统，本页不改写。
    expect(
      within(screen.getByLabelText("已关联任务")).getAllByText("待办").length,
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "解除关联" }));
    expect(screen.getByRole("button", { name: /解除中…/ })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("正在解除关联「整理第二卷大纲」…");

    pending.resolve();
    await waitFor(() => expect(screen.getByRole("button", { name: "解除关联" })).toBeTruthy());
  });

  it("刷新失败但保留缓存时继续展示已关联任务，并提示显示的是上次数据", () => {
    const onRetry = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({ links: [link], status: "error", error: "refresh failed", onRetry })}
      />,
    );

    expect(screen.getByText("整理第二卷大纲")).toBeTruthy();
    expect(screen.getByText("更新失败，正在显示上次数据")).toBeTruthy();
    expect(screen.queryByTestId("workspace-links-error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("已关联任务筛选无结果时提供清除入口", () => {
    render(<ProjectTaskLinksPanel {...props({ links: [link] })} />);

    fireEvent.change(screen.getByLabelText("搜索已关联任务"), {
      target: { value: "不存在的任务" },
    });
    expect(screen.getByTestId("workspace-links-no-results")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.queryByTestId("workspace-links-no-results")).toBeNull();
    expect(screen.getByText("整理第二卷大纲")).toBeTruthy();
  });

  it("可关联任务搜索无结果时提供清除入口，而不是「没有任务」", () => {
    const setQuery = vi.fn();
    const setStatus = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ query: "abc", setQuery, setStatus }) })}
      />,
    );

    expect(screen.getByTestId("workspace-picker-no-results")).toBeTruthy();
    expect(screen.queryByTestId("workspace-picker-empty")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(setQuery).toHaveBeenCalledWith("");
    expect(setStatus).toHaveBeenCalledWith("all");
  });
});
