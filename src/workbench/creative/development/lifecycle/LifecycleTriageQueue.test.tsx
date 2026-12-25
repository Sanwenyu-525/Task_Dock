// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue } from "../../../../lib/collab";
import type { EntityRef, LifecycleDetail, LifecyclePage, LifecycleRequest, WorkItem } from "../../../../lib/developmentLifecycle";
import { FIXTURE_TIME, lifecycleItem, lifecyclePage } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(), collabIssueGet: vi.fn(), writeLifecycleIssue: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: api.queryLifecycleItems, queryLifecycleObject: api.queryLifecycleObject,
  writeLifecycleIssue: api.writeLifecycleIssue,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet,
}));
import { LifecycleWorkspace } from "./LifecycleWorkspace";

function item(root = "root-a", overrides: Partial<WorkItem> = {}): WorkItem {
  return { ...lifecycleItem(), ref: { workspaceProjectId: root, planningProjectId: `plan-${root}`, kind: "issue", id: `issue-${root}` },
    title: `${root} 待分诊需求`, actions: [{ id: "triage", enabled: true }], ...overrides };
}

function page(root = "root-a", items = [item(root)], overrides: Partial<LifecyclePage> = {}): LifecyclePage {
  return { ...lifecyclePage(items), workspaceProjectId: root, plans: [
    { id: `plan-${root}`, title: `${root} 当前计划`, archived: false, active: true },
    { id: `history-${root}`, title: `${root} 历史计划`, archived: true, active: false },
  ], ...overrides };
}

function detail(value = item()): LifecycleDetail {
  return { item: value, description: "录入时保留的需求正文", relations: [], relationsTruncated: false,
    triageHistory: { state: "ready", entries: [], truncated: false } };
}

function issue(value = item()): Issue {
  return { id: value.ref.id, projectId: value.ref.planningProjectId!, kind: "feature", title: value.title,
    description: "录入时保留的需求正文", impact: "", priority: "P1", status: value.nativeStatus.value, acceptance: "原始验收要求",
    reproSteps: [], expectedResult: null, actualResult: null, environment: null, relatedFiles: [], resolution: "",
    assignee: "", dedupeKey: "", sourceAgent: "", sourceSession: "", source: "human", revision: Number(value.nativeRevision),
    createdBy: "human", updatedBy: "human", createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME };
}

function workspace(root = "root-a") {
  return <LifecycleWorkspace key={root} workspaceProjectId={root} active archived={false}
    onPlans={vi.fn()} onOpenFeature={vi.fn()} onNotice={vi.fn()} />;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function chooseWorkView(label: string) {
  await userEvent.click(screen.getByRole("combobox", { name: "工作项视图" }));
  await userEvent.click(await screen.findByRole("option", { name: label }));
}

async function triage() {
  await chooseWorkView("待分诊");
  await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ typeFilter: "triage" })));
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => page(request.workspaceProjectId));
  api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => detail(item(ref.workspaceProjectId, { ref })));
  api.collabIssueGet.mockImplementation(async (id: string) => ({ issue: issue(item("root-a", { ref: { ...item().ref, id } })),
    evidence: [], links: [], plans: [], evidenceCount: 0 }));
});
afterEach(cleanup);

describe("待分诊队列的真实查询和范围", () => {
  it("入口直接传 triage contract，队列隐藏未加载的追溯反馈且需求和 Bug 保留详情引用", async () => {
    const bug = item("root-a", { ref: { ...item().ref, id: "bug-a" }, displayKind: "bug", title: "预览切换后文件名错误" });
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => page(request.workspaceProjectId, [item(), bug]));
    render(workspace());
    expect(await screen.findByText("功能与 Bug 关联暂不可用")).toBeTruthy();
    expect(screen.getByRole("table").classList.contains("dwl-table--triage")).toBe(false);
    await triage();
    expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceProjectId: "root-a",
      typeFilter: "triage", planScope: "project" }));
    const request = api.queryLifecycleItems.mock.calls.at(-1)![0] as LifecycleRequest;
    expect(request.statusFilter).toBeUndefined();
    expect(request.priorityFilter).toBeUndefined();
    expect(screen.queryByRole("combobox", { name: "工作项类型" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "工作项状态" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "工作项优先级" })).toBeNull();
    expect(await screen.findByRole("button", { name: "选择功能需求：root-a 待分诊需求" })).toBeTruthy();
    expect(screen.getByRole("table").classList.contains("dwl-table--triage")).toBe(true);
    expect(screen.queryByText("功能与 Bug 关联暂不可用")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "选择Bug：预览切换后文件名错误" }));
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenLastCalledWith(bug.ref));
  });

  it("切换当前计划和指定历史计划均随 triage 请求传递，不写入其他计划", async () => {
    const user = userEvent.setup();
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) =>
      page(request.workspaceProjectId, request.planningProjectId === "history-root-a" ? [] : [item(request.workspaceProjectId)]));
    render(workspace());
    await triage();
    await user.click(screen.getByRole("button", { name: /^筛选/ }));
    await user.click(await screen.findByRole("combobox", { name: "工作项范围" }));
    await user.click(screen.getByRole("option", { name: "当前计划" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceProjectId: "root-a", typeFilter: "triage", planScope: "current",
    })));
    expect((api.queryLifecycleItems.mock.calls.at(-1)![0] as LifecycleRequest).planningProjectId).toBeUndefined();
    await user.click(screen.getByRole("combobox", { name: "工作项范围" }));
    await user.click(screen.getByRole("option", { name: "历史计划（队列不含归档）" }));
    await user.click(screen.getByRole("combobox", { name: "历史计划" }));
    await user.click(screen.getByRole("option", { name: "root-a 历史计划（已归档）" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceProjectId: "root-a", typeFilter: "triage", planScope: "history", planningProjectId: "history-root-a",
    })));
    expect(await screen.findByText(/这个计划已归档/)).toBeTruthy();
    expect(screen.queryByText("root-a 待分诊需求")).toBeNull();
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
  });

  it("退出待分诊恢复普通列表的搜索、对象、状态、优先级及计划范围", async () => {
    localStorage.setItem("task-dock:lifecycle:root-a:view:list:filters", JSON.stringify({
      planScope: "history", planningProjectId: "history-root-a", query: "列表原关键词", type: "bug", status: "issue:open", priority: "issue:P2",
    }));
    render(workspace());
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ query: "列表原关键词", typeFilter: "bug" })));
    await triage();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作项" }), { target: { value: "待分诊独立关键词" } });
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ typeFilter: "triage", query: "待分诊独立关键词" })));
    await chooseWorkView("列表");
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceProjectId: "root-a", typeFilter: "bug", query: "列表原关键词", statusFilter: "issue:open", priorityFilter: "issue:P2",
      planScope: "history", planningProjectId: "history-root-a",
    })));
    expect(screen.getByRole("textbox", { name: "搜索工作项" })).toHaveProperty("value", "列表原关键词");
    await triage();
    expect(screen.getByRole("textbox", { name: "搜索工作项" })).toHaveProperty("value", "待分诊独立关键词");
  });

  it("完整成功空队列与搜索无匹配分别提供可理解的空态", async () => {
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => page(request.workspaceProjectId, []));
    render(workspace());
    await triage();
    expect(await screen.findByText("当前范围暂无待分诊工作项。")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作项" }), { target: { value: "不存在的关键词" } });
    expect(await screen.findByText("当前搜索条件下没有待分诊工作项，可调整搜索或计划范围。")).toBeTruthy();
  });

  it("读取失败不冒充空队列，重试成功后恢复真实工作项", async () => {
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => {
      if (request.typeFilter === "triage") throw new Error("分诊来源暂不可用");
      return page();
    });
    render(workspace());
    await triage();
    expect(await screen.findByText("工作项读取失败")).toBeTruthy();
    expect(screen.queryByText("当前范围暂无待分诊工作项。")).toBeNull();
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => page(request.workspaceProjectId));
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "选择功能需求：root-a 待分诊需求" })).toBeTruthy();
    expect(screen.queryByText("工作项读取失败")).toBeNull();
  });

  it("来源部分失败且没有可读项时保留缺失提示，不宣称没有待分诊项", async () => {
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => page(request.workspaceProjectId, [], {
      coverage: { state: "partial", loaded: 0, total: null, truncated: false, observedAt: FIXTURE_TIME },
      unavailableSources: [{ kind: "issue", domain: "collab", errorCode: "DATABASE_ERROR", message: "协作来源读取失败" }],
    }));
    render(workspace());
    await triage();
    expect(await screen.findByText(/需求与 Bug（协作来源）读取失败/)).toBeTruthy();
    expect(screen.queryByText("当前范围暂无待分诊工作项。")).toBeNull();
  });

  it("采纳成功重读当前详情与队列，离开队列的对象仍显示实际决定", async () => {
    let written = false;
    const current = item();
    const accepted = { ...current, nativeRevision: 4, nativeStatus: { namespace: "issue", value: "triaged", label: "已分诊" }, actions: [] };
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => page(request.workspaceProjectId,
      written && request.typeFilter === "triage" ? [] : [current]));
    api.queryLifecycleObject.mockImplementation(async () => written ? { ...detail(accepted), triageHistory: {
      state: "ready", truncated: false, entries: [{ id: "triage-a", action: "triage", priority: "P0", impact: "所有预览文件",
        reason: "优先解决主流程阻断", actor: "维护者", createdAt: FIXTURE_TIME }],
    } } : detail(current));
    api.collabIssueGet.mockImplementation(async () => ({ issue: { ...issue(written ? accepted : current),
      acceptance: written ? "采纳后的当前验收要求" : "原始验收要求" }, evidence: [], links: [], plans: [], evidenceCount: 0 }));
    api.writeLifecycleIssue.mockImplementation(async () => { written = true; return issue(accepted); });
    render(workspace());
    await triage();
    await userEvent.click(await screen.findByRole("button", { name: "选择功能需求：root-a 待分诊需求" }));
    await userEvent.click(await screen.findByRole("button", { name: "打开完整详情" }));
    await userEvent.click(await screen.findByRole("button", { name: "采纳并标记已分诊" }));
    const dialog = screen.getByRole("dialog", { name: "采纳并标记已分诊" });
    await userEvent.click(within(dialog).getByRole("combobox", { name: "优先级" }));
    await userEvent.click(screen.getByRole("option", { name: "P0" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "影响范围" }), { target: { value: "所有预览文件" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "采纳依据" }), { target: { value: "优先解决主流程阻断" } });
    const beforeItems = api.queryLifecycleItems.mock.calls.length;
    const beforeDetails = api.queryLifecycleObject.mock.calls.length;
    await userEvent.click(within(dialog).getByRole("button", { name: "确认采纳" }));
    await waitFor(() => expect(api.queryLifecycleItems.mock.calls.length).toBeGreaterThan(beforeItems));
    await waitFor(() => expect(api.queryLifecycleObject.mock.calls.length).toBeGreaterThan(beforeDetails));
    expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceProjectId: "root-a", typeFilter: "triage" }));
    expect(api.queryLifecycleObject).toHaveBeenLastCalledWith(current.ref);
    const currentDialog = await screen.findByRole("dialog", { name: current.title });
    expect(await within(currentDialog).findByText("采纳后的当前验收要求")).toBeTruthy();
    expect(within(currentDialog).getByRole("region", { name: "分诊记录" }).textContent).toContain("优先解决主流程阻断");
    expect(within(currentDialog).queryByRole("button", { name: "采纳并标记已分诊" })).toBeNull();
  });

  it("切项目后旧队列迟到结果不污染新项目，搜索和详情选择按项目隔离", async () => {
    const pending = deferred<LifecyclePage>();
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) =>
      request.workspaceProjectId === "root-a" && request.typeFilter === "triage" ? pending.promise : page(request.workspaceProjectId));
    const { rerender } = render(workspace());
    await triage();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作项" }), { target: { value: "旧项目关键词" } });
    rerender(workspace("root-b"));
    await triage();
    expect(screen.getByRole("textbox", { name: "搜索工作项" })).toHaveProperty("value", "");
    expect(await screen.findByRole("button", { name: "选择功能需求：root-b 待分诊需求" })).toBeTruthy();
    await act(async () => { pending.resolve(page()); await pending.promise; });
    expect(screen.queryByRole("button", { name: "选择功能需求：root-a 待分诊需求" })).toBeNull();
    expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceProjectId: "root-b", typeFilter: "triage" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
