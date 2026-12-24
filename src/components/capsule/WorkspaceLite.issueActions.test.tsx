/**
 * @vitest-environment jsdom
 */
//! 工作空间面板 · 开发项目需求 / Bug 行内主操作：
//! 1. 只按 lifecycle 投影 `WorkItem.actions` 里启用的动作显示，不猜状态机；
//! 2. open/triaged → 开始处理一键完成；in_progress → 解决（必填说明）；
//!    resolved 非 Bug → 关闭（必填理由）；resolved Bug → 验证（必选已有回归证据）；
//! 3. 提交带投影 revision，CONFLICT 如实提示并重读，不宣称成功；
//! 4. 非开发项目或投影读取失败时只展示列表，不出现行内操作。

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
import { AppError } from "../../lib/errors";
import { PROJECT, makeSnapshot } from "./WorkspaceLite.fixtures";
import { makeIssue } from "./WorkspaceLite.compose.fixtures";

function makeWorkItem(
  issueId: string,
  actions: string[],
  revision = 1,
  overrides: Record<string, unknown> = {},
) {
  return {
    ref: {
      workspaceProjectId: "p1",
      kind: "issue",
      id: issueId,
      planningProjectId: "plan-1",
    },
    displayKind: "bug",
    title: issueId,
    nativeStatus: { namespace: "collab_issue", value: "open", label: "Open" },
    priority: null,
    nativeRevision: revision,
    dueAt: null,
    archived: false,
    actions: actions.map((id) => ({ id, enabled: true })),
    source: { domain: "collab", observedAt: "2026-12-16T00:00:00Z" },
    assignee: null,
    updatedAt: "2026-12-16T00:00:00Z",
    planningProjectTitle: null,
    ...overrides,
  };
}

function makeLifecyclePage(items: unknown[]) {
  return {
    workspaceProjectId: "p1",
    plans: [],
    items,
    coverage: {
      state: "complete",
      loaded: items.length,
      total: items.length,
      truncated: false,
      observedAt: "2026-12-16T00:00:00Z",
    },
    counts: [],
    nextCursor: null,
    readOnly: false,
  };
}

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
  workspaceTaskLinkAdd.mockReset().mockResolvedValue({});
  createTask.mockReset().mockResolvedValue({});
  toggleTask.mockReset().mockResolvedValue({});
  listTasks.mockReset().mockResolvedValue([]);
  taskStats.mockReset().mockResolvedValue(null);
  collabIssueList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
  collabEvidenceList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  collabIssueCreate.mockReset().mockResolvedValue({});
  queryLifecycleItems.mockReset().mockResolvedValue(makeLifecyclePage([]));
  writeLifecycleIssue.mockReset().mockResolvedValue({});
  openProjectWorkspaceWindow.mockReset().mockResolvedValue({ opened: true, projectId: "p1", requestId: 1 });
  openWorkbench.mockReset().mockResolvedValue({ ok: true, status: "succeeded", error: null });
});

function issuesPage(items: unknown[]) {
  return { items, total: items.length, page: 1, pageSize: 100 };
}

describe("WorkspaceLite · 开发项目需求 / Bug 行内主操作", () => {
  it("只按投影 actions 显示启用的主操作；open 一键开始处理并重读", async () => {
    const openIssue = makeIssue({ id: "iss-open", kind: "bug", title: "打开中的 Bug", status: "open" });
    const progIssue = makeIssue({ id: "iss-prog", kind: "improvement", title: "进行中的需求", status: "in_progress" });
    const verifyIssue = makeIssue({ id: "iss-verify", kind: "bug", title: "待验证的 Bug", status: "resolved" });
    const closeIssue = makeIssue({ id: "iss-close", kind: "feature", title: "待关闭的需求", status: "resolved" });
    const readonlyIssue = makeIssue({ id: "iss-readonly", kind: "bug", title: "只读的行", status: "open" });
    collabIssueList.mockResolvedValue(
      issuesPage([openIssue, progIssue, verifyIssue, closeIssue, readonlyIssue]),
    );
    queryLifecycleItems.mockResolvedValue(
      makeLifecyclePage([
        makeWorkItem("iss-open", ["start", "resolve"], 3),
        makeWorkItem("iss-prog", ["resolve"], 4),
        makeWorkItem("iss-verify", ["verify"], 5),
        makeWorkItem("iss-close", ["close"], 6),
        {
          ...makeWorkItem("iss-readonly", ["start", "resolve"], 7),
          actions: [{ id: "start", enabled: false }, { id: "resolve", enabled: false }],
        },
      ]),
    );
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    expect(queryLifecycleItems).toHaveBeenCalledWith({
      workspaceProjectId: "p1",
      planningProjectId: "plan-1",
      limit: 200,
    });
    expect(within(region).getByRole("button", { name: "开始处理「打开中的 Bug」" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "标为已解决「进行中的需求」" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "验证 Bug「待验证的 Bug」" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "关闭「待关闭的需求」" })).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "开始处理「只读的行」" })).toBeNull();

    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "开始处理「打开中的 Bug」" }));
    });
    expect(writeLifecycleIssue).toHaveBeenCalledWith(
      { workspaceProjectId: "p1", kind: "issue", id: "iss-open", planningProjectId: "plan-1" },
      3,
      { kind: "start" },
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("已开始处理「打开中的 Bug」"),
    );
    await waitFor(() => expect(queryLifecycleItems).toHaveBeenCalledTimes(2));
    expect(collabIssueList).toHaveBeenCalledTimes(2);
    expect(writeLifecycleIssue).toHaveBeenCalledTimes(1);
  });

  it("in_progress 行内解决：说明为空不能确认，填写后提交 resolve", async () => {
    collabIssueList.mockResolvedValue(
      issuesPage([
        makeIssue({ id: "iss-prog", kind: "improvement", title: "优化速览排序", status: "in_progress" }),
      ]),
    );
    queryLifecycleItems.mockResolvedValue(
      makeLifecyclePage([makeWorkItem("iss-prog", ["resolve"], 9)]),
    );
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "标为已解决「优化速览排序」" }));
    });
    const input = within(region).getByLabelText("填写处理结果（必填）") as HTMLInputElement;
    const confirm = within(region).getByRole("button", { name: "确认解决" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "已按 P0→P3 重排并补测试" } });
    expect(confirm.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(writeLifecycleIssue).toHaveBeenCalledWith(
      { workspaceProjectId: "p1", kind: "issue", id: "iss-prog", planningProjectId: "plan-1" },
      9,
      { kind: "resolve", resolution: "已按 P0→P3 重排并补测试" },
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("已解决「优化速览排序」"),
    );
  });

  it("resolved 的非 Bug 行内关闭：必须填写关闭理由", async () => {
    collabIssueList.mockResolvedValue(
      issuesPage([
        makeIssue({ id: "iss-close", kind: "feature", title: "旧版导出需求", status: "resolved" }),
      ]),
    );
    queryLifecycleItems.mockResolvedValue(
      makeLifecyclePage([makeWorkItem("iss-close", ["close"], 11)]),
    );
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "关闭「旧版导出需求」" }));
    });
    const confirm = within(region).getByRole("button", { name: "确认关闭" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(region).getByLabelText("填写关闭理由（必填）"), {
      target: { value: "已由新版导出替代" },
    });
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(writeLifecycleIssue).toHaveBeenCalledWith(
      { workspaceProjectId: "p1", kind: "issue", id: "iss-close", planningProjectId: "plan-1" },
      11,
      { kind: "close", reason: "已由新版导出替代" },
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("已关闭「旧版导出需求」"),
    );
  });

  it("resolved 的 Bug 验证：读取该 Bug 的回归证据，选中后才能确认", async () => {
    collabIssueList.mockResolvedValue(
      issuesPage([
        makeIssue({ id: "iss-bug", kind: "bug", title: "深色下按钮看不清", status: "resolved" }),
      ]),
    );
    queryLifecycleItems.mockResolvedValue(
      makeLifecyclePage([makeWorkItem("iss-bug", ["verify"], 13)]),
    );
    collabEvidenceList.mockResolvedValue({
      items: [
        { id: "ev-1", title: "回归截图", kind: "image" },
        { id: "ev-2", title: "日志片段", kind: "log" },
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    });
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "验证 Bug「深色下按钮看不清」" }));
    });
    expect(collabEvidenceList).toHaveBeenCalledWith("plan-1", "issue", "iss-bug");
    const confirm = (await within(region).findByRole("button", {
      name: "确认验证",
    })) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "回归截图" }));
    });
    expect(confirm.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(writeLifecycleIssue).toHaveBeenCalledWith(
      { workspaceProjectId: "p1", kind: "issue", id: "iss-bug", planningProjectId: "plan-1" },
      13,
      { kind: "verify", evidenceId: "ev-1" },
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("已验证 Bug「深色下按钮看不清」"),
    );
  });

  it("没有回归证据时如实说明，不提供确认验证", async () => {
    collabIssueList.mockResolvedValue(
      issuesPage([makeIssue({ id: "iss-bug", kind: "bug", title: "无证据 Bug", status: "resolved" })]),
    );
    queryLifecycleItems.mockResolvedValue(
      makeLifecyclePage([makeWorkItem("iss-bug", ["verify"], 2)]),
    );
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "验证 Bug「无证据 Bug」" }));
    });
    expect(
      await within(region).findByText("这个 Bug 还没有回归证据，请先到工作台补充证据。"),
    ).toBeTruthy();
    expect(
      (within(region).getByRole("button", { name: "确认验证" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(writeLifecycleIssue).not.toHaveBeenCalled();
  });

  it("CONFLICT：如实提示并重读最新状态，不宣称操作成功", async () => {
    collabIssueList.mockResolvedValue(
      issuesPage([makeIssue({ id: "iss-open", kind: "bug", title: "并发 Bug", status: "open" })]),
    );
    queryLifecycleItems.mockResolvedValue(
      makeLifecyclePage([makeWorkItem("iss-open", ["start"], 3)]),
    );
    writeLifecycleIssue.mockRejectedValueOnce(new AppError("版本冲突", { code: "CONFLICT" }));
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "开始处理「并发 Bug」" }));
    });
    const alert = await within(region).findByRole("alert");
    expect(alert.textContent).toBe(
      "操作没成功：版本冲突 已重新读取最新状态，请按新的操作项处理。",
    );
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(collabIssueList).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(queryLifecycleItems).toHaveBeenCalledTimes(2));
  });

  it("lifecycle 投影读取失败：需求列表照常展示，只是不出现行内操作", async () => {
    collabIssueList.mockResolvedValue(
      issuesPage([makeIssue({ id: "iss-open", kind: "bug", title: "仍然可见的 Bug", status: "open" })]),
    );
    queryLifecycleItems.mockRejectedValue(new Error("lifecycle offline"));
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    expect(within(region).getByText("仍然可见的 Bug")).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "开始处理「仍然可见的 Bug」" })).toBeNull();
  });

  it("非开发项目不请求 lifecycle 投影、不显示行内操作", async () => {
    const generalProject = { ...PROJECT, kind: "general" };
    projectHubListProjects.mockResolvedValue([generalProject]);
    projectHubGetProject.mockResolvedValue(makeSnapshot({ project: generalProject }));
    collabIssueList.mockResolvedValue(
      issuesPage([makeIssue({ id: "iss-open", kind: "bug", title: "通用项目的 Bug", status: "open" })]),
    );
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    expect(within(region).getByText("通用项目的 Bug")).toBeTruthy();
    expect(queryLifecycleItems).not.toHaveBeenCalled();
    expect(within(region).queryByRole("button", { name: "开始处理「通用项目的 Bug」" })).toBeNull();
  });
});