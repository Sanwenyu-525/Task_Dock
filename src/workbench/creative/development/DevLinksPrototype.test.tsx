/**
 * @vitest-environment jsdom
 */
//! 开发「任务关联」原型布局：三指标卡 + 来源卡 + 共享搜索工具栏 + 双卡并排容器，
//! 并守护非 development 分支不进入开发原型 DOM。

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import ProjectTaskLinksPanel from "../../ProjectTaskLinksPanel";
import type {
  ProjectTaskLinksPanelProps,
  ProjectTaskSourceRow,
} from "../../ProjectTaskLinksPanel";
import type { TaskPickerState } from "../../../workspace/useWorkspaceProjectContext";
import type { Task, WorkspaceTaskLink } from "../../../lib/contracts/models";

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

function task(id: string, title: string, status: Task["status"] = "pending"): Task {
  return {
    id,
    title,
    description: "",
    priority: 2,
    status,
    category: "",
    tags: [],
    due_at: null,
    remind_at: null,
    advance_minutes: 0,
    recurrence: null,
    created_at: "2026-12-18T10:20:00+00:00",
    updated_at: "2026-12-18T11:05:00+00:00",
    completed_at: null,
    linked_agents: 0,
  };
}

function link(taskId: string, title: string, status: string): WorkspaceTaskLink {
  return {
    projectId: "p-dev",
    taskId,
    title,
    status,
    priority: 1,
    dueAt: null,
    createdAt: "2026-12-18T10:20:00+00:00",
  };
}

function makePicker(overrides: Partial<TaskPickerState> = {}): TaskPickerState {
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

function devProps(overrides: Partial<ProjectTaskLinksPanelProps> = {}): ProjectTaskLinksPanelProps {
  const sources: ProjectTaskSourceRow[] = [
    {
      taskId: "t1",
      title: "重构工作台拖拽排序的落盘逻辑",
      status: "pending",
      priority: 1,
      dueAt: "2026-12-25T00:00:00+00:00",
      linkOrigins: ["plan"],
      planPhaseId: "ph1",
      planPhaseCurrent: true,
    },
    {
      taskId: "t2",
      title: "修复资源面板在高 DPI 下的错位",
      status: "completed",
      priority: 2,
      dueAt: null,
      linkOrigins: ["workspace_link"],
      planPhaseId: null,
      planPhaseCurrent: false,
    },
    {
      taskId: "t3",
      title: "调度器相位台账回归验证",
      status: "pending",
      priority: 1,
      dueAt: null,
      linkOrigins: ["plan", "manual"],
      planPhaseId: "ph1",
      planPhaseCurrent: true,
    },
    {
      taskId: "t4",
      title: "统一详情宿主支持 Esc 返回",
      status: "pending",
      priority: 3,
      dueAt: null,
      linkOrigins: ["workspace_link", "manual"],
      planPhaseId: null,
      planPhaseCurrent: false,
    },
  ];
  return {
    links: [
      link("t1", "重构工作台拖拽排序的落盘逻辑", "pending"),
      link("t2", "修复资源面板在高 DPI 下的错位", "completed"),
    ],
    projectKind: "development",
    workspaceProjectId: "p-dev",
    sourceTasks: sources,
    sourceStatus: "ready",
    picker: makePicker({
      tasks: [
        task("t4", "统一详情宿主支持 Esc 返回"),
        task("t5", "构建台账 0.5 打包验收"),
      ],
    }),
    status: "ready",
    archived: false,
    subjectLabel: "开发事项",
    onAddLink: vi.fn(async () => undefined),
    onRemoveLink: vi.fn(async () => undefined),
    onRetry: vi.fn(),
    ...overrides,
  };
}

describe("DevLinksPrototype 任务关联开发分支", () => {
  it("按原型顺序渲染三指标卡、来源卡、共享搜索栏与并排双卡，行与动作真实可用", async () => {
    const onAddLink = vi.fn(async () => undefined);
    const onRemoveLink = vi.fn(async () => undefined);
    const onRetry = vi.fn();
    const setQuery = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...devProps({
          picker: makePicker({
            tasks: [task("t4", "统一详情宿主支持 Esc 返回"), task("t5", "构建台账 0.5 打包验收")],
            setQuery,
          }),
          onAddLink,
          onRemoveLink,
          onRetry,
        })}
      />,
    );

    const root = screen.getByRole("region", { name: "任务关联" });
    expect(root.classList.contains("ws-links-page")).toBe(true);
    expect(root.classList.contains("ws-links-dev-proto")).toBe(true);

    const kpis = screen.getByRole("group", { name: "任务关联统计" });
    expect(kpis.querySelectorAll(".d1-stat")).toHaveLength(3);
    expect(within(kpis).getByText("已关联任务")).toBeTruthy();
    expect(within(kpis).getByText("可关联任务")).toBeTruthy();
    expect(within(kpis).getByText("来源分布")).toBeTruthy();
    expect(within(kpis).getByText("类来源")).toBeTruthy();
    expect(within(kpis).getByText("计划 2 · 工作空间 2 · 研发证据 2")).toBeTruthy();

    const sourceCard = screen.getByLabelText("项目任务来源");
    const sourceTable = screen.getByRole("list", { name: "统一项目任务来源列表" });
    expect(sourceCard.contains(sourceTable)).toBe(true);
    expect(within(sourceTable).getAllByRole("listitem")).toHaveLength(4);

    const search = screen.getByLabelText("搜索任务");
    expect(search.getAttribute("placeholder")).toBe("搜索任务标题、ID 或来源");
    const grid = root.querySelector(".ws-links-dev-grid") as HTMLElement;
    expect(grid).toBeTruthy();
    expect(grid.classList.contains("ws-links-grid")).toBe(true);
    expect(grid.contains(search)).toBe(false);
    // DOM 顺序：来源卡 → 共享搜索栏 → 双卡网格
    expect(sourceCard.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(search.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(kpis.compareDocumentPosition(sourceCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const linkedCard = screen.getByTestId("links-stat-linked");
    const availableCard = screen.getByTestId("links-stat-available");
    expect(linkedCard.parentElement).toBe(grid);
    expect(availableCard.parentElement).toBe(grid);

    const linkedList = within(linkedCard).getByRole("list", { name: "已关联任务列表" });
    const availableList = within(availableCard).getByRole("list", { name: "可关联任务列表" });
    expect(within(linkedList).getAllByRole("listitem")).toHaveLength(2);
    expect(within(availableList).getAllByRole("listitem")).toHaveLength(2);
    expect(within(linkedList).getByText("重构工作台拖拽排序的落盘逻辑")).toBeTruthy();
    expect(within(linkedList).getAllByText(/^关联于 /)).toHaveLength(2);
    expect(within(availableList).getByText("统一详情宿主支持 Esc 返回")).toBeTruthy();
    expect(within(linkedCard).queryByRole("button", { name: /进行中/ })).toBeNull();
    expect(within(availableCard).queryByRole("button", { name: /进行中/ })).toBeNull();

    // 查找任务按钮聚焦共享搜索框
    fireEvent.click(screen.getByRole("button", { name: "查找任务" }));
    expect(document.activeElement).toBe(search);

    // 共享搜索同时驱动本地已关联过滤与 picker.setQuery
    fireEvent.change(search, { target: { value: "修复资源" } });
    expect(setQuery).toHaveBeenCalledWith("修复资源");
    expect(within(linkedList).queryByText("重构工作台拖拽排序的落盘逻辑")).toBeNull();
    expect(within(linkedList).getByText("修复资源面板在高 DPI 下的错位")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(setQuery).toHaveBeenLastCalledWith("");
    expect(within(linkedList).getAllByRole("listitem")).toHaveLength(2);

    // 关联动作直接触发父级接口
    fireEvent.click(within(availableList).getAllByRole("button", { name: "关联" })[0]);
    expect(onAddLink).toHaveBeenCalledWith("t4");

    // 解除关联保留二次确认且弹窗只挂载一次
    fireEvent.click(within(linkedList).getAllByRole("button", { name: "解除关联" })[0]);
    const dialog = await screen.findByRole("dialog");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(dialog).getByText("解除任务关联？")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "解除关联" }));
    expect(onRemoveLink).toHaveBeenCalledWith("t1");

    // 共享工具栏刷新按钮唯一并同时刷新两侧
    const refreshButtons = screen.getAllByRole("button", { name: "刷新" });
    expect(refreshButtons).toHaveLength(1);
    fireEvent.click(refreshButtons[0]);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("非 development 且未传 projectKind 时保持原 .ws-links-page 分支，不渲染开发指标卡组", () => {
    render(
      <ProjectTaskLinksPanel
        links={[link("n1", "第一章正文", "pending")]}
        picker={makePicker({ tasks: [task("n2", "第二章大纲")] })}
        status="ready"
        archived={false}
        subjectLabel="写作"
        onAddLink={vi.fn()}
        onRemoveLink={vi.fn()}
      />,
    );

    const root = screen.getByRole("region", { name: "任务关联" });
    expect(root.classList.contains("ws-links-page")).toBe(true);
    expect(root.classList.contains("ws-links-dev-proto")).toBe(false);
    expect(screen.queryByRole("group", { name: "任务关联统计" })).toBeNull();
    expect(screen.queryByLabelText("项目任务来源")).toBeNull();
    expect(screen.queryByLabelText("搜索任务")).toBeNull();
    expect(root.querySelector(".ws-links-dev-grid")).toBeNull();
    expect(screen.getByLabelText("搜索已关联任务")).toBeTruthy();
    expect(screen.getByLabelText("搜索可关联任务")).toBeTruthy();
  });
});
