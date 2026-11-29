/**
 * @vitest-environment jsdom
 */
//! 任务关联页的读取失败态：失败不能渲染成「还没有关联任务」或 0 计数，
//! 失败态提供重试；可关联任务选择器的既有错误提示保持不变。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ProjectTaskLinksPanel from "./ProjectTaskLinksPanel";
import type { ProjectTaskLinksPanelProps } from "./ProjectTaskLinksPanel";
import type { TaskPickerState } from "../workspace/useWorkspaceProjectContext";

const picker: TaskPickerState = {
  tasks: [],
  loading: false,
  error: null,
  query: "",
  setQuery: () => undefined,
  status: "all",
  setStatus: () => undefined,
  limit: 40,
  canLoadMore: false,
  atWindowLimit: false,
  loadMore: () => undefined,
  reload: () => undefined,
};

function props(overrides: Partial<ProjectTaskLinksPanelProps> = {}): ProjectTaskLinksPanelProps {
  return {
    links: [],
    picker,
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

afterEach(cleanup);

describe("ProjectTaskLinksPanel 读取失败态", () => {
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
    expect(screen.queryByText(/还没有关联任务/)).toBeNull();
    expect(document.querySelector(".ws-links-stat-copy strong")?.textContent).toBe("—");
    // 状态筛选的计数也不是 0（两组筛选按钮都显示 —）。
    const allSegments = screen.getAllByRole("button", { name: /全部/ });
    expect(allSegments.some((button) => button.textContent?.includes("—"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("真实空数据仍显示空态与 0 计数", () => {
    render(<ProjectTaskLinksPanel {...props()} />);

    expect(screen.getByText(/还没有关联任务/)).toBeTruthy();
    expect(document.querySelector(".ws-links-stat-copy strong")?.textContent).toBe("0");
    expect(screen.queryByTestId("workspace-links-error")).toBeNull();
  });

  it("加载中显示加载提示，不提前显示未关联", () => {
    render(<ProjectTaskLinksPanel {...props({ status: "loading" })} />);

    expect(screen.getByText(/正在加载已关联任务/)).toBeTruthy();
    expect(screen.queryByText(/还没有关联任务/)).toBeNull();
  });
});
