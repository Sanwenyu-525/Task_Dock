/**
 * @vitest-environment jsdom
 */
//! 工作空间面板 · 速录卡「任务」：新建任务并自动挂到当前项目。
//! 1. 仅填标题即可创建，可选截止时间转 ISO 传给 `create_task`；
//! 2. 成功后 `workspace_task_link_add(projectId, taskId)`，关闭速录卡、提示并重读快照；
//! 3. 任务已建但关联失败：卡内如实说明并只重试关联，绝不重复创建任务；
//! 4. 任务本身创建失败：不调用关联，可再次提交。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const projectHubListProjects = vi.fn();
const projectHubGetProject = vi.fn();
const projectHubDeliverableTransition = vi.fn();
const workspaceItemList = vi.fn();
const workspaceItemSave = vi.fn();
const workspaceTaskLinkAdd = vi.fn();
const createTask = vi.fn();
const toggleTask = vi.fn();
const listTasks = vi.fn();
const taskStats = vi.fn();
const collabIssueList = vi.fn();
const collabEvidenceList = vi.fn();
const collabIssueCreate = vi.fn();
const queryLifecycleItems = vi.fn();
const writeLifecycleIssue = vi.fn();
const openProjectWorkspaceWindow = vi.fn();
const openWorkbench = vi.fn();

vi.mock("../../lib/bridge", () => ({
  projectHubListProjects: () => projectHubListProjects(),
  projectHubGetProject: (projectId: string) => projectHubGetProject(projectId),
  projectHubDeliverableTransition: (...args: unknown[]) =>
    projectHubDeliverableTransition(...args),
  workspaceItemList: (projectId: string) => workspaceItemList(projectId),
  workspaceItemSave: (input: unknown) => workspaceItemSave(input),
  workspaceTaskLinkAdd: (projectId: string, taskId: string) =>
    workspaceTaskLinkAdd(projectId, taskId),
  createTask: (input: unknown, traceId?: string) => createTask(input, traceId),
  toggleTask: (id: string) => toggleTask(id),
  listTasks: (...args: unknown[]) => listTasks(...args),
  taskStats: () => taskStats(),
  openProjectWorkspaceWindow: (input?: { projectId?: string | null }) =>
    openProjectWorkspaceWindow(input),
}));
vi.mock("../../lib/collab", () => ({
  collabIssueList: (...args: unknown[]) => collabIssueList(...args),
  collabIssueCreate: (...args: unknown[]) => collabIssueCreate(...args),
  collabEvidenceList: (...args: unknown[]) => collabEvidenceList(...args),
}));
vi.mock("../../lib/developmentLifecycle", () => ({
  previewLifecycleIssue: vi.fn(),
  createLifecycleIssue: vi.fn(),
  queryLifecycleItems: (...args: unknown[]) => queryLifecycleItems(...args),
  writeLifecycleIssue: (...args: unknown[]) => writeLifecycleIssue(...args),
}));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...args: unknown[]) => openWorkbench(...args),
}));

import WorkspaceLite from "./WorkspaceLite";
import { PROJECT, makeSnapshot } from "./WorkspaceLite.fixtures";
import { EMPTY_PAGE } from "./WorkspaceLite.compose.fixtures";

const PENDING_TASK = {
  id: "tk1",
  title: "开发工作空间：构建追溯数据链路",
  status: "pending",
  priority: 1,
  due_at: null,
  recurrence: null,
  tags: [],
  description: "",
  list_id: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
  completed_at: null,
  reminder_at: null,
  advance_minutes: 0,
};

async function openDetail() {
  render(<WorkspaceLite />);
  await waitFor(() => expect(screen.getByText("taskdock")).toBeTruthy());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "查看「taskdock」的项目速览" }));
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "返回项目列表" })).toBeTruthy());
}

async function openTaskComposerFromHeader() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "新建需求、Bug、任务或事项" }));
  });
  const box = await screen.findByRole("region", { name: "新建" });
  await act(async () => {
    fireEvent.click(within(box).getByRole("tab", { name: "任务" }));
  });
  return box;
}

beforeEach(() => {
  cleanup();
  projectHubListProjects.mockReset().mockResolvedValue([PROJECT]);
  projectHubGetProject.mockReset().mockResolvedValue(makeSnapshot());
  projectHubDeliverableTransition.mockReset().mockResolvedValue({});
  workspaceItemList.mockReset().mockResolvedValue({ items: [] });
  workspaceItemSave.mockReset().mockResolvedValue({ item: {} });
  workspaceTaskLinkAdd.mockReset().mockResolvedValue({});
  createTask.mockReset().mockImplementation(async (input: { title: string }) => ({
    ...PENDING_TASK,
    id: "tk-new",
    title: input.title,
  }));
  toggleTask.mockReset().mockResolvedValue({});
  listTasks.mockReset().mockResolvedValue([]);
  taskStats.mockReset().mockResolvedValue(null);
  collabIssueList.mockReset().mockResolvedValue(EMPTY_PAGE);
  collabEvidenceList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  collabIssueCreate.mockReset().mockResolvedValue({});
  queryLifecycleItems.mockReset().mockResolvedValue({
    workspaceProjectId: "p1",
    planningProjectId: "plan-1",
    items: [],
    counts: [],
  });
  writeLifecycleIssue.mockReset().mockResolvedValue({});
  openProjectWorkspaceWindow.mockReset().mockResolvedValue({ opened: true, projectId: "p1", requestId: 1 });
  openWorkbench.mockReset().mockResolvedValue({ ok: true, status: "succeeded", error: null });
});

describe("WorkspaceLite · 速录卡「任务」", () => {
  it("只填标题即可新建并自动关联项目：关闭速录卡、提示并重读快照", async () => {
    await openDetail();
    const box = await openTaskComposerFromHeader();
    const input = within(box).getByPlaceholderText("一句话描述这个任务") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "补写发布说明" } });
    await act(async () => {
      fireEvent.click(within(box).getByRole("button", { name: "新建任务" }));
    });
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "已新建任务「补写发布说明」并关联到项目",
      ),
    );
    expect(createTask.mock.calls[0][0]).toEqual({ title: "补写发布说明", due_at: null });
    expect(workspaceTaskLinkAdd).toHaveBeenCalledWith("p1", "tk-new");
    expect(screen.queryByRole("region", { name: "新建" })).toBeNull();
    expect(projectHubGetProject).toHaveBeenCalledTimes(2);
  });

  it("填写截止时间时把本地时间转成 ISO 传给 create_task", async () => {
    await openDetail();
    const box = await openTaskComposerFromHeader();
    fireEvent.change(within(box).getByPlaceholderText("一句话描述这个任务"), {
      target: { value: "整理验收清单" },
    });
    fireEvent.change(within(box).getByLabelText("截止时间（可选）"), {
      target: { value: "2026-12-20T18:30" },
    });
    await act(async () => {
      fireEvent.click(within(box).getByRole("button", { name: "新建任务" }));
    });
    await waitFor(() => expect(workspaceTaskLinkAdd).toHaveBeenCalledWith("p1", "tk-new"));
    expect(createTask.mock.calls[0][0]).toEqual({
      title: "整理验收清单",
      due_at: new Date("2026-12-20T18:30").toISOString(),
    });
  });

  it("任务已建但关联失败：卡内如实说明，只重试关联不重复创建任务", async () => {
    workspaceTaskLinkAdd
      .mockRejectedValueOnce(new Error("bridge offline"))
      .mockResolvedValueOnce({});
    await openDetail();
    const box = await openTaskComposerFromHeader();
    fireEvent.change(within(box).getByPlaceholderText("一句话描述这个任务"), {
      target: { value: "补充回归证据" },
    });
    await act(async () => {
      fireEvent.click(within(box).getByRole("button", { name: "新建任务" }));
    });
    const alert = await within(box).findByRole("alert");
    expect(alert.textContent).toBe(
      "任务「补充回归证据」已创建，但还没关联到当前项目：bridge offline",
    );
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(workspaceTaskLinkAdd).toHaveBeenCalledTimes(1);
    // 已落库的任务保留重试入口，不允许切走丢掉它
    expect(within(box).queryByRole("tablist", { name: "新建类型" })).toBeNull();
    expect(within(box).getByText("补充回归证据")).toBeTruthy();
    const retry = within(box).getByRole("button", { name: "重试关联任务" });
    await act(async () => {
      fireEvent.click(retry);
    });
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "已新建任务「补充回归证据」并关联到项目",
      ),
    );
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(workspaceTaskLinkAdd).toHaveBeenCalledTimes(2);
    expect(workspaceTaskLinkAdd).toHaveBeenLastCalledWith("p1", "tk-new");
    expect(screen.queryByRole("region", { name: "新建" })).toBeNull();
  });

  it("任务创建本身失败：不调用关联，如实提示并可再次提交", async () => {
    createTask.mockRejectedValueOnce(new Error("db locked"));
    await openDetail();
    const box = await openTaskComposerFromHeader();
    fireEvent.change(within(box).getByPlaceholderText("一句话描述这个任务"), {
      target: { value: "整理任务清单" },
    });
    await act(async () => {
      fireEvent.click(within(box).getByRole("button", { name: "新建任务" }));
    });
    expect((await within(box).findByRole("alert")).textContent).toBe("没创建成功：db locked");
    expect(workspaceTaskLinkAdd).not.toHaveBeenCalled();
    const submit = within(box).getByRole("button", { name: "新建任务" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(submit);
    });
    await waitFor(() => expect(workspaceTaskLinkAdd).toHaveBeenCalledWith("p1", "tk-new"));
    expect(createTask).toHaveBeenCalledTimes(2);
  });

  it("任务区头部「新建」打开速录卡并预选任务", async () => {
    projectHubGetProject.mockResolvedValue(makeSnapshot({ tasks: [PENDING_TASK] as never }));
    await openDetail();
    const region = screen.getByRole("region", { name: "任务" });
    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "新建任务" }));
    });
    const box = await screen.findByRole("region", { name: "新建" });
    expect(within(box).getByRole("tab", { name: "任务" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(within(box).getByPlaceholderText("一句话描述这个任务")).toBeTruthy();
  });

  it("没有当前计划时不渲染需求与 Bug 区，速录卡只给任务与事项", async () => {
    projectHubGetProject.mockResolvedValue(makeSnapshot({ planId: "" }));
    await openDetail();
    expect(screen.queryByRole("region", { name: "需求与 Bug" })).toBeNull();
    expect(collabIssueList).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新建需求、Bug、任务或事项" }));
    });
    const box = await screen.findByRole("region", { name: "新建" });
    const tabs = within(box).getByRole("tablist", { name: "新建类型" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["任务", "事项"]);
    expect(within(box).getByPlaceholderText("一句话描述这个事项")).toBeTruthy();
  });
});