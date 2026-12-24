/**
 * @vitest-environment jsdom
 */
//! 工作空间面板 · 项目速览「需求与 Bug」区 + 新建速录卡：
//! 1. 需求 / Bug 来自 `collab_issue_list`，只列未完成状态，P0→P3 排序，超出折叠提示；
//! 2. 开发工作空间创建必须「查重预览 → 确认创建」，项目范围不一致 / 版本冲突如实报错并作废预览；
//! 3. 非开发计划直接 `collab_issue_create`；事项走 `workspace_item_save`，不触发查重；
//! 4. 没有当前计划时只给事项入口；读取失败可重试；成功后提示并重读数据。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const projectHubListProjects = vi.fn();
const projectHubGetProject = vi.fn();
const projectHubDeliverableTransition = vi.fn();
const workspaceItemList = vi.fn();
const workspaceItemSave = vi.fn();
const workspaceTaskLinkAdd = vi.fn();
const createTask = vi.fn();
const collabIssueList = vi.fn();
const collabIssueCreate = vi.fn();
const collabEvidenceList = vi.fn();
const previewLifecycleIssue = vi.fn();
const createLifecycleIssue = vi.fn();
const queryLifecycleItems = vi.fn();
const writeLifecycleIssue = vi.fn();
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
  previewLifecycleIssue: (...args: unknown[]) => previewLifecycleIssue(...args),
  createLifecycleIssue: (...args: unknown[]) => createLifecycleIssue(...args),
  queryLifecycleItems: (...args: unknown[]) => queryLifecycleItems(...args),
  writeLifecycleIssue: (...args: unknown[]) => writeLifecycleIssue(...args),
}));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...args: unknown[]) => openWorkbench(...args),
}));

import WorkspaceLite from "./WorkspaceLite";
import { AppError } from "../../lib/errors";
import { PROJECT, ITEMS, makeSnapshot } from "./WorkspaceLite.fixtures";
import { EMPTY_PAGE, makeCreateResult, makeIssue, makePreview } from "./WorkspaceLite.compose.fixtures";

async function openDetail(projectName = "taskdock") {
  render(<WorkspaceLite />);
  await waitFor(() => expect(screen.getByText(projectName)).toBeTruthy());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: `查看「${projectName}」的项目速览` }));
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "返回项目列表" })).toBeTruthy());
}

async function openComposer() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "新建需求、Bug、任务或事项" }));
  });
  await waitFor(() => expect(screen.getByRole("region", { name: "新建" })).toBeTruthy());
}

function composer() {
  return screen.getByRole("region", { name: "新建" });
}

function titleInput() {
  return within(composer()).getByLabelText("标题") as HTMLInputElement;
}

function changeValue(el: HTMLElement, value: string) {
  fireEvent.change(el, { target: { value } });
}

beforeEach(() => {
  cleanup();
  projectHubListProjects.mockReset().mockResolvedValue([PROJECT]);
  projectHubGetProject.mockReset().mockResolvedValue(makeSnapshot());
  projectHubDeliverableTransition.mockReset().mockResolvedValue({});
  workspaceItemList.mockReset().mockResolvedValue({ items: [] });
  workspaceItemSave.mockReset().mockResolvedValue({ item: { id: "i-new" } });
  workspaceTaskLinkAdd.mockReset().mockResolvedValue({});
  createTask.mockReset().mockImplementation(async (input: { title: string }) => ({
    id: "tk-new",
    title: input.title,
    status: "pending",
    due_at: null,
    recurrence: null,
  }));
  collabIssueList.mockReset().mockResolvedValue(EMPTY_PAGE);
  collabIssueCreate.mockReset().mockResolvedValue(makeCreateResult());
  collabEvidenceList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  previewLifecycleIssue.mockReset().mockResolvedValue(makePreview());
  createLifecycleIssue.mockReset().mockResolvedValue(makeCreateResult());
  queryLifecycleItems.mockReset().mockResolvedValue({
    workspaceProjectId: "p1",
    planningProjectId: "plan-1",
    items: [],
    counts: {},
  });
  writeLifecycleIssue.mockReset().mockResolvedValue({});
  toggleTask.mockReset().mockResolvedValue({});
  listTasks.mockReset().mockResolvedValue([]);
  taskStats.mockReset().mockResolvedValue(null);
  openProjectWorkspaceWindow.mockReset().mockResolvedValue({ opened: true, projectId: "p1", requestId: 1 });
  openWorkbench.mockReset().mockResolvedValue({ ok: true, status: "succeeded", error: null });
});

describe("WorkspaceLite · 需求与 Bug 区", () => {
  it("只列未完成项：P0→P3 排序、同优先级最近更新在前，超出 4 条折叠", async () => {
    collabIssueList.mockResolvedValue({
      items: [
        makeIssue({ id: "a", kind: "bug", title: "深色下按钮看不清", priority: "P2", status: "open", updatedAt: "2026-12-12T00:00:00Z" }),
        makeIssue({ id: "b", kind: "improvement", title: "优化开发空间 ui", priority: "P0", status: "in_progress", updatedAt: "2026-12-12T00:00:00Z" }),
        makeIssue({ id: "c", kind: "feature", title: "已验证的旧需求", priority: "P0", status: "verified" }),
        makeIssue({ id: "d", kind: "feature", title: "已关闭旧需求", priority: "P0", status: "closed" }),
        makeIssue({ id: "e", kind: "bug", title: "胶囊展开后崩溃", priority: "P0", status: "triaged", updatedAt: "2026-12-15T00:00:00Z" }),
        makeIssue({ id: "f", kind: "feature", title: "文案错别字", priority: "P3", status: "open" }),
        makeIssue({ id: "g", kind: "performance", title: "导出卡顿", priority: "P1", status: "open" }),
      ],
      total: 7,
      page: 1,
      pageSize: 100,
    });

    await openDetail();

    expect(collabIssueList).toHaveBeenCalledWith("plan-1", { page: 1, pageSize: 100 });
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    const titles = Array.from(region.querySelectorAll(".cap-ws-item-title")).map((n) => n.textContent);
    // 5 条未完成 → 显示前 4 条：两个 P0（更新更晚的在前）、P1、P2；P3 折叠
    expect(titles).toEqual(["胶囊展开后崩溃", "优化开发空间 ui", "导出卡顿", "深色下按钮看不清"]);
    expect(within(region).getByText("还有 1 条在完整面板")).toBeTruthy();
    expect(within(region).queryByText("已验证的旧需求")).toBeNull();
    expect(within(region).queryByText("已关闭旧需求")).toBeNull();
    // 类型徽标与状态/优先级
    expect(within(region).getAllByText("Bug").length).toBeGreaterThan(0);
    expect(within(region).getByText("优化")).toBeTruthy();
    expect(within(region).getByText("处理中")).toBeTruthy();
    expect(within(region).getAllByText("P0").length).toBe(2);
    // 计数显示未完成总数
    expect(within(region).getByText("5")).toBeTruthy();
  });

  it("没有未完成项时保留空行提示与新建入口（事项区为空时靠页头新建）", async () => {
    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    expect(within(region).getByText("暂无未完成的需求或 Bug")).toBeTruthy();
    expect(within(region).getByRole("button", { name: "新建需求或 Bug" })).toBeTruthy();
    // 事项区为空时不渲染空分区，但页头「新建」仍在，速录卡里可切到「事项」
    expect(screen.getByRole("button", { name: "新建需求、Bug、任务或事项" })).toBeTruthy();
    await openComposer();
    expect(within(composer()).getByRole("tab", { name: "事项" })).toBeTruthy();
  });

  it("读取失败如实提示，点重试重新拉取并显示结果", async () => {
    collabIssueList
      .mockRejectedValueOnce(new Error("collab offline"))
      .mockResolvedValueOnce({ items: [makeIssue({ title: "深色下按钮看不清" })], total: 1, page: 1, pageSize: 100 });

    await openDetail();
    const region = screen.getByRole("region", { name: "需求与 Bug" });
    await waitFor(() => expect(within(region).getByText("需求与 Bug 读取失败")).toBeTruthy());
    expect(within(region).queryByText("暂无未完成的需求或 Bug")).toBeNull();

    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "重试" }));
    });
    await waitFor(() => expect(within(region).getByText("深色下按钮看不清")).toBeTruthy());
    expect(collabIssueList).toHaveBeenCalledTimes(2);
  });

  });

describe("WorkspaceLite · 新建速录卡（需求 / Bug / 事项）", () => {
  it("短标题提示并禁用提交，补足后恢复", async () => {
    await openDetail();
    await openComposer();
    const box = composer();
    expect(within(box).getByRole("tab", { name: "需求" }).getAttribute("aria-selected")).toBe("true");
    const submit = within(box).getByRole("button", { name: "查重并创建" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    changeValue(titleInput(), "a");
    expect(within(box).getByRole("status").textContent).toBe("标题至少需要 2 个字符");
    expect(submit.disabled).toBe(true);

    changeValue(titleInput(), "胶囊支持速记");
    expect(within(box).queryByRole("status")).toBeNull();
    expect(submit.disabled).toBe(false);
  });

  it("开发项目：先查重预览看到相似候选，再确认创建；成功后关闭速录卡、提示并重读数据", async () => {
    previewLifecycleIssue.mockResolvedValue(
      makePreview({
        candidates: [
          {
            id: "dup-1",
            revision: 3,
            title: "已有相似需求：胶囊速记",
            kind: "feature",
            status: "in_progress",
            priority: "P1",
            score: 0.82,
            reason: "标题相近",
          },
        ],
      }),
    );
    projectHubGetProject
      .mockResolvedValueOnce(makeSnapshot())
      .mockResolvedValue(makeSnapshot());

    await openDetail();
    await openComposer();
    changeValue(titleInput(), "胶囊支持速记");
    changeValue(
      within(composer()).getByPlaceholderText("补充背景或复现信息，细节可稍后在完整面板完善"),
      "一句话记需求，复用查重",
    );
    fireEvent.click(within(composer()).getByRole("button", { name: "P1" }));
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });

    const preview = await screen.findByRole("region", { name: "查重预览" });
    expect(within(preview).getByText("已有相似需求：胶囊速记")).toBeTruthy();
    expect(within(preview).getByText("功能 · 处理中 · 相似度 82%")).toBeTruthy();
    expect(within(preview).getByText("先看已有的需求；相似候选不会自动合并。")).toBeTruthy();
    expect(within(preview).getByText("检查范围：功能 · 未归档工作项")).toBeTruthy();
    expect(within(preview).getByText("已扫描 12 / 12 项 · 发现 1 条相似候选")).toBeTruthy();

    const previewInput = previewLifecycleIssue.mock.calls[0];
    expect(previewInput[0]).toBe("p1");
    expect(previewInput[1]).toBe("plan-1");
    expect(previewInput[2]).toMatchObject({
      kind: "feature",
      title: "胶囊支持速记",
      description: "一句话记需求，复用查重",
      priority: "P1",
    });
    expect(typeof previewInput[2].clientRequestId).toBe("string");
    expect(previewInput[2].clientRequestId.length).toBeGreaterThan(0);
    expect(createLifecycleIssue).not.toHaveBeenCalled();

    // 有候选时主按钮变为「仍然创建需求」
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "仍然创建需求" }));
    });

    await waitFor(() => expect(screen.queryByRole("region", { name: "新建" })).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("已登记需求「胶囊支持速记」");
    expect(createLifecycleIssue).toHaveBeenCalledWith("p1", "plan-1", previewInput[2], {
      previewToken: "tok-1",
      confirmed: true,
    });
    // 成功后重读快照与需求列表
    await waitFor(() => expect(projectHubGetProject).toHaveBeenCalledTimes(2));
    expect(collabIssueList.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("开发项目：没有相似候选时显示「确认创建需求」与无候选说明", async () => {
    previewLifecycleIssue.mockResolvedValue(
      makePreview({
        scope: {
          samePlanningProject: true,
          kind: "feature",
          includeArchived: false,
          total: 3,
          scanned: 3,
          scanLimit: 200,
          candidateLimit: 5,
          truncated: false,
        },
      }),
    );
    await openDetail();
    await openComposer();
    changeValue(titleInput(), "批量导出");
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });
    await screen.findByRole("region", { name: "查重预览" });
    expect(screen.getByText("未发现相似需求。确认后才会创建新记录。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "仍然创建需求" })).toBeNull();
    const confirm = within(composer()).getByRole("button", { name: "确认创建需求" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
  });

  it("开发项目：查重结果不属于当前项目时按失败处理，不给确认按钮", async () => {
    previewLifecycleIssue.mockResolvedValue(makePreview({ planningProjectId: "plan-other" }));
    await openDetail();
    await openComposer();
    changeValue(titleInput(), "胶囊支持速记");
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });
    const alert = await within(composer()).findByRole("alert");
    expect(alert.textContent).toBe("没创建成功：查重结果不属于当前项目，请重试。");
    expect(screen.queryByRole("region", { name: "查重预览" })).toBeNull();
    expect(within(composer()).getByRole("button", { name: "查重并创建" })).toBeTruthy();
    expect(createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("开发项目：确认创建遇 CONFLICT 清掉预览并提示重新查重，重新查重后可用新令牌创建", async () => {
    previewLifecycleIssue
      .mockResolvedValueOnce(
        makePreview({
          previewToken: "tok-1",
          candidates: [
            { id: "dup-1", revision: 2, title: "已有相似项", kind: "feature", status: "open", priority: "P2", score: 0.7, reason: "" },
          ],
        }),
      )
      .mockResolvedValueOnce(makePreview({ previewToken: "tok-2" }));
    createLifecycleIssue
      .mockRejectedValueOnce(new AppError("预览已过期", { code: "CONFLICT" }))
      .mockResolvedValueOnce(makeCreateResult());

    await openDetail();
    await openComposer();
    changeValue(titleInput(), "胶囊支持速记");
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });
    await screen.findByRole("region", { name: "查重预览" });
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "仍然创建需求" }));
    });

    await waitFor(() => expect(within(composer()).getByRole("alert")).toBeTruthy());
    expect(within(composer()).getByRole("alert").textContent).toBe(
      "没创建成功：预览已过期 请重新查重后再创建。",
    );
    expect(screen.queryByRole("region", { name: "查重预览" })).toBeNull();
    expect(within(composer()).getByRole("button", { name: "查重并创建" })).toBeTruthy();
    expect(titleInput().value).toBe("胶囊支持速记");

    // 不能拿旧令牌重试；再点主按钮是重新查重，拿到新令牌后再确认
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });
    await screen.findByRole("region", { name: "查重预览" });
    expect(previewLifecycleIssue).toHaveBeenCalledTimes(2);
    expect(createLifecycleIssue).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "确认创建需求" }));
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "新建" })).toBeNull());
    expect(createLifecycleIssue).toHaveBeenCalledTimes(2);
    expect(createLifecycleIssue.mock.calls[1][3]).toEqual({ previewToken: "tok-2", confirmed: true });
  });

  it("返回修改 / 改动草案会作废预览；草案不变复用幂等键，改动后换新幂等键", async () => {
    await openDetail();
    await openComposer();
    changeValue(titleInput(), "胶囊支持速记");
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });
    await screen.findByRole("region", { name: "查重预览" });
    const firstRequestId = previewLifecycleIssue.mock.calls[0][2].clientRequestId;

    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "返回修改" }));
    });
    expect(screen.queryByRole("region", { name: "查重预览" })).toBeNull();
    expect(titleInput().value).toBe("胶囊支持速记");

    // 草案未变重试：复用同一个 clientRequestId
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });
    await screen.findByRole("region", { name: "查重预览" });
    expect(previewLifecycleIssue).toHaveBeenCalledTimes(2);
    expect(previewLifecycleIssue.mock.calls[1][2].clientRequestId).toBe(firstRequestId);

    // 改动优先级：作废预览并换新幂等键
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "返回修改" }));
    });
    fireEvent.click(within(composer()).getByRole("button", { name: "P0" }));
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });
    await screen.findByRole("region", { name: "查重预览" });
    const third = previewLifecycleIssue.mock.calls[2][2];
    expect(third.priority).toBe("P0");
    expect(third.clientRequestId).not.toBe(firstRequestId);
  });

  it("Bug 类型：提交 bug、带 Bug 文案与优先级", async () => {
    previewLifecycleIssue.mockResolvedValue(
      makePreview({ scope: { ...makePreview().scope, kind: "bug" } }),
    );
    await openDetail();
    await openComposer();
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("tab", { name: "Bug" }));
    });
    expect(within(composer()).getByPlaceholderText("一句话描述这个 Bug")).toBeTruthy();
    changeValue(titleInput(), "深色主题下图标不可见");
    fireEvent.click(within(composer()).getByRole("button", { name: "P0" }));
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "查重并创建" }));
    });
    await screen.findByRole("region", { name: "查重预览" });
    expect(previewLifecycleIssue.mock.calls[0][2]).toMatchObject({
      kind: "bug",
      title: "深色主题下图标不可见",
      priority: "P0",
    });
    expect(within(composer()).getByText("检查范围：Bug · 未归档工作项")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "确认创建 Bug" }));
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "新建" })).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("已登记 Bug「深色主题下图标不可见」");
  });

  it("非开发项目：需求直接创建，不查重预览；失败如实回显", async () => {
    const general = { ...PROJECT, id: "p9", name: "task dock", kind: "general" };
    projectHubListProjects.mockResolvedValue([general]);
    projectHubGetProject.mockResolvedValue(makeSnapshot({ project: general, planId: "plan-g" }));
    collabIssueCreate.mockResolvedValueOnce(
      makeCreateResult({ issue: makeIssue({ projectId: "plan-g", title: "支持暗色主题" }) }),
    );

    await openDetail("task dock");
    await openComposer();
    changeValue(titleInput(), "支持暗色主题");
    await act(async () => {
      fireEvent.click(within(composer()).getByRole("button", { name: "创建需求" }));
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "新建" })).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("已登记需求「支持暗色主题」");
    expect(previewLifecycleIssue).not.toHaveBeenCalled();
    expect(collabIssueCreate).toHaveBeenCalledWith(
      "plan-g",
      expect.objectContaining({ kind: "feature", title: "支持暗色主题", priority: "P2" }),
    );
    await waitFor(() => expect(projectHubGetProject).toHaveBeenCalledTimes(2));
  });

  it("事项：从事项区新建走 workspace_item_save（带阶段），成功后重读且不触发查重", async () => {
    workspaceItemList.mockResolvedValue({ items: ITEMS });
    workspaceItemSave.mockResolvedValue({ item: { id: "i-new" } });
    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新建事项" }));
    });
    const box = screen.getByRole("region", { name: "新建" });
    expect(within(box).getByPlaceholderText("一句话描述这个事项")).toBeTruthy();
    const submit = within(box).getByRole("button", { name: "新建事项" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    changeValue(within(box).getByLabelText("标题"), "补录交接清单");
    changeValue(within(box).getByPlaceholderText("如：数据链路、Agent 接续"), "数据链路");
    expect(submit.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(submit);
    });

    await waitFor(() => expect(screen.queryByRole("region", { name: "新建" })).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("已新建事项「补录交接清单」");
    expect(workspaceItemSave).toHaveBeenCalledWith({
      projectId: "p1",
      title: "补录交接清单",
      stage: "数据链路",
    });
    expect(previewLifecycleIssue).not.toHaveBeenCalled();
    expect(collabIssueCreate).not.toHaveBeenCalled();
    expect(workspaceItemList).toHaveBeenCalledTimes(2);
  });
});