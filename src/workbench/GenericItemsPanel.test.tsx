/**
 * @vitest-environment jsdom
 */
//! 通用事项页的读取失败态：失败不能渲染成「还没有事项 / 共 0 项」，
//! 重试入口回到父级项目上下文；有缓存数据时刷新失败仍保留列表。

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import GenericItemsPanel from "./GenericItemsPanel";
import type { GenericItemsPanelProps } from "./GenericItemsPanel";
import type { WorkspaceItem } from "../lib/contracts/models";

const item: WorkspaceItem = {
  id: "i1",
  projectId: "p1",
  parentId: null,
  title: "补全第二章",
  stage: "章节",
  status: "todo",
  sortOrder: 0,
  metadataJson: "{}",
  createdAt: "2026-11-20T08:00:00+00:00",
  updatedAt: "2026-11-20T08:00:00+00:00",
};

function props(overrides: Partial<GenericItemsPanelProps> = {}): GenericItemsPanelProps {
  return {
    items: [],
    status: "ready",
    error: null,
    archived: false,
    kind: "development",
    itemsNoun: "开发事项",
    stageHint: "阶段（如 api / ui）",
    emptyHint: "还没有开发事项。",
    onAddItem: vi.fn(async () => "ok" as const),
    onCycleItemStatus: vi.fn(async () => undefined),
    onRemoveItem: vi.fn(async () => undefined),
    onOpenOverview: vi.fn(),
    onRetry: vi.fn(),
    novelStats: null,
    novelStatsLoading: false,
    novelStatsError: null,
    onRetryNovelStats: vi.fn(),
    ...overrides,
  };
}

afterEach(cleanup);

describe("GenericItemsPanel 读取失败态", () => {
  it("读取失败且无数据：显示错误与重试，不显示空态或 0 计数", () => {
    const onRetry = vi.fn();
    render(<GenericItemsPanel {...props({ status: "error", error: "db unavailable", onRetry })} />);

    expect(screen.getByTestId("workspace-items-error")).toBeTruthy();
    expect(screen.getByText("开发事项读取失败")).toBeTruthy();
    expect(screen.getAllByText("db unavailable").length).toBeGreaterThan(0);
    expect(screen.getAllByText("读取失败").length).toBeGreaterThan(0);
    expect(screen.queryByText("共 0 项")).toBeNull();
    expect(screen.queryByText("还没有开发事项。")).toBeNull();
    // 右栏也不把失败渲染成 0 阶段 / 没有待推进事项。
    expect(screen.getByText("阶段统计暂不可用")).toBeTruthy();
    expect(screen.queryByText("还没有阶段数据。")).toBeNull();
    expect(screen.queryByText("没有待推进事项。")).toBeNull();

    fireEvent.click(
      screen.getAllByRole("button", { name: /重试/ }).find((button) =>
        button.closest("[data-testid='workspace-items-error']"),
      ) as HTMLButtonElement,
    );
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("真实空数据仍显示完整空态与 0 计数，主操作聚焦标题输入", () => {
    render(<GenericItemsPanel {...props()} />);

    expect(screen.getByText("还没有开发事项。")).toBeTruthy();
    expect(screen.getByTestId("workspace-items-empty")).toBeTruthy();
    expect(screen.getByText("共 0 项")).toBeTruthy();
    expect(screen.queryByTestId("workspace-items-error")).toBeNull();

    const input = screen.getByLabelText("开发事项标题") as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: /添加第一条/ }));
    expect(document.activeElement).toBe(input);
  });

  it("状态芯片单击即触发切换回调，不复制系统任务数据", () => {
    const onCycleItemStatus = vi.fn(async () => undefined);
    render(<GenericItemsPanel {...props({ items: [item], onCycleItemStatus })} />);

    fireEvent.click(screen.getByRole("button", { name: "切换「补全第二章」状态" }));
    expect(onCycleItemStatus).toHaveBeenCalledWith(item);
  });

  it("筛选无结果时给出清除入口，清除后恢复真实列表", () => {
    render(<GenericItemsPanel {...props({ items: [item] })} />);
    const board = screen.getByLabelText("开发事项清单");

    fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value: "不存在的标题" } });
    expect(screen.getByTestId("workspace-items-no-results")).toBeTruthy();
    expect(within(board).queryByText("补全第二章")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.queryByTestId("workspace-items-no-results")).toBeNull();
    expect(within(board).getByText("补全第二章")).toBeTruthy();
  });

  it("刷新失败但保留缓存数据时继续展示列表，不翻成空态", () => {
    render(
      <GenericItemsPanel
        {...props({ items: [item], status: "error", error: "refresh failed" })}
      />,
    );

    expect(screen.getAllByText("补全第二章").length).toBeGreaterThan(0);
    expect(screen.getByText("共 1 项")).toBeTruthy();
    expect(screen.queryByTestId("workspace-items-error")).toBeNull();
    expect(screen.queryByText("还没有开发事项。")).toBeNull();
  });

  it("加载中显示加载提示，不提前显示空态", () => {
    render(<GenericItemsPanel {...props({ status: "loading" })} />);

    expect(screen.getByText("正在加载事项…")).toBeTruthy();
    expect(screen.queryByText("还没有开发事项。")).toBeNull();
  });
});
