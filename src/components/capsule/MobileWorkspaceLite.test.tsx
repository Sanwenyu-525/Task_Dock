/**
 * @vitest-environment jsdom
 */
//! 工作空间面板（胶囊内）的真实性约束：
//! 1. 摘要计数（任务/阶段/能力缺口）与项目列表都来自后端桥，不自己编；
//! 2. 读取失败是「失败态 + 重试」，不是「还没有项目」；
//! 3. 项目行主体进速览，行尾按钮才用 `openProjectWorkspaceWindow({ projectId })` 开窗，
//!    后端回执没打开时如实提示，不假装成功。
//!
//! 手机互传面板已从「只读摘要」升级为可操作面板，行为测试迁到 `MobileLite.test.tsx`。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const projectHubListProjects = vi.fn();
const projectHubGetProject = vi.fn();
const projectHubDeliverableTransition = vi.fn();
const workspaceItemList = vi.fn();
const workspaceItemSave = vi.fn();
const collabIssueList = vi.fn();
const collabEvidenceList = vi.fn();
const openProjectWorkspaceWindow = vi.fn();
const openWorkbench = vi.fn();

vi.mock("../../lib/bridge", () => ({
  projectHubListProjects: () => projectHubListProjects(),
  projectHubGetProject: (projectId: string) => projectHubGetProject(projectId),
  projectHubDeliverableTransition: (...args: unknown[]) =>
    projectHubDeliverableTransition(...args),
  workspaceItemList: (projectId: string) => workspaceItemList(projectId),
  workspaceItemSave: (input: unknown) => workspaceItemSave(input),
  openProjectWorkspaceWindow: (input?: { projectId?: string | null }) =>
    openProjectWorkspaceWindow(input),
}));
vi.mock("../../lib/collab", () => ({
  collabIssueList: (...args: unknown[]) => collabIssueList(...args),
  collabEvidenceList: (...args: unknown[]) => collabEvidenceList(...args),
}));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...a: unknown[]) => openWorkbench(...a),
}));

import WorkspaceLite from "./WorkspaceLite";

const PROJECTS = [
  {
    id: "p1",
    name: "群生纪",
    kind: "novel",
    status: "active",
    description: "长篇小说",
    goal: "",
    targetDate: null,
    activePlanId: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-12-10T00:00:00Z",
    revision: 1,
  },
  {
    id: "p2",
    name: "Everrealm",
    kind: "game",
    status: "active",
    description: "游戏",
    goal: "",
    targetDate: null,
    activePlanId: null,
    createdAt: "2026-11-02T00:00:00Z",
    updatedAt: "2026-12-13T00:00:00Z",
    revision: 1,
    phaseCount: 2,
    taskCount: 10,
    completedTaskCount: 3,
    capabilityCount: 4,
    capabilityGapCount: 1,
    deliverableCount: 1,
  },
];

const SNAPSHOT = {
  project: PROJECTS[1],
  planId: "plan-p2",
  goals: [],
  phases: [],
  milestones: [],
  features: [],
  capabilities: [],
  tasks: [],
  deliverables: [],
  events: [],
  risks: [],
};

beforeEach(() => {
  cleanup();
  projectHubListProjects.mockReset().mockResolvedValue(PROJECTS);
  projectHubGetProject.mockReset().mockResolvedValue(SNAPSHOT);
  projectHubDeliverableTransition.mockReset().mockResolvedValue({});
  workspaceItemList.mockReset().mockResolvedValue({ items: [] });
  workspaceItemSave.mockReset().mockResolvedValue({ item: {} });
  collabIssueList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
  collabEvidenceList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  openProjectWorkspaceWindow.mockReset().mockResolvedValue({ opened: true, projectId: "p1", requestId: 1 });
  openWorkbench.mockReset().mockResolvedValue({ ok: true, status: "succeeded", error: null });
});

describe("WorkspaceLite（胶囊内的工作空间面板）", () => {
  it("按更新时间倒序列出项目：行主体进项目速览，行尾按钮才开窗", async () => {
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    const rows = screen
      .getAllByRole("button")
      .filter((b) => /的项目速览$/.test(b.getAttribute("aria-label") ?? ""));
    expect(rows.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Everrealm"),
      expect.stringContaining("群生纪"),
    ]);

    // 点行主体：进速览（读快照），不把用户甩到另一个窗口
    await act(async () => {
      fireEvent.click(rows[1]);
    });
    expect(projectHubGetProject).toHaveBeenCalledWith("p1");
    expect(openProjectWorkspaceWindow).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "返回项目列表" })).toBeTruthy(),
    );

    // 行尾按钮保留原来的快路径：直接开这个项目的工作空间窗口
    cleanup();
    openProjectWorkspaceWindow.mockClear();
    projectHubGetProject.mockClear();
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("群生纪")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开「群生纪」的工作空间窗口" }));
    });
    expect(openProjectWorkspaceWindow).toHaveBeenCalledWith({ projectId: "p1" });
    expect(projectHubGetProject).not.toHaveBeenCalled();
  });

  it("后端回执没打开时如实提示", async () => {
    openProjectWorkspaceWindow.mockResolvedValueOnce({ opened: false, projectId: "p2", requestId: 2 });
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开「Everrealm」的工作空间窗口" }));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("工作空间窗口没有打开"));
  });

  it("读取失败显示失败态与重试，不伪装成「还没有项目」", async () => {
    projectHubListProjects.mockRejectedValueOnce(new Error("boom"));
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("项目列表读取失败")).toBeTruthy());
    expect(screen.queryByText("还没有项目")).toBeNull();
  });
});

describe("WorkspaceLite 摘要与新建项目入口", () => {
  it("摘要只展示真实任务/阶段/能力缺口计数，不出现百分比或当前阶段", async () => {
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    expect(screen.getByText("任务 3/10 · 阶段 2 · 能力缺口 1")).toBeTruthy();
    // p1 没有任务/阶段字段 → 回落原有「类型 · 日期」，不写假 0
    expect(screen.getByText("novel · 2026-12-10")).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
    expect(screen.queryByText(/当前阶段/)).toBeNull();
  });

  it("刷新失败保留旧项目行并顶部提示过期，不再同时显示错误空态", async () => {
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    projectHubListProjects.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "刷新项目列表" }));
    });
    expect(await screen.findByText("刷新失败，显示的是上次结果")).toBeTruthy();
    expect(screen.getByText("Everrealm")).toBeTruthy();
    expect(screen.queryByText("项目列表读取失败")).toBeNull();
  });

  it("新建项目入口只发 workspace + new-project 导航意图，不调项目创建接口", async () => {
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    });
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "workspace", sub: "new-project" });
    expect(projectHubListProjects).toHaveBeenCalledTimes(1);
  });

  it("空列表：空态主操作与页头都提供新建项目入口", async () => {
    projectHubListProjects.mockResolvedValueOnce([]);
    render(<WorkspaceLite />);
    await screen.findByText("还没有项目");
    const buttons = screen.getAllByRole("button", { name: "新建项目" });
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      fireEvent.click(buttons[buttons.length - 1]);
    });
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "workspace", sub: "new-project" });
  });

  it("导航失败如实提示，不宣称已打开新建框", async () => {
    openWorkbench.mockResolvedValueOnce({ ok: false, status: "failed", error: "草稿未保存" });
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("草稿未保存"));
  });
});
