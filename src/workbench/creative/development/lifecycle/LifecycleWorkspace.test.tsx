// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueDetail } from "../../../../lib/collab";
import type { EntityRef, LifecycleDetail, LifecyclePage, WorkItem } from "../../../../lib/developmentLifecycle";

const api = vi.hoisted(() => ({
  projectHubGetProject: vi.fn(), writeLifecycleIssue: vi.fn(), writeLifecyclePlan: vi.fn(), collabIssueGet: vi.fn(), collabPlanGet: vi.fn(),
  queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(), createLifecycleIssue: vi.fn(), previewLifecycleIssue: vi.fn(),
}));

vi.mock("../../../../lib/developmentLifecycle", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: api.queryLifecycleItems,
  queryLifecycleObject: api.queryLifecycleObject,
  createLifecycleIssue: api.createLifecycleIssue,
  previewLifecycleIssue: api.previewLifecycleIssue,
  writeLifecycleIssue: api.writeLifecycleIssue,
  writeLifecyclePlan: api.writeLifecyclePlan,
}));
vi.mock("../../../../lib/collab", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/collab")>(),
  collabIssueGet: api.collabIssueGet, collabPlanGet: api.collabPlanGet,
}));

vi.mock("../../../../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/bridge")>(),
  projectHubGetProject: api.projectHubGetProject,
}));
import type { ProjectHubSnapshot, WorkspaceProject } from "../../../../lib/bridge";
import ProjectManagementPanel from "../../../ProjectManagementPanel";
import { LifecycleWorkspace } from "./LifecycleWorkspace";

const STAMP = "2026-12-05T12:00:00Z";

function item(root = "root-a", overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    ref: { workspaceProjectId: root, kind: "issue", id: `issue-${root}`, planningProjectId: `plan-${root}` },
    displayKind: "requirement", title: `${root} 的需求`,
    nativeStatus: { namespace: "issue", value: "open", label: "待处理" },
    priority: { namespace: "issue", raw: "P1", label: "P1" }, nativeRevision: 1,
    dueAt: null, archived: false, actions: [], source: { domain: "collab", observedAt: STAMP },
    assignee: null, updatedAt: STAMP, planningProjectTitle: "当前研发计划", ...overrides,
  };
}

function page(root = "root-a", items: WorkItem[] = [item(root)], overrides: Partial<LifecyclePage> = {}): LifecyclePage {
  return {
    workspaceProjectId: root,
    plans: [{ id: `plan-${root}`, title: "当前研发计划", archived: false, active: true }],
    items, coverage: { state: "complete", loaded: items.length, total: items.length, truncated: false, observedAt: STAMP },
    counts: [{ kind: "requirement", total: items.length }], nextCursor: null, readOnly: false, ...overrides,
  };
}

function detail(value: WorkItem, description = "需求正文"): LifecycleDetail {
  return { item: value, description, relations: [], relationsTruncated: false };
}

function issue(ref: EntityRef, title = "需求标题"): Issue {
  return {
    id: ref.id, projectId: ref.planningProjectId!, kind: "feature", title, description: "需求正文",
    impact: "", priority: "P1", status: "open", acceptance: "可追溯到原需求", reproSteps: [],
    expectedResult: null, actualResult: null, environment: null, relatedFiles: [], resolution: "",
    assignee: "", dedupeKey: "", sourceAgent: "", sourceSession: "", source: "human", revision: 1,
    createdBy: "human", updatedBy: "human", createdAt: STAMP, updatedAt: STAMP,
  };
}

function issueDetail(value: Issue): IssueDetail {
  return { issue: value, links: [], evidence: [], plans: [], evidenceCount: 0 };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function workspace(root = "root-a", archived = false, onNotice = vi.fn()) {
  // 生产入口 ProjectManagementPanel 同样以项目根 ID 为 key 隔离整个子工作区。
  return <LifecycleWorkspace key={root} workspaceProjectId={root} active archived={archived}
    onPlans={vi.fn()} onOpenFeature={vi.fn()} onNotice={onNotice} />;
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  api.previewLifecycleIssue.mockImplementation(async (root, plan, input) => ({
    previewId: "scoped-preview", workspaceProjectId: root, planningProjectId: plan,
    inputSummary: { kind: input.kind, title: input.title, priority: input.priority },
    duplicateCandidates: [], previewedAt: STAMP, truncated: false,
  }));
  api.projectHubGetProject.mockImplementation(async (id: string): Promise<ProjectHubSnapshot> => ({
    project: { id, name: "研发项目", kind: "development", status: "active", description: "", goal: "", targetDate: null,
      activePlanId: "plan-root-a", createdAt: STAMP, updatedAt: STAMP, revision: 1, phaseCount: 0, taskCount: 0,
      completedTaskCount: 0, capabilityCount: 0, capabilityGapCount: 0, deliverableCount: 0 },
    planId: "plan-root-a", goals: [], phases: [], milestones: [], features: [], capabilities: [], tasks: [],
    deliverables: [], events: [], risks: [],
  }));
  api.queryLifecycleItems.mockImplementation(async ({ workspaceProjectId }: { workspaceProjectId: string }) => page(workspaceProjectId));
  api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => detail(item(ref.workspaceProjectId, { ref })));
  api.collabIssueGet.mockImplementation(async (id: string) => issueDetail(issue({
    workspaceProjectId: "root-a", kind: "issue", id, planningProjectId: "plan-root-a",
  })));
});

afterEach(cleanup);

describe("研发工作项真实工作区用户路径", () => {
  it("从需求直接查看影响 Bug 再返回来源，列表与看板均展示影响范围", async () => {
    const source = item();
    const feature = { ref: { ...source.ref, kind: "feature" as const, id: "csv" }, title: "导出 CSV", status: "in_progress" };
    const bug = { ref: { ...source.ref, id: "encoding" }, title: "中文文件名乱码", status: "resolved" };
    source.requirementTrace = { features: [{ ...feature, bugs: [bug] }], truncated: false };
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [source]));
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) =>
      detail(ref.id === bug.ref.id ? item("root-a", { ref, displayKind: "bug", title: bug.title }) : source));
    const project: WorkspaceProject = {
      id: "root-a", name: "研发项目", kind: "development", status: "active", rootPath: "", rootExists: false,
      devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
      createdAt: STAMP, updatedAt: STAMP,
    };
    render(<ProjectManagementPanel project={project} archived={false} onNotice={vi.fn()} />);
    expect(screen.getByRole("region", { name: "研发管理" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true");
    const user = userEvent.setup();
    const row = await screen.findByRole("group", { name: `${source.title}的功能与 Bug` });
    expect(within(row).getByRole("button", { name: "查看功能：导出 CSV（进行中）" })).toBeTruthy();
    const link = within(row).getByRole("button", { name: "查看 Bug：中文文件名乱码（已修复 · 待验证）" });
    link.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledWith(bug.ref));
    await user.click(within(dialog).getByRole("button", { name: "返回来源对象" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("group", { name: `${source.title}的功能与 Bug` })).toBeTruthy());
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("tab", { name: "看板" }));
    const card = await screen.findByRole("region", { name: "需求工作项" });
    expect(within(card).getByRole("button", { name: "查看 Bug：中文文件名乱码（已修复 · 待验证）" })).toBeTruthy();
  });

  it("部分来源失败明确缺失域与未知数量，其余工作项仍可选择，刷新后恢复完整范围", async () => {
    const feature = item("root-a", { ref: { workspaceProjectId: "root-a", kind: "feature", id: "feature-readable", planningProjectId: "plan-root-a" }, displayKind: "feature", title: "仍可读取的功能" });
    api.queryLifecycleItems.mockResolvedValueOnce(page("root-a", [feature], {
      coverage: { state: "partial", loaded: 1, total: null, truncated: false, observedAt: STAMP, errorCode: "LIFECYCLE_SOURCE_UNAVAILABLE" },
      counts: [{ kind: "requirement", total: null }, { kind: "feature", total: 1 }],
      unavailableSources: [{ kind: "issue", domain: "collab", errorCode: "DATABASE_ERROR", message: "数据库操作失败" }],
    })).mockResolvedValue(page("root-a", [feature]));
    render(workspace());
    expect(await screen.findByText(/需求与 Bug（协作来源）读取失败/)).toBeTruthy();
    expect(screen.getByText(/总数不可用/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "选择功能：仍可读取的功能" }));
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledWith(feature.ref));
    fireEvent.click(screen.getByRole("button", { name: "刷新工作项" }));
    await waitFor(() => expect(screen.queryByText(/需求与 Bug（协作来源）读取失败/)).toBeNull());
  });
  it("同设备按项目和视图恢复搜索与列表滚动，损坏的偏好回到默认值", async () => {
    localStorage.setItem("task-dock:lifecycle:root-b:view:list:filters", '{"type":123}');
    const { rerender } = render(workspace());
    const search = () => screen.getByLabelText("搜索工作项") as HTMLInputElement;
    fireEvent.change(search(), { target: { value: "版本来源" } });
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledWith(expect.objectContaining({ query: "版本来源" })));
    const list = await screen.findByRole("region", { name: /工作项列表，可横向滚动/ });
    list.scrollTop = 97;
    fireEvent.scroll(list);
    fireEvent.click(screen.getByRole("tab", { name: "看板" }));
    expect(search().value).toBe("版本来源");
    fireEvent.change(search(), { target: { value: "看板关键词" } });
    fireEvent.click(screen.getByRole("tab", { name: "列表" }));
    expect(search().value).toBe("版本来源");
    expect((await screen.findByRole("region", { name: /工作项列表，可横向滚动/ })).scrollTop).toBe(97);
    rerender(workspace("root-b"));
    expect(search().value).toBe("");
    rerender(workspace());
    expect(search().value).toBe("版本来源");
    expect((await screen.findByRole("region", { name: /工作项列表，可横向滚动/ })).scrollTop).toBe(97);
  });

  it("沿关系进入同名对象后能按引用返回原需求，并保留原选择和搜索", async () => {
    const first = item();
    const other = item("root-a", { ref: { ...first.ref, id: "other" } });
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => ref.id === first.ref.id
      ? { ...detail(first, "来源正文"), relations: [{ ref: other.ref, relation: "affects", title: "同名对象" }] }
      : detail(other, "目标正文"));
    render(workspace());
    fireEvent.change(screen.getByLabelText("搜索工作项"), { target: { value: "研发" } });
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledWith(expect.objectContaining({ query: "研发" })));
    fireEvent.click(await screen.findByRole("button", { name: "选择功能需求：root-a 的需求" }));
    fireEvent.click(await screen.findByRole("button", { name: "同名对象" }));
    await screen.findByText("目标正文");
    fireEvent.click(screen.getByRole("button", { name: "返回来源对象" }));
    await screen.findByText("来源正文");
    expect(api.queryLifecycleObject).toHaveBeenLastCalledWith(first.ref);
    expect((screen.getByLabelText("搜索工作项") as HTMLInputElement).value).toBe("研发");
  });

  it("翻页后刷新时重新读取已浏览的两页并保留第二页对象", async () => {
    const second = item("root-a", { title: "第二页需求", ref: { ...item().ref, id: "second" } });
    api.queryLifecycleItems.mockImplementation(async ({ cursor }) => cursor ? page("root-a", [second])
      : page("root-a", [item()], { nextCursor: "next" }));
    render(workspace());
    fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
    await screen.findByRole("button", { name: "选择功能需求：第二页需求" });
    fireEvent.click(screen.getByRole("button", { name: "刷新工作项" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledTimes(4));
    expect(await screen.findByRole("button", { name: "选择功能需求：第二页需求" })).toBeTruthy();
  });
  it("解绑恢复请求按精确引用打开历史范围关系图，并消费一次性请求", async () => {
    const ref: EntityRef = { workspaceProjectId: "root-a", kind: "issue", id: "exact-blocker", planningProjectId: "archived-plan" };
    const consumed = vi.fn();
    render(<LifecycleWorkspace workspaceProjectId="root-a" active archived={false} onPlans={vi.fn()}
      onOpenFeature={vi.fn()} onNotice={vi.fn()} focusRequest={{ token: 8, ref }} onFocusConsumed={consumed} />);
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledWith(ref));
    expect(consumed).toHaveBeenCalledWith(8);
    expect(screen.getByRole("tab", { name: "关系图" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("combobox", { name: "工作项范围" }).textContent).toContain("历史计划");
    expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceProjectId: "root-a", planScope: "history" }));
  });
  it("新建需求显式传入用户所选计划，成功后重新读取列表和当前对象详情", async () => {
    const user = userEvent.setup();
    const onNotice = vi.fn();
    const created = item("root-a", {
      ref: { workspaceProjectId: "root-a", kind: "issue", id: "created-issue", planningProjectId: "plan-second" },
      title: "预览文件之间切换", planningProjectTitle: "第二研发计划",
    });
    const plans = [
      { id: "plan-root-a", title: "当前研发计划", archived: false, active: true },
      { id: "plan-second", title: "第二研发计划", archived: false, active: false },
    ];
    api.queryLifecycleItems.mockResolvedValueOnce(page("root-a", [], { plans }))
      .mockResolvedValue(page("root-a", [created], { plans }));
    api.createLifecycleIssue.mockResolvedValue({ issue: issue(created.ref, created.title), duplicateCandidates: [], idempotentReplay: false });
    api.queryLifecycleObject.mockResolvedValue(detail(created, "刚保存的需求说明"));
    api.collabIssueGet.mockResolvedValue(issueDetail(issue(created.ref, created.title)));
    render(workspace("root-a", false, onNotice));

    await user.click(await screen.findByRole("button", { name: "新建需求" }));
    const create = screen.getByRole("dialog", { name: "新建需求" });
    await user.click(within(create).getByRole("combobox", { name: "所属计划" }));
    await user.click(screen.getByRole("option", { name: "第二研发计划" }));
    await user.type(within(create).getByRole("textbox", { name: "标题" }), created.title);
    await user.click(within(create).getByRole("button", { name: "检查相似需求" }));
    const confirm = await within(create).findByRole("button", { name: "仍然创建新需求" });
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    await user.click(confirm);

    await waitFor(() => expect(api.createLifecycleIssue).toHaveBeenCalledWith("root-a", "plan-second",
      expect.objectContaining({ title: created.title, kind: "feature" }),
      { clientRequestId: expect.any(String), previewId: "scoped-preview", confirmed: true }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledWith(created.ref));
    const opened = await screen.findByRole("dialog", { name: created.title });
    expect(within(opened).getByText("刚保存的需求说明")).toBeTruthy();
    expect(onNotice).toHaveBeenCalledWith("ok", "工作项已创建");
  });

  it("打开真实候选详情再关闭，保留创建预览与草稿，并且不写入", async () => {
    const user = userEvent.setup();
    const candidate = item("root-a", { title: "已有相似需求" });
    api.queryLifecycleObject.mockResolvedValue(detail(candidate, "已有需求的真实详情"));
    api.collabIssueGet.mockResolvedValue(issueDetail(issue(candidate.ref, candidate.title)));
    api.previewLifecycleIssue.mockImplementationOnce(async (root, plan, input) => ({
      previewId: "with-candidate", workspaceProjectId: root, planningProjectId: plan,
      inputSummary: { kind: input.kind, title: input.title }, previewedAt: STAMP, truncated: false,
      duplicateCandidates: [{ id: candidate.ref.id, title: candidate.title, kind: "feature",
        status: "open", priority: "p1", score: 0.92, reason: "标题一致", revision: 2 }],
    }));
    render(workspace("root-a", false, vi.fn()));
    await user.click(await screen.findByRole("button", { name: "新建需求" }));
    const create = screen.getByRole("dialog", { name: "新建需求" });
    await user.type(within(create).getByRole("textbox", { name: "标题" }), "我正在填写的原始草稿");
    await user.click(within(create).getByRole("button", { name: "检查相似需求" }));
    await user.click(await within(create).findByRole("button", { name: "查看候选详情：已有相似需求" }));
    const opened = await screen.findByRole("dialog", { name: "已有相似需求" });
    expect(within(opened).getByText("已有需求的真实详情")).toBeTruthy();
    expect(api.queryLifecycleObject).toHaveBeenCalledWith(candidate.ref);
    await user.click(within(opened).getByRole("button", { name: "关闭" }));
    await user.click(within(create).getByRole("button", { name: "返回编辑" }));
    expect((within(create).getByRole("textbox", { name: "标题" }) as HTMLInputElement).value)
      .toBe("我正在填写的原始草稿");
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("两个项目有同名需求时按引用打开，在途保存不能把旧项目的弹窗带回来", async () => {
    const a = item("root-a", { title: "改进检索" });
    const b = item("root-b", { title: a.title });
    const saved = issue({ ...a.ref, id: "created-before-switch" }, "切换前新建");
    const delayed = deferred<{ issue: Issue; duplicateCandidates: []; idempotentReplay: false }>();
    const notice = vi.fn();
    api.createLifecycleIssue.mockReturnValue(delayed.promise);
    api.queryLifecycleItems.mockImplementation(async ({ workspaceProjectId }) =>
      page(workspaceProjectId, [workspaceProjectId === "root-a" ? a : b]));
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) =>
      detail(ref.workspaceProjectId === "root-a" ? a : b, ref.id));
    const { rerender } = render(workspace("root-a", false, notice));
    fireEvent.click(await screen.findByRole("button", { name: "新建需求" }));
    const create = screen.getByRole("dialog", { name: "新建需求" });
    fireEvent.change(within(create).getByRole("textbox", { name: "标题" }), { target: { value: saved.title } });
    fireEvent.click(within(create).getByRole("button", { name: "检查相似需求" }));
    fireEvent.click(await within(create).findByRole("button", { name: "仍然创建新需求" }));
    await waitFor(() => expect(api.createLifecycleIssue).toHaveBeenCalledTimes(1));

    for (const value of [b, a]) {
      rerender(workspace(value.ref.workspaceProjectId, false, notice));
      fireEvent.click(await screen.findByRole("button", { name: "选择功能需求：改进检索" }));
      await screen.findByText(value.ref.id);
      expect(api.queryLifecycleObject).toHaveBeenLastCalledWith(value.ref);
    }
    const reads = api.queryLifecycleItems.mock.calls.length;
    await act(async () => {
      delayed.resolve({ issue: saved, duplicateCandidates: [], idempotentReplay: false });
      await delayed.promise;
    });
    expect(screen.getByText(a.ref.id)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.queryLifecycleItems).toHaveBeenCalledTimes(reads);
    expect(notice).not.toHaveBeenCalled();
  });

  it("A→B→A 后旧列表、旧详情迟到都不能覆盖新一轮 A 的结果", async () => {
    const original = item("root-a", { title: "首轮 A 需求" });
    const latest = item("root-a", { title: "新一轮 A 需求" });
    const oldA = deferred<LifecyclePage>();
    const oldB = deferred<LifecyclePage>();
    const oldDetailA = deferred<LifecycleDetail>();
    api.queryLifecycleItems.mockResolvedValueOnce(page("root-a", [original]))
      .mockImplementationOnce(() => oldA.promise)
      .mockImplementationOnce(() => oldB.promise)
      .mockResolvedValue(page("root-a", [latest]));
    api.queryLifecycleObject.mockImplementationOnce(() => oldDetailA.promise)
      .mockResolvedValue(detail(latest, "新一轮 A 的准确详情"));
    const { rerender } = render(workspace());
    fireEvent.click(await screen.findByRole("button", { name: "选择功能需求：首轮 A 需求" }));
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "刷新工作项" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledTimes(2));
    rerender(workspace("root-b"));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledTimes(3));
    rerender(workspace("root-a"));
    fireEvent.click(await screen.findByRole("button", { name: "选择功能需求：新一轮 A 需求" }));
    await screen.findByText("新一轮 A 的准确详情");

    await act(async () => {
      oldA.resolve(page("root-a", [item("root-a", { title: "迟到 A 列表" })]));
      oldB.resolve(page("root-b", [item("root-b", { title: "迟到 B 列表" })]));
      oldDetailA.resolve(detail(original, "迟到 A 详情"));
      await Promise.all([oldA.promise, oldB.promise, oldDetailA.promise]);
    });
    expect(screen.getByRole("button", { name: "选择功能需求：新一轮 A 需求" })).toBeTruthy();
    expect(screen.getByText("新一轮 A 的准确详情")).toBeTruthy();
    expect(screen.queryByText("迟到 A 列表")).toBeNull();
    expect(screen.queryByText("迟到 B 列表")).toBeNull();
    expect(screen.queryByText("迟到 A 详情")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("归档项目仍可阅读摘要和完整详情，没有新建或领域写操作入口", async () => {
    const archived = item("root-a", { title: "归档需求", archived: true,
      nativeStatus: { namespace: "issue", value: "archived", label: "已归档" }, actions: [] });
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [archived], { readOnly: true,
      plans: [{ id: "plan-root-a", title: "历史研发计划", archived: true, active: false }] }));
    api.queryLifecycleObject.mockResolvedValue(detail(archived, "归档需求仍然可读"));
    render(workspace("root-a", true));
    fireEvent.click(await screen.findByRole("button", { name: "选择功能需求：归档需求" }));
    await screen.findByText("归档需求仍然可读");
    fireEvent.click(screen.getByRole("button", { name: "打开完整详情" }));
    const opened = await screen.findByRole("dialog", { name: "归档需求" });
    expect(within(opened).getByText("归档需求仍然可读")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新建需求" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新建 Bug" })).toBeNull();
    for (const name of ["编辑", "标记已分诊", "开始处理", "记录修复", "人工验证", "保存"]) {
      expect(within(opened).queryByRole("button", { name })).toBeNull();
    }
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    expect(api.writeLifecyclePlan).not.toHaveBeenCalled();
  });

  it("无右栏宿主时选中对象仍出现详情，完整详情关闭后可返回并恢复焦点", async () => {
    const user = userEvent.setup();
    render(workspace());
    const title = await screen.findByRole("button", { name: "选择功能需求：root-a 的需求" });
    await user.click(title);
    const summary = await screen.findByRole("region", { name: "工作项详情" });
    expect(await within(summary).findByText("需求正文")).toBeTruthy();
    await user.click(within(summary).getByRole("button", { name: "打开完整详情" }));
    const opened = await screen.findByRole("dialog", { name: "root-a 的需求" });
    await user.click(within(opened).getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(within(summary).getByRole("button", { name: "返回工作项" }));
    expect(screen.queryByRole("region", { name: "工作项详情" })).toBeNull();
    expect(document.activeElement).toBe(title);
    expect(screen.getByRole("button", { name: "选择功能需求：root-a 的需求" })).toBe(title);
  });

  it("看板修复动作先收集说明并确认，专门 IPC 使用新读取的 revision；失败保留原列和输入", async () => {
    const user = userEvent.setup();
    const bug = item("root-a", { displayKind: "bug", title: "占位线被拖拽图标挡住", nativeRevision: 3,
      nativeStatus: { namespace: "issue", value: "in_progress", label: "进行中" },
      actions: [{ id: "resolve", enabled: true }] });
    const latest = { ...bug, nativeRevision: 9 };
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [bug]));
    api.queryLifecycleObject.mockResolvedValue(detail(latest));
    api.collabIssueGet.mockResolvedValue(issueDetail({ ...issue(bug.ref, bug.title), kind: "bug", status: "in_progress", revision: 9 }));
    api.writeLifecycleIssue.mockRejectedValue(new Error("写入服务暂不可用"));
    render(workspace());

    await user.click(await screen.findByRole("combobox", { name: "工作项类型" }));
    await user.click(screen.getByRole("option", { name: "Bug" }));
    await user.click(screen.getByRole("tab", { name: "看板" }));
    const source = await screen.findByRole("region", { name: "进行中工作项" });
    const title = within(source).getByRole("button", { name: "选择Bug：占位线被拖拽图标挡住" });
    const target = screen.getByRole("region", { name: "已解决工作项" });
    await user.click(within(source).getByRole("button", { name: "记录修复" }));
    const action = await screen.findByRole("dialog", { name: "记录修复" });
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    const confirm = within(action).getByRole("button", { name: "确认" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    const resolution = within(action).getByRole("textbox", { name: "修复说明" });
    await user.type(resolution, "缩小拖拽预览并把落点线移到卡片外部");
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    await user.click(confirm);

    await waitFor(() => expect(api.writeLifecycleIssue).toHaveBeenCalledWith(bug.ref, 9, {
      kind: "resolve", resolution: "缩小拖拽预览并把落点线移到卡片外部",
    }));
    expect(await within(action).findByRole("alert")).toHaveProperty("textContent", "写入服务暂不可用");
    expect((resolution as HTMLTextAreaElement).value).toBe("缩小拖拽预览并把落点线移到卡片外部");
    expect(title.closest(".dwl-board-column")).toBe(source);
    expect(within(target).queryByRole("button", { name: `选择Bug：${bug.title}` })).toBeNull();
    expect(api.writeLifecyclePlan).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "记录修复" })).toBeNull());
    expect(screen.getByRole("dialog", { name: bug.title })).toBeTruthy();
  });

  it("看板动作确认成功后重读权威状态，关闭动作表单且不会再次自动弹出", async () => {
    const user = userEvent.setup();
    const pending = item("root-a", { displayKind: "bug", title: "待开始的 Bug", nativeRevision: 5,
      actions: [{ id: "start", enabled: true }] });
    const started = { ...pending, nativeRevision: 6,
      nativeStatus: { namespace: "issue", value: "in_progress", label: "进行中" }, actions: [] };
    let written = false;
    api.queryLifecycleItems.mockImplementation(async () => page("root-a", [written ? started : pending]));
    api.queryLifecycleObject.mockImplementation(async () => detail(written ? started : pending));
    api.writeLifecycleIssue.mockImplementation(async () => {
      written = true;
      return { ...issue(pending.ref, pending.title), kind: "bug", status: "in_progress", revision: 6 };
    });
    render(workspace());
    await user.click(await screen.findByRole("combobox", { name: "工作项类型" }));
    await user.click(screen.getByRole("option", { name: "Bug" }));
    await user.click(screen.getByRole("tab", { name: "看板" }));
    await user.click(await screen.findByRole("button", { name: "开始处理" }));
    const action = await screen.findByRole("dialog", { name: "开始处理" });
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    const readsBefore = api.queryLifecycleItems.mock.calls.length;
    await user.click(within(action).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(api.writeLifecycleIssue).toHaveBeenCalledWith(pending.ref, 5, { kind: "start" }));
    await waitFor(() => expect(api.queryLifecycleItems.mock.calls.length).toBeGreaterThan(readsBefore));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "开始处理" })).toBeNull());
    const current = screen.getByRole("region", { name: "进行中工作项" });
    expect(within(current).getByRole("button", { name: "选择Bug：待开始的 Bug" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "待处理工作项" })).queryByRole("button", {
      name: "选择Bug：待开始的 Bug",
    })).toBeNull();
    expect(api.writeLifecycleIssue).toHaveBeenCalledTimes(1);
  });
});
