// @vitest-environment jsdom
import { act, cleanup, fireEvent, render as renderRTL, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeatureTaskLinks } from "../../../../components/roadmap/FeatureTaskLinks";
import { createFeatureTaskRecoveryStore, FeatureTaskRecoveryStoreContext } from "../../../../components/roadmap/featureTaskCreationPending";
import { AppError } from "../../../../lib/errors";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { useUiStore } from "../../../../store/useUiStore";
import { useTasksStore } from "../../../../store/useTasksStore";
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";
import { LifecycleWorkspace } from "./LifecycleWorkspace";
import { lifecycleItem, lifecyclePage } from "./lifecycleFixtures.testHelpers";
import { planningDetail, planningFeature } from "./featurePlanningFixtures.testHelpers";

const api = vi.hoisted(() => ({
  createFeatureTask: vi.fn(), listFeatureTaskLinks: vi.fn(), fetchTask: vi.fn(), queryLifecycleObject: vi.fn(), queryLifecycleItems: vi.fn(),
}));
vi.mock("../../../../lib/featureTaskLinks", async (original) => ({
  ...await original<typeof import("../../../../lib/featureTaskLinks")>(),
  createFeatureTask: api.createFeatureTask, listFeatureTaskLinks: api.listFeatureTaskLinks,
}));
vi.mock("../../../../lib/bridge", async (original) => ({
  ...await original<typeof import("../../../../lib/bridge")>(), fetchTask: api.fetchTask,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleObject: api.queryLifecycleObject, queryLifecycleItems: api.queryLifecycleItems,
}));
vi.mock("../../../../lib/developmentFeatureDesign", () => ({
  queryFeatureDesigns: async () => ({ items: [], page: 1, pageSize: 10, total: 0, truncated: false }),
}));

const scope = { workspaceProjectId: "root-a", planningProjectId: "plan-b", featureId: "feature-b" };
const item = planningFeature(scope.featureId, scope.planningProjectId, { nativeRevision: 7 });
const card = { workspaceProjectId: scope.workspaceProjectId, planId: scope.planningProjectId,
  planningProjectTitle: "下期研发计划", featureId: scope.featureId, featureTitle: item.title, featureRevision: 7, readOnly: false };
const detail = { detail: planningDetail({ item }), readOnly: false, onClose: vi.fn(), onChanged: vi.fn(), onSelect: vi.fn() };
const receipt = { taskId: "new-task", linkId: "new-link", replayed: false };
const title = "验证导出中文文件名";
const openContext = vi.fn();
const originalOpen = useUiStore.getState().openContext;
const originalRefresh = useTasksStore.getState().refresh;
const refreshTasks = vi.fn(async () => {});
// A test case models one independent WebView session. Within a case the
// provider survives rerenders, portal closes and entrance switches.
let session = createFeatureTaskRecoveryStore();
function render(ui: ReactNode) {
  return renderRTL(ui, { wrapper: ({ children }) =>
    <FeatureTaskRecoveryStoreContext.Provider value={session}>{children}</FeatureTaskRecoveryStoreContext.Provider> });
}
beforeEach(() => {
  session = createFeatureTaskRecoveryStore();
  vi.resetAllMocks();
  localStorage.clear();
  useUiStore.setState({ openContext });
  useTasksStore.setState({ refresh: refreshTasks });
  api.listFeatureTaskLinks.mockResolvedValue([]);
  api.createFeatureTask.mockResolvedValue(receipt);
});
afterEach(() => {
  cleanup();
  useUiStore.setState({ openContext: originalOpen });
  useTasksStore.setState({ refresh: originalRefresh });
});

async function openDialog() {
  await userEvent.click(screen.getByRole("button", { name: "拆分任务" }));
  const dialog = within(await screen.findByRole("dialog", { name: "拆分研发任务" }));
  fireEvent.change(dialog.getByRole("textbox", { name: "任务标题" }), { target: { value: title } });
  return dialog;
}

describe("从规划功能拆分研发任务", () => {
  it("工作项刷新不卸载成功回执，查看新任务后能返回原功能核对关联", async () => {
    const task = { ...lifecycleItem("task", receipt.taskId, title),
      ref: { ...item.ref, kind: "task" as const, id: receipt.taskId } };
    let saved = false;
    api.queryLifecycleItems.mockImplementation(async () => ({
      ...lifecyclePage(saved ? [item, task] : [item]),
      plans: [{ id: "plan-b", title: "下期研发计划", active: false, archived: false }],
    }));
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => {
      if (ref.id === task.ref.id) return planningDetail({ item: task, description: "核对任务正文" });
      return planningDetail({ item, relations: saved ? [{ ref: task.ref, title, relation: "implements" }] : [] });
    });
    api.createFeatureTask.mockImplementation(async () => { saved = true; return receipt; });
    render(<LifecycleWorkspace workspaceProjectId={scope.workspaceProjectId} active archived={false}
      onPlans={vi.fn()} onOpenFeature={vi.fn()} onNotice={vi.fn()} focusRequest={{ token: 1, ref: item.ref, fullDetail: true }} />);
    await screen.findByRole("dialog", { name: item.title });
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    const success = within(await screen.findByRole("dialog", { name: "已创建并关联任务" }));
    expect(success.getByText(title)).toBeTruthy();
    expect(success.getByText(/new-task/)).toBeTruthy();
    await userEvent.click(success.getByRole("button", { name: "打开任务详情" }));
    const opened = within(await screen.findByRole("dialog", { name: title }));
    expect(api.queryLifecycleObject).toHaveBeenCalledWith(task.ref);
    expect(opened.getByText("核对任务正文")).toBeTruthy();
    await userEvent.click(opened.getByRole("button", { name: "返回来源对象" }));
    const returned = within(await screen.findByRole("dialog", { name: item.title }));
    expect(returned.getByRole("button", { name: title })).toBeTruthy();
    expect(api.createFeatureTask).toHaveBeenCalledOnce();
  });

  it("规划入口保留非当前计划，确认后重读关联，按真实任务 ID 打开详情", async () => {
    const task = { id: receipt.taskId, title, status: "pending", priority: 2 };
    api.fetchTask.mockResolvedValue(task);
    api.listFeatureTaskLinks.mockResolvedValueOnce([]).mockResolvedValue([{
      id: receipt.linkId, workspace_project_id: scope.workspaceProjectId, feature_id: scope.featureId,
      task_id: task.id, relation: "tests", task_title: title, task_status: "pending", task_priority: 2, task_due_at: null,
    }]);
    render(<FeatureTaskLinks {...card} />);
    await screen.findByText("暂无关联研发任务。");
    const dialog = await openDialog();
    expect(dialog.getByText(/下期研发计划/)).toBeTruthy();
    expect(dialog.getByText(/中文文件导出/)).toBeTruthy();
    fireEvent.change(dialog.getByRole("textbox", { name: "任务说明" }), { target: { value: "验证 UTF-8" } });
    await userEvent.click(dialog.getByRole("combobox", { name: "任务关系" }));
    await userEvent.click(await screen.findByRole("option", { name: "测试任务" }));
    expect(api.createFeatureTask).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    const open = await screen.findByRole("button", { name: "打开任务详情" });
    expect(api.createFeatureTask.mock.calls).toEqual([[{ ...scope, expectedFeatureRevision: 7,
      title, description: "验证 UTF-8", priority: 2, relation: "tests", operationId: expect.any(String) }]]);
    expect(api.fetchTask).not.toHaveBeenCalled();
    await userEvent.click(open);
    await waitFor(() => expect(openContext).toHaveBeenCalledWith(task, scope.workspaceProjectId));
    expect(api.fetchTask).toHaveBeenCalledWith(task.id);
    expect(await screen.findByRole("button", { name: "打开任务详情：" + title })).toBeTruthy();
  });

  it("统一详情提交中防连点，未知结果只能用原请求重试，重放后仅刷新一次", async () => {
    let reject!: (error: Error) => void;
    api.createFeatureTask.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }))
      .mockResolvedValueOnce({ ...receipt, replayed: true });
    render(<LifecycleObjectDetail {...detail} />);
    const dialog = await openDialog();
    const submit = dialog.getByRole("button", { name: "创建并关联" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(api.createFeatureTask).toHaveBeenCalledOnce();
    await act(async () => { reject(new Error("响应丢失")); });
    const retry = await dialog.findByRole("button", { name: "重试原请求" });
    expect(dialog.getByDisplayValue(title).hasAttribute("disabled")).toBe(true);
    expect(detail.onChanged).not.toHaveBeenCalled();
    const first = { ...api.createFeatureTask.mock.calls[0][0] };
    expect(first.operationId).toBeTruthy();
    expect(first).toMatchObject({ ...scope, expectedFeatureRevision: 7, title, relation: "implements" });
    await userEvent.click(retry);
    const open = await screen.findByRole("button", { name: "打开任务详情" });
    expect(api.createFeatureTask.mock.calls).toEqual([[first], [first]]);
    expect(refreshTasks).toHaveBeenCalledOnce();
    expect(detail.onChanged).not.toHaveBeenCalled();
    expect(detail.onSelect).not.toHaveBeenCalled();
    await userEvent.click(open);
    expect(detail.onChanged).toHaveBeenCalledOnce();
    expect(detail.onSelect).toHaveBeenCalledWith({ workspaceProjectId: scope.workspaceProjectId,
      planningProjectId: scope.planningProjectId, id: receipt.taskId, kind: "task" });
  });

  it.each(["NOT_FOUND", "PERMISSION_DENIED", "CONFLICT"] as const)("结果未知后原请求被拒绝（%s），返回核对，不能继续盲重试", async code => {
    api.createFeatureTask.mockRejectedValueOnce(new Error("连接中断"))
      .mockRejectedValueOnce(new AppError("原关联不可用", { code }));
    render(<LifecycleObjectDetail {...detail} />);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    await userEvent.click(await dialog.findByRole("button", { name: "重试原请求" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("请返回功能核对");
    expect(dialog.queryByRole("button", { name: /重试原请求|创建并关联/ })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "返回功能核对" }));
    expect(detail.onChanged).toHaveBeenCalledOnce();
    expect(refreshTasks).not.toHaveBeenCalled();
    expect(api.createFeatureTask).toHaveBeenCalledTimes(2);
  });

  it("功能版本冲突时保留草稿，重新核对后才允许确认新版本", async () => {
    api.createFeatureTask.mockRejectedValueOnce(new AppError("功能已变更", { code: "CONFLICT" }));
    api.queryLifecycleObject.mockResolvedValue(planningDetail({ item: { ...item, nativeRevision: 8 } }));
    render(<LifecycleObjectDetail {...detail} />);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    const recheck = await dialog.findByRole("button", { name: "重新核对功能" });
    await userEvent.click(recheck);
    const confirm = await dialog.findByRole("button", { name: "创建并关联" });
    // Chromium 的默认提交动作发生在 click 之后，原核对按钮必须已退出表单。
    expect(recheck.isConnected).toBe(false);
    expect(api.createFeatureTask).toHaveBeenCalledOnce();
    expect(dialog.getByDisplayValue(title)).toBeTruthy();
    await userEvent.click(confirm);
    await screen.findByRole("button", { name: "打开任务详情" });
    const [[first], [second]] = api.createFeatureTask.mock.calls;
    expect(second).toMatchObject({ ...scope, title, expectedFeatureRevision: 8 });
    expect(second.operationId).not.toEqual(first.operationId);
  });

  it("切换项目后丢弃迟到回执，归档和缺少版本的功能不提供拆分", async () => {
    let resolve!: (value: typeof receipt) => void;
    api.createFeatureTask.mockReturnValueOnce(new Promise(resolveTask => { resolve = resolveTask; }));
    const view = render(<FeatureTaskLinks {...card} />);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    view.rerender(<FeatureTaskLinks {...card} workspaceProjectId="root-b" planId="other" featureId="other" readOnly />);
    await act(() => { resolve(receipt); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.listFeatureTaskLinks.mock.calls).toEqual([["root-a", "feature-b"], ["root-b", "other"]]);
    const split = () => screen.queryByRole("button", { name: "拆分任务" });
    expect(split()).toBeNull();
    view.rerender(<FeatureTaskLinks {...card} featureRevision={undefined} />);
    expect(split()).toBeNull();
    view.rerender(<LifecycleObjectDetail {...detail} plans={[{ id: "plan-b", title: "下期研发计划", active: false, archived: true }]} />);
    expect(split()).toBeNull();
    view.rerender(<LifecycleObjectDetail {...detail} readOnly />);
    expect(split()).toBeNull();
  });
});
