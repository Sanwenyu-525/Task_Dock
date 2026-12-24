/**
 * @vitest-environment jsdom
 */
//! 工作空间面板 · 项目速览的「真实数据」用例：
//! 1. 目标/说明、任务清单、事项清单（`workspace_item_list`）逐条来自真实 IPC，不编数据；
//! 2. 任务勾选走 `useTasksStore.toggle`，成功后重读快照、失败如实回报；
//! 3. 风险、目标、功能、里程碑、能力缺口只按真实字段呈现；
//! 4. 事项读取失败如实提示；真的没有任何数据（且只有创建事件）才显示空态。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const projectHubListProjects = vi.fn();
const projectHubGetProject = vi.fn();
const projectHubDeliverableTransition = vi.fn();
const workspaceItemList = vi.fn();
const workspaceItemSave = vi.fn();
const collabIssueList = vi.fn();
const collabEvidenceList = vi.fn();
const toggleTask = vi.fn();
const listTasks = vi.fn();
const taskStats = vi.fn();
const openProjectWorkspaceWindow = vi.fn();
const openWorkbench = vi.fn();

vi.mock("../../lib/bridge", () => ({
  projectHubListProjects: () => projectHubListProjects(),
  projectHubGetProject: (projectId: string) => projectHubGetProject(projectId),
  projectHubDeliverableTransition: (...args: unknown[]) =>
    projectHubDeliverableTransition(...args),
  workspaceItemList: (projectId: string) => workspaceItemList(projectId),
  workspaceItemSave: (input: unknown) => workspaceItemSave(input),
  toggleTask: (id: string) => toggleTask(id),
  listTasks: (...args: unknown[]) => listTasks(...args),
  taskStats: () => taskStats(),
  openProjectWorkspaceWindow: (input?: { projectId?: string | null }) =>
    openProjectWorkspaceWindow(input),
}));
vi.mock("../../lib/collab", () => ({
  collabIssueList: (...args: unknown[]) => collabIssueList(...args),
  collabEvidenceList: (...args: unknown[]) => collabEvidenceList(...args),
}));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...args: unknown[]) => openWorkbench(...args),
}));

import WorkspaceLite from "./WorkspaceLite";
import { useTasksStore } from "../../store/useTasksStore";
import { ITEMS, PROJECT, makeSnapshot } from "./WorkspaceLite.fixtures";

const PENDING_TASK = {
  id: "tk1",
  title: "开发工作空间：构建追溯数据链路",
  status: "pending",
  priority: 1,
  dueAt: null,
  completedAt: null,
  phaseId: null,
  milestoneId: null,
};

const DONE_TASK = {
  id: "tk2",
  title: "开发工作空间：Git 风险探测留痕",
  status: "completed",
  priority: 2,
  dueAt: null,
  completedAt: "2026-12-03T00:00:00Z",
  phaseId: null,
  milestoneId: null,
};

async function openDetail() {
  render(<WorkspaceLite />);
  await waitFor(() => expect(screen.getByText("taskdock")).toBeTruthy());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "查看「taskdock」的项目速览" }));
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "返回项目列表" })).toBeTruthy());
}

beforeEach(() => {
  cleanup();
  projectHubListProjects.mockReset().mockResolvedValue([PROJECT]);
  projectHubGetProject.mockReset().mockResolvedValue(makeSnapshot());
  projectHubDeliverableTransition.mockReset().mockResolvedValue({});
  workspaceItemList.mockReset().mockResolvedValue({ items: [] });
  workspaceItemSave.mockReset().mockResolvedValue({ item: {} });
  collabIssueList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
  collabEvidenceList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  toggleTask.mockReset().mockResolvedValue({ ...PENDING_TASK, status: "completed" });
  listTasks.mockReset().mockResolvedValue([]);
  taskStats.mockReset().mockResolvedValue(null);
  openProjectWorkspaceWindow.mockReset().mockResolvedValue({ opened: true, projectId: "p1", requestId: 1 });
  openWorkbench.mockReset().mockResolvedValue({ ok: true, status: "succeeded", error: null });
  useTasksStore.setState({ tasks: [], stats: null, statsError: null, lite: null });
});

describe("WorkspaceLite · 速览的真实数据", () => {
  it("展示真实目标/说明、任务清单与事项清单（来自 IPC，不编数据）", async () => {
    projectHubGetProject.mockResolvedValue(
      makeSnapshot({
        project: {
          ...PROJECT,
          goal: "跑通开发工作空间的主要面板验收路径。",
          description: "用于验证开发工作空间的 Git 风险与事项联动。",
          targetDate: "2026-12-20",
          taskCount: 2,
          completedTaskCount: 1,
          deliverableCount: 0,
        },
        deliverables: [],
        tasks: [PENDING_TASK, DONE_TASK],
      }),
    );
    workspaceItemList.mockResolvedValue({ items: ITEMS });

    await openDetail();

    const about = screen.getByRole("region", { name: "项目目标与说明" });
    expect(within(about).getByText("跑通开发工作空间的主要面板验收路径。")).toBeTruthy();
    expect(within(about).getByText("用于验证开发工作空间的 Git 风险与事项联动。")).toBeTruthy();
    expect(within(about).getByText("目标日 12-20")).toBeTruthy();

    // 任务进度 1 / 2 来自快照计数；任务清单逐条来自快照 tasks
    expect(screen.getByText("1 / 2")).toBeTruthy();
    const tasks = screen.getByRole("region", { name: "任务" });
    expect(within(tasks).getByText("开发工作空间：构建追溯数据链路")).toBeTruthy();
    expect(within(tasks).getByText("开发工作空间：Git 风险探测留痕")).toBeTruthy();
    expect(
      within(tasks).getByRole("button", { name: "完成「开发工作空间：构建追溯数据链路」" }),
    ).toBeTruthy();
    expect(
      within(tasks).getByRole("button", { name: "将「开发工作空间：Git 风险探测留痕」恢复为待办" }),
    ).toBeTruthy();

    // 事项进度 1 / 3 与清单来自 workspace_item_list（受阻 → 进行中 → 待办 → 已完成）
    const items = screen.getByRole("region", { name: "事项" });
    expect(within(items).getByText("接入构建追溯台账")).toBeTruthy();
    expect(within(items).getByText("交接包模板校对")).toBeTruthy();
    expect(within(items).getByText("Git 风险探测留痕")).toBeTruthy();
    expect(within(items).getAllByText("进行中")).toHaveLength(1);
    expect(within(items).getAllByText("已完成")).toHaveLength(1);
    expect(within(items).getAllByText("待办")).toHaveLength(1);
    const itemBar = screen.getByRole("progressbar", { name: "事项进度" });
    expect(itemBar.getAttribute("aria-valuenow")).toBe("1");
    expect(itemBar.getAttribute("aria-valuemax")).toBe("3");
    expect(workspaceItemList).toHaveBeenCalledWith("p1");
  });

  it("核心分区固定显示空态与新建入口，扩展分区无数据不渲染", async () => {
    projectHubGetProject.mockResolvedValue(
      makeSnapshot({
        tasks: [],
        phases: [],
        milestones: [],
        deliverables: [],
        goals: [],
        features: [],
        capabilities: [],
        risks: [],
        events: [],
      }),
    );
    workspaceItemList.mockResolvedValue({ items: [] });
    await openDetail();

    const tasks = screen.getByRole("region", { name: "任务" });
    expect(within(tasks).getByText("还没有任务")).toBeTruthy();
    expect(within(tasks).getByRole("button", { name: "新建任务" })).toBeTruthy();
    expect(within(tasks).getByText("0")).toBeTruthy();

    const items = screen.getByRole("region", { name: "事项" });
    expect(within(items).getByText("还没有事项")).toBeTruthy();
    expect(within(items).getByRole("button", { name: "新建事项" })).toBeTruthy();

    const events = screen.getByRole("region", { name: "最近动态" });
    expect(within(events).getByText("还没有项目动态")).toBeTruthy();

    // 扩展分区无数据时整段隐藏，不铺空占位
    expect(screen.queryByRole("region", { name: "阶段进度" })).toBeNull();
    expect(screen.queryByRole("region", { name: "目标" })).toBeNull();
    expect(screen.queryByRole("region", { name: "交付物" })).toBeNull();
  });

  it("任务勾选：走 store.toggle 完成任务，成功后重读快照并提示", async () => {
    projectHubGetProject.mockResolvedValue(makeSnapshot({ tasks: [PENDING_TASK] }));
    await openDetail();
    projectHubGetProject.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "完成「开发工作空间：构建追溯数据链路」" }));
    });
    expect(toggleTask).toHaveBeenCalledWith("tk1");
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      "已完成「开发工作空间：构建追溯数据链路」",
    );
    // 完成后面板重读快照，不就地猜新状态
    await waitFor(() => expect(projectHubGetProject).toHaveBeenCalledTimes(1));
  });

  it("事项勾选：整行保存带原字段与 revision，成功后重读并提示", async () => {
    workspaceItemList.mockResolvedValue({ items: ITEMS });
    await openDetail();
    workspaceItemList.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "完成事项「接入构建追溯台账」" }));
    });
    expect(workspaceItemSave).toHaveBeenCalledWith({
      id: "i1",
      projectId: "p1",
      parentId: null,
      title: "接入构建追溯台账",
      stage: "数据链路",
      status: "done",
      sortOrder: 0,
      metadataJson: "{}",
      expectedRevision: 1,
    });
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      "已完成事项「接入构建追溯台账」",
    );
    await waitFor(() => expect(workspaceItemList).toHaveBeenCalledTimes(1));
  });

  it("已完成事项恢复为待办：status 回 todo，不丢阶段与元数据", async () => {
    workspaceItemList.mockResolvedValue({ items: ITEMS });
    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "将事项「Git 风险探测留痕」恢复为待办" }));
    });
    expect(workspaceItemSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "i2",
        title: "Git 风险探测留痕",
        stage: "本机探测",
        status: "todo",
        expectedRevision: 1,
      }),
    );
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      "已恢复事项「Git 风险探测留痕」为待办",
    );
  });

  it("事项勾选失败如实回报并重读最新状态，不宣称已完成", async () => {
    workspaceItemList.mockResolvedValue({ items: ITEMS });
    workspaceItemSave.mockRejectedValueOnce(new Error("版本冲突：期望 revision 1，当前 2"));
    await openDetail();
    workspaceItemList.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "完成事项「接入构建追溯台账」" }));
    });
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("事项状态没更新成功");
    expect(status.textContent).toContain("版本冲突");
    expect(status.textContent).not.toContain("已完成");
    await waitFor(() => expect(workspaceItemList).toHaveBeenCalledTimes(1));
  });

  it("任务勾选失败如实回报，不宣称已完成", async () => {
    projectHubGetProject.mockResolvedValue(makeSnapshot({ tasks: [PENDING_TASK] }));
    toggleTask.mockRejectedValueOnce(new Error("数据库被锁定"));
    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "完成「开发工作空间：构建追溯数据链路」" }));
    });
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("任务状态没更新成功");
    expect(status.textContent).toContain("数据库被锁定");
    expect(status.textContent).not.toContain("已完成");
  });

  it("风险、目标、功能、里程碑与能力缺口按真实字段呈现", async () => {
    projectHubGetProject.mockResolvedValue(
      makeSnapshot({
        risks: ["项目目标日期已过期"],
        goals: [
          {
            id: "g1",
            parentId: null,
            title: "把验收路径跑通",
            note: "",
            kind: "goal",
            metric: "",
            targetValue: 5,
            unit: "项",
            status: "active",
            source: "human",
            sortOrder: 0,
            revision: 1,
            priority: "P1",
            targetDate: null,
            currentValue: 2,
            lifecycleStageKey: "",
            createdAt: "2026-12-01T00:00:00Z",
            updatedAt: "2026-12-01T00:00:00Z",
            links: [],
          },
        ],
        milestones: [
          {
            id: "m1",
            revision: 1,
            name: "第一批面板验收",
            description: "",
            targetDate: "2026-12-20T00:00:00Z",
            phaseId: null,
            sortOrder: 0,
            featureCount: 2,
            completedFeatureCount: 1,
          },
        ],
        features: [
          {
            id: "f1",
            title: "文件工作区",
            description: "",
            status: "in_progress",
            priority: "P1",
            milestoneId: null,
            acceptanceCriteria: "",
            targetDate: null,
            sortOrder: 0,
          },
        ],
        capabilities: [
          {
            id: "c1",
            capabilityId: "cap1",
            name: "Rust 并发",
            category: "human",
            description: "",
            mastery: "basic",
            necessity: "required",
            targetLevel: "proficient",
            assessmentLevel: "basic",
            status: "open",
            impact: "",
            alternative: "",
            phaseId: null,
            resourceCount: 0,
            availableResourceCount: 0,
            verifiedResourceCount: 0,
            revision: 1,
          },
        ],
      }),
    );
    await openDetail();
    expect(screen.getByText("项目目标日期已过期")).toBeTruthy();
    expect(screen.getByText("把验收路径跑通")).toBeTruthy();
    expect(screen.getByText("2 / 5 项")).toBeTruthy();
    expect(screen.getByText("第一批面板验收")).toBeTruthy();
    expect(screen.getByText("12-20 · 功能 1/2")).toBeTruthy();
    expect(screen.getByText("文件工作区")).toBeTruthy();
    expect(screen.getByText("Rust 并发")).toBeTruthy();
    expect(screen.getByText("基础 → 熟练")).toBeTruthy();
  });

  it("事项读取失败时如实提示并给出重试，其余快照内容照常显示", async () => {
    workspaceItemList.mockRejectedValueOnce(new Error("db busy"));
    await openDetail();
    expect(await screen.findByText("事项读取失败")).toBeTruthy();
    expect(screen.getByText("4 / 6")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("真的没有任何数据（且只有创建事件）才显示空态，不叠一串空段落", async () => {
    const emptyProject = {
      ...PROJECT,
      description: "",
      goal: "",
      phaseCount: 0,
      taskCount: 0,
      completedTaskCount: 0,
      capabilityCount: 0,
      capabilityGapCount: 0,
      deliverableCount: 0,
    };
    projectHubListProjects.mockResolvedValue([emptyProject]);
    projectHubGetProject.mockResolvedValue(
      makeSnapshot({
        project: emptyProject,
        phases: [],
        deliverables: [],
        events: [
          {
            id: "e0",
            kind: "project_created",
            actor: "human",
            summary: "创建项目「taskdock」",
            createdAt: "2026-12-01T00:00:00Z",
          },
        ],
      }),
    );
    await openDetail();
    expect(screen.getByText("这个项目还没有任务、事项或交付物")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "最近动态" })).toBeNull();
  });
});