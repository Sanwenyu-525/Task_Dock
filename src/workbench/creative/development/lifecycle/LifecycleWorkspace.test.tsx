// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueDetail, IssueInput } from "../../../../lib/collab";
import type { EntityRef, LifecycleDetail, LifecyclePage, WorkItem } from "../../../../lib/developmentLifecycle";

const api = vi.hoisted(() => ({
  pool: vi.fn(),
  queryLifecycleRoadmap: vi.fn(), queryLifecycleQuality: vi.fn(), queryLifecycleQualityQueue: vi.fn(), queryLifecycleReleases: vi.fn(),
  queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(), createLifecycleIssue: vi.fn(), previewLifecycleIssue: vi.fn(),
  fetchTask: vi.fn(), projectHubGetProject: vi.fn(), writeLifecycleIssue: vi.fn(), writeLifecyclePlan: vi.fn(), collabIssueGet: vi.fn(), collabPlanGet: vi.fn(),
}));

vi.mock("../../../../lib/errors", async original => {
  const errors = await original<typeof import("../../../../lib/errors")>();
  return { ...errors, invokeCommand: (cmd: string, args: Record<string, unknown>) =>
    cmd === "development_issue_pool" ? api.pool(args) : errors.invokeCommand(cmd, args) };
});
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(),
  queryLifecycleRoadmap: api.queryLifecycleRoadmap,
  queryLifecycleQuality: api.queryLifecycleQuality, queryLifecycleQualityQueue: api.queryLifecycleQualityQueue,
  queryLifecycleReleases: api.queryLifecycleReleases,
}));
vi.mock("../../../../lib/developmentLifecycle", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: api.queryLifecycleItems,
  queryLifecycleObject: api.queryLifecycleObject,
  previewLifecycleIssue: api.previewLifecycleIssue,
  createLifecycleIssue: api.createLifecycleIssue,
  writeLifecycleIssue: api.writeLifecycleIssue,
  writeLifecyclePlan: api.writeLifecyclePlan,
}));
vi.mock("../../../../lib/collab", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/collab")>(),
  collabIssueGet: api.collabIssueGet, collabPlanGet: api.collabPlanGet,
}));

vi.mock("../../../../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/bridge")>(),
  fetchTask: api.fetchTask,
  projectHubGetProject: api.projectHubGetProject,
}));
import type { ProjectHubDeliverable, ProjectHubSnapshot, WorkspaceProject } from "../../../../lib/bridge";
import ProjectManagementPanel, { consumeManagementViewRequest, type ProjectManagementView,
  type ProjectManagementViewRequest } from "../../../ProjectManagementPanel";
import { useUiStore } from "../../../../store/useUiStore";
import { lifecycleItem, lifecycleQuality } from "./lifecycleFixtures.testHelpers";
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

/** 已验收交付物：验证「交付与验收 → 版本与发布」的入口与只读边界。 */
function deliverable(patch: Partial<ProjectHubDeliverable> = {}): ProjectHubDeliverable {
  return {
    id: "deliverable-a", title: "验收通过的登录文档", kind: "document", status: "accepted",
    phaseId: null, targetPath: "docs/login.md", externalUrl: "", evidence: "docs/login.md",
    producedAt: STAMP, acceptedAt: STAMP, submittedAt: STAMP, reviewNote: "已核对导出步骤",
    rejectReason: "", rejectedAt: null, revision: 3, ...patch,
  };
}

function projectSnapshot(id: string, deliverables: readonly ProjectHubDeliverable[] = []): ProjectHubSnapshot {
  return {
    project: { id, name: "研发项目", kind: "development", status: "active", description: "", goal: "",
      targetDate: null, activePlanId: "plan-root-a", createdAt: STAMP, updatedAt: STAMP, revision: 1,
      phaseCount: 0, taskCount: 0, completedTaskCount: 0, capabilityCount: 0, capabilityGapCount: 0,
      deliverableCount: deliverables.length },
    planId: "plan-root-a", goals: [], phases: [], milestones: [], features: [], capabilities: [],
    tasks: [], deliverables: [...deliverables], events: [], risks: [],
  };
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

async function chooseWorkView(label: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: "工作项视图" }));
  await user.click(await screen.findByRole("option", { name: label }));
}

async function openWorkFilters(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^筛选/ }));
  await screen.findByRole("combobox", { name: "工作项范围" });
}

function workspace(root = "root-a", archived = false, onNotice = vi.fn()) {
  // 生产入口 ProjectManagementPanel 同样以项目根 ID 为 key 隔离整个子工作区。
  return <LifecycleWorkspace key={root} workspaceProjectId={root} active archived={archived}
    onPlans={vi.fn()} onOpenFeature={vi.fn()} onNotice={onNotice} />;
}

function managementProject(patch: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    id: "root-a", name: "研发项目", kind: "development", status: "active", rootPath: "", rootExists: false,
    devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
    createdAt: STAMP, updatedAt: STAMP, ...patch,
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  api.queryLifecycleQualityQueue.mockResolvedValue({ features: [], total: 0, truncated: false });
  api.queryLifecycleQuality.mockImplementation(async () => new Promise(() => {}));
  api.queryLifecycleReleases.mockResolvedValue({ releases: [], deliverables: [], builds: [], truncated: false, readOnly: false, nextBeforeId: null });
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
  api.previewLifecycleIssue.mockImplementation(async (workspaceProjectId: string, planningProjectId: string, input: IssueInput) => ({
    workspaceProjectId, planningProjectId, inputDigest: "input-digest", candidateDigest: "candidate-digest",
    previewToken: "checked-issue-preview", previewedAt: STAMP, expiresAt: "2099-12-08T08:10:00Z", candidates: [],
    scope: { samePlanningProject: true, kind: input.kind, includeArchived: false,
      total: 0, scanned: 0, scanLimit: 40, candidateLimit: 8, truncated: false },
  }));
});

afterEach(cleanup);

describe("研发工作项真实工作区用户路径", () => {
  it("需求池打开详情后从返回按钮或 Esc 回原队列，重读状态并恢复焦点", async () => {
    const user = userEvent.setup();
    const { ref } = item();
    const row = { id: ref.id, planId: ref.planningProjectId, planTitle: "研发计划", title: "池中需求",
      kind: "feature", status: "open", priority: "P1", updatedAt: STAMP, tracking: { tags: [] } };
    api.pool.mockResolvedValue({ rows: [row], total: 1, readOnly: false });
    render(workspace());
    await user.click(screen.getByRole("button", { name: "需求池与 Bug" }));
    await user.type(screen.getByLabelText("搜索需求池"), "池中需求{Enter}");
    for (const escape of [false, true]) {
      await user.click(await screen.findByRole("button", { name: row.title }));
      const back = await screen.findByRole("button", { name: "返回需求池与 Bug" });
      expect(document.querySelectorAll(".ui-dialog-mask")).toHaveLength(1);
      api.pool.mockResolvedValue({ rows: [{ ...row, assignee: "已指派小周" }], total: 1, readOnly: false });
      const count = api.pool.mock.calls.length;
      if (escape) await user.keyboard("{Escape}");
      else await user.click(back);
      const trigger = await screen.findByRole("button", { name: row.title });
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(screen.getByText(/已指派小周/)).toBeTruthy();
      expect(api.pool.mock.calls.length).toBeGreaterThan(count);
      expect(api.pool).toHaveBeenLastCalledWith(expect.objectContaining({ filter: expect.objectContaining({ query: row.title }) }));
      expect(screen.getByRole("dialog", { name: "需求池与 Bug" })).toBeTruthy();
    }
  });
  it("研发管理四个一级分段下工作项保留五种视图选择", async () => {
    localStorage.setItem("task-dock:lifecycle:root-a:view:quality:filters", JSON.stringify({
      planScope: "history", planningProjectId: "previous-plan", type: "feature", status: "all", priority: "all", query: "",
    }));
    render(<ProjectManagementPanel project={managementProject()} archived={false} onNotice={vi.fn()} />);
    const management = within(screen.getByRole("region", { name: "研发管理" }));
    const user = userEvent.setup();
    const main = within(management.getByRole("tablist", { name: "研发管理视图" }));
    expect(main.getAllByRole("tab").map(tab => tab.textContent)).toEqual(
      ["工作项", "计划与资源", "交付与质量", "版本与发布"],
    );
    const viewPicker = () => screen.getByRole("combobox", { name: "工作项视图" });
    await user.click(viewPicker());
    const options = screen.getAllByRole("option").map(option => option.textContent);
    expect(options).toEqual(["列表", "待分诊", "看板", "关系图", "路线图"]);
    await user.keyboard("{Escape}");
    await chooseWorkView("看板");
    expect(viewPicker().textContent).toContain("看板");

    const verification = main.getByRole("tab", { name: "交付与质量" });
    await user.click(verification);
    expect(verification.getAttribute("aria-selected")).toBe("true");
    expect(management.queryByRole("combobox", { name: "工作项视图" })).toBeNull();
    // 质量与验收页按需懒加载（LifecycleBusinessPages），jsdom 首次加载可能超过默认 1s 等待。
    expect((await management.findAllByRole("heading", { name: "质量与验收" }, { timeout: 10000 })).length).toBeGreaterThan(0);
    expect(await management.findByRole("region", { name: "交付与验收" })).toBeTruthy();
    expect(document.getElementById(verification.getAttribute("aria-controls")!)?.getAttribute("aria-labelledby")).toBe(verification.id);

    const releases = main.getByRole("tab", { name: "版本与发布" });
    await user.click(releases);
    expect(releases.getAttribute("aria-selected")).toBe("true");
    expect(await management.findByRole("heading", { name: "版本清单与发布记录" })).toBeTruthy();
    await user.click(main.getByRole("tab", { name: "工作项" }));

    expect(viewPicker().textContent).toContain("看板");
  }, 30000);

  it("从旧版本入口偏好进入一级版本页，并仍能恢复最后工作项视图", async () => {
    localStorage.setItem("task-dock:lifecycle:root-a:view", "releases");
    localStorage.setItem("task-dock:lifecycle:root-a:view:lastWorkItemMode", "board");
    render(<ProjectManagementPanel project={managementProject()} archived={false} onNotice={vi.fn()} />);
    expect(screen.getByRole("tab", { name: "版本与发布" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("heading", { name: "版本清单与发布记录" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "工作项视图" })).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "工作项" }));
    expect(screen.getByRole("combobox", { name: "工作项视图" }).textContent).toContain("看板");
  });

  it("外部定位请求只在新 token 时切视图，不覆盖用户后续手动选择", async () => {
    const project = managementProject();
    const onNotice = vi.fn();
    const onViewRequestConsumed = vi.fn();
    const panel = (viewRequest: { token: number; view: ProjectManagementView }) => (
      <ProjectManagementPanel project={project} archived={false} onNotice={onNotice}
        viewRequest={{ ...viewRequest, projectId: project.id }} onViewRequestConsumed={onViewRequestConsumed} />
    );
    const view = render(panel({ token: 1, view: "quality" }));
    const main = within(within(screen.getByRole("region", { name: "研发管理" }))
      .getByRole("tablist", { name: "研发管理视图" }));
    await waitFor(() => expect(main.getByRole("tab", { name: "交付与质量" }).getAttribute("aria-selected")).toBe("true"));
    expect(onViewRequestConsumed).toHaveBeenCalledTimes(1);
    expect(onViewRequestConsumed).toHaveBeenLastCalledWith({ projectId: project.id, token: 1 });
    expect(main.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("false");

    await userEvent.click(main.getByRole("tab", { name: "工作项" }));
    expect(main.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true");

    // 同一 token 的重渲染不是新请求：不得把用户手动切回的视图拉走。
    view.rerender(panel({ token: 1, view: "quality" }));
    expect(main.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true");
    expect(onViewRequestConsumed).toHaveBeenCalledTimes(1);

    view.rerender(panel({ token: 2, view: "releases" }));
    await waitFor(() => expect(main.getByRole("tab", { name: "版本与发布" }).getAttribute("aria-selected")).toBe("true"));
    expect(onViewRequestConsumed).toHaveBeenCalledTimes(2);
    expect(onViewRequestConsumed).toHaveBeenLastCalledWith({ projectId: project.id, token: 2 });
  });

  it("旧确认不得清除后发 token 或另一个项目的同 token，仅精确匹配才消费", () => {
    const old: ProjectManagementViewRequest = { projectId: "root-a", token: 1, view: "quality", qualityFeatureId: "feature-a" };
    const newer: ProjectManagementViewRequest = { ...old, token: 2, view: "releases" };
    const other: ProjectManagementViewRequest = { ...newer, projectId: "root-b" };
    expect(consumeManagementViewRequest(newer, { projectId: old.projectId, token: old.token })).toBe(newer);
    expect(consumeManagementViewRequest(other, { projectId: newer.projectId, token: newer.token })).toBe(other);
    expect(consumeManagementViewRequest(other, { projectId: other.projectId, token: other.token })).toBeNull();
    expect(consumeManagementViewRequest(null, { projectId: other.projectId, token: other.token })).toBeNull();
  });

  it("质量定位请求外层属于本项目但内层功能引用跨项目时不能补成当前项目", async () => {
    const project = managementProject();
    const notice = vi.fn(); const ack = vi.fn();
    const key = `task-dock:lifecycle:${project.id}:managementView`;
    localStorage.setItem(key, "workItems");
    const invalid: ProjectManagementViewRequest = { projectId: project.id, token: 91, view: "quality", qualityFeatureId: "feature-a",
      qualityFeatureRef: { workspaceProjectId: "root-b", kind: "feature", id: "feature-a", planningProjectId: "foreign-plan" } };
    const view = render(<ProjectManagementPanel project={project} archived={false} onNotice={notice}
      viewRequest={invalid} onViewRequestConsumed={ack} />);
    await waitFor(() => expect(ack).toHaveBeenCalledWith({ projectId: project.id, token: invalid.token }));
    expect(notice).toHaveBeenCalledWith("error", expect.stringContaining("属于当前项目及计划"));
    expect(api.queryLifecycleQuality).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true");
    expect(localStorage.getItem(key)).toBe("workItems");
    // 后发真正归属本项目的新定位仍能工作，旧确认未污染临时导航或偏好。
    api.queryLifecycleQuality.mockResolvedValue(lifecycleQuality());
    view.rerender(<ProjectManagementPanel project={project} archived={false} onNotice={notice} onViewRequestConsumed={ack}
      viewRequest={{ ...invalid, token: 92, qualityFeatureRef: { ...invalid.qualityFeatureRef!, workspaceProjectId: project.id, planningProjectId: "plan-root-a" } }} />);
    await waitFor(() => expect(api.queryLifecycleQuality).toHaveBeenCalledWith(project.id, "feature-a"));
    expect(localStorage.getItem(key)).toBe("workItems");
  });

  it("切换项目的首帧拒绝上个项目的外部质量请求，即使两个项目含同一个功能 ID", async () => {
    const first = managementProject();
    const second = managementProject({ id: "root-b", name: "另一研发项目" });
    api.queryLifecycleItems.mockImplementation(async ({ workspaceProjectId }) => page(workspaceProjectId));
    api.queryLifecycleQuality.mockResolvedValue(lifecycleQuality());
    const sameFeatureId = "feature-a";
    const oldRequest = { projectId: first.id, token: 81, view: "quality" as const, qualityFeatureId: sameFeatureId };
    const pref = "task-dock:lifecycle:root-b:managementView";
    localStorage.setItem(pref, "workItems");
    const notice = vi.fn();
    const panel = (project: WorkspaceProject, request: typeof oldRequest) => (
      <ProjectManagementPanel key={project.id} project={project} archived={false} onNotice={notice} viewRequest={request} />
    );
    const view = render(panel(first, oldRequest));
    await waitFor(() => expect(api.queryLifecycleQuality).toHaveBeenCalledWith(first.id, sameFeatureId));
    api.queryLifecycleQuality.mockClear();

    // 壳层清理请求的 effect 尚未执行时，新的 keyed Panel 不得把 A 的功能ID补成 B 的项目。
    view.rerender(panel(second, oldRequest));
    await waitFor(() => expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true"));
    expect(api.queryLifecycleQuality).not.toHaveBeenCalledWith(second.id, sameFeatureId);
    expect(localStorage.getItem(pref)).toBe("workItems");

    // B 的确收到自己的新请求时，同 ID 是合法的，本次临时定位也不污染首选入口。
    view.rerender(panel(second, { ...oldRequest, projectId: second.id, token: 82 }));
    await waitFor(() => expect(api.queryLifecycleQuality).toHaveBeenCalledWith(second.id, sameFeatureId));
    expect(localStorage.getItem(pref)).toBe("workItems");
  });

  it("普通项目仍仅有三个通用业务入口，交付物不出现版本入口", async () => {
    const user = userEvent.setup();
    api.projectHubGetProject.mockImplementation(async (id: string) => projectSnapshot(id, [deliverable()]));
    render(<ProjectManagementPanel project={managementProject({ kind: "general" })} archived={false} onNotice={vi.fn()} />);
    const tabs = within(screen.getByRole("tablist", { name: "项目管理视图" }));
    expect(tabs.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["目标与计划", "能力与资源", "交付与验收"]);
    await user.click(tabs.getByRole("tab", { name: "交付与验收" }));
    const detail = await screen.findByRole("region", { name: "交付物详情" });
    expect(within(detail).queryByRole("button", { name: "带入版本草稿" })).toBeNull();
    expect(within(detail).getByRole("button", { name: "编辑" })).toBeTruthy();
  });

  it("关系图内嵌详情读取失败时显示原因，重试后恢复同一对象", async () => {
    const row = item();
    api.queryLifecycleObject.mockRejectedValueOnce(new Error("详情暂时不可用")).mockResolvedValue(detail(row));
    const user = userEvent.setup();
    render(workspace());
    await screen.findByText(row.title);
    await chooseWorkView("关系图");
    await user.click(await screen.findByRole("combobox", { name: "关系图中心对象" }));
    await user.click(screen.getByRole("option", { name: new RegExp(row.title) }));
    const panel = within(await screen.findByRole("region", { name: "工作项详情" }));
    await panel.findByText("详情暂时不可用");
    expect(panel.queryByRole("button", { name: "打开完整详情" })).toBeNull();
    await user.click(panel.getByRole("button", { name: "重试" }));
    expect(await panel.findByRole("heading", { name: row.title })).toBeTruthy();
    expect(panel.queryByText("详情暂时不可用")).toBeNull();
    expect(api.queryLifecycleObject.mock.calls.map(([ref]) => ref)).toEqual([row.ref, row.ref]);
  });

  it.each(["选择", "展开详情"])("从工作项%s直达验收详情时隐藏工作项筛选，返回待办后恢复", async (entry) => {
    const row = item("root-a", {
      ref: { ...item().ref, kind: "feature", id: "feature-direct" },
      displayKind: "feature", title: "待验收的功能",
    });
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [row]));
    api.queryLifecycleObject.mockResolvedValue(detail(row));
    const user = userEvent.setup();
    render(<ProjectManagementPanel project={managementProject()} archived={false} onNotice={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: new RegExp(entry + ".*待验收的功能") }));
    await user.click(await screen.findByRole("button", { name: "查看质量与验收" }));
    const back = await screen.findByRole("button", { name: "返回验收待办" });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "搜索工作项" })).toBeNull());
    await user.click(back);
    expect(await screen.findByRole("textbox", { name: "搜索工作项" })).toBeTruthy();
  });

  it("没有可写计划时，空列表和看板都只引导去建立计划", async () => {
    const onPlans = vi.fn();
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [], { plans: [] }));
    render(<LifecycleWorkspace workspaceProjectId="root-a" active archived={false}
      onPlans={onPlans} onOpenFeature={vi.fn()} onNotice={vi.fn()} />);
    const user = userEvent.setup();
    await screen.findByText("先建立计划");
    expect(screen.queryByText(/没有匹配的工作项/)).toBeNull();
    await chooseWorkView("看板");
    expect(screen.getAllByText("先建立计划")).toHaveLength(1);
    expect(screen.queryByText(/没有匹配的工作项/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "前往目标与计划" }));
    expect(onPlans).toHaveBeenCalledTimes(1);
  });

  it("没有筛选且还没有任何工作项时，提示从新建需求或 Bug 开始而不是调筛选", async () => {
    api.queryLifecycleItems.mockResolvedValue(page("root-a", []));
    render(workspace());
    await screen.findByText("还没有工作项。点击上方「新建需求」或「新建 Bug」登记第一条。");
    expect(screen.queryByText(/没有匹配的工作项/)).toBeNull();
    await chooseWorkView("看板");
    await screen.findByText("还没有工作项。点击上方「新建需求」或「新建 Bug」登记第一条。");
  });

  it("有可写计划时，筛选不匹配仍显示普通无结果提示", async () => {
    api.queryLifecycleItems.mockImplementation(async ({ query }: { query?: string }) =>
      query === "不存在的工作项" ? page("root-a", []) : page());
    render(workspace());
    await screen.findByText("root-a 的需求");
    fireEvent.change(screen.getByLabelText("搜索工作项"), { target: { value: "不存在的工作项" } });
    await screen.findByText(/没有匹配的工作项/);
    expect(screen.queryByText("先建立计划")).toBeNull();
    await chooseWorkView("看板");
    await screen.findByText(/没有匹配的工作项/);
    expect(screen.queryByText("先建立计划")).toBeNull();
  });

  it("没有可写计划也不隐藏已经可读取的工作项", async () => {
    const readable = item("root-a", { title: "既有项目需求" });
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [readable], { plans: [] }));
    render(workspace());
    await screen.findByText("先建立计划");
    expect(screen.getByRole("button", { name: /选择功能需求：既有项目需求/ })).toBeTruthy();
    await chooseWorkView("看板");
    expect(await screen.findByText(readable.title)).toBeTruthy();
    expect(screen.getByText("先建立计划")).toBeTruthy();
  });

  it.each([
    ["保留详情", false],
    ["关闭详情", true],
  ] as const)("任务来源读取迟到：%s", async (_label, closeBeforeResult) => {
    const ref: EntityRef = { workspaceProjectId: "root-a", planningProjectId: "plan-root-a", kind: "task", id: "task-source" };
    const row = item("root-a", { ref, displayKind: "task", title: "来源读取中的任务" });
    const task = {
      id: ref.id, title: row.title, description: "", priority: 2, status: "pending" as const,
      category: "", tags: [], due_at: null, remind_at: null, advance_minutes: 0, recurrence: null,
      created_at: STAMP, updated_at: STAMP, completed_at: null, linked_agents: 0,
    };
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [row]));
    api.queryLifecycleObject.mockResolvedValue({
      ...detail(row),
      fields: { kind: "task", writableSource: true, task },
    } satisfies LifecycleDetail);
    const pending = deferred<typeof task>();
    api.fetchTask.mockReturnValueOnce(pending.promise);
    const openContext = vi.spyOn(useUiStore.getState(), "openContext").mockImplementation(() => {});
    try {
      render(workspace());
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: `展开详情：${row.title}` }));
      await user.click(await within(screen.getByRole("region", { name: "行内工作项详情" })).findByRole("button", { name: "打开完整详情" }));
      await user.click(await screen.findByRole("button", { name: "打开任务来源与 Agent 记录" }));
      await waitFor(() => expect(api.fetchTask).toHaveBeenCalledWith(ref.id));
      if (closeBeforeResult) {
        await user.keyboard("{Escape}");
        expect(screen.queryByRole("dialog")).toBeNull();
      }
      await act(async () => { pending.resolve(task); await pending.promise; });
      if (closeBeforeResult) expect(openContext).not.toHaveBeenCalled();
      else expect(openContext).toHaveBeenCalledExactlyOnceWith(task, "root-a");
    } finally {
      openContext.mockRestore();
    }
  });

  it("从关系图切到待分诊，不保留旧中心的详情和操作", async () => {
    render(workspace());
    fireEvent.click(await screen.findByRole("button", { name: "选择功能需求：root-a 的需求" }));
    await chooseWorkView("关系图");
    await screen.findByRole("heading", { name: "root-a 的需求" });
    await chooseWorkView("待分诊");
    expect(screen.queryByRole("region", { name: "工作项详情" })).toBeNull();
    expect(screen.queryByRole("button", { name: "添加追溯关系" })).toBeNull();
  });

  it("从关系图切到路线图清除旧中心详情，再选择排期行可查看对应详情", async () => {
    const feature = lifecycleItem("feature", "scheduled", "待验收功能");
    api.queryLifecycleRoadmap.mockResolvedValue({ total: 1, truncated: false, rows: [
      { ...feature.ref, title: feature.title, startAt: null, dueAt: "2026-12-20", dependsOn: [] },
    ] });
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => detail(ref.id === "scheduled" ? feature : item()));
    render(workspace());
    fireEvent.click(await screen.findByRole("button", { name: "选择功能需求：root-a 的需求" }));
    await chooseWorkView("关系图");
    await screen.findByRole("heading", { name: "root-a 的需求" });
    await chooseWorkView("路线图");
    const row = await screen.findByRole("button", { name: "待验收功能" });
    expect(screen.queryByRole("region", { name: "工作项详情" })).toBeNull();
    fireEvent.click(row);
    await screen.findByRole("heading", { name: "待验收功能" });
    expect(api.queryLifecycleObject).toHaveBeenLastCalledWith(feature.ref);
  });

  it("质量返回待办后筛选或切到版本，不再显示旧功能的详情与关联操作", async () => {
    const user = userEvent.setup();
    const feature = lifecycleItem("feature", "feature-a", "验收目标");
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [feature]));
    api.queryLifecycleObject.mockResolvedValue(detail(feature));
    api.queryLifecycleQualityQueue.mockResolvedValue({ features: [{ ...feature, qualityState: "unrecorded" }], total: 1 });
    api.queryLifecycleQuality.mockResolvedValue(lifecycleQuality());
    render(<ProjectManagementPanel project={managementProject()} archived={false} onNotice={vi.fn()} />);
    await user.click(screen.getByRole("tab", { name: "交付与质量" }));
    await user.click(await screen.findByRole("button", { name: "验收目标" }));
    await user.click(await screen.findByRole("button", { name: "返回验收待办" }));
    await user.click(screen.getByRole("combobox", { name: "人工验收状态筛选" }));
    await user.click(screen.getByRole("option", { name: "范围有变化，待复验" }));
    expect(screen.getByText("当前筛选没有匹配的功能")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "工作项" }));
    expect(screen.queryByRole("region", { name: "工作项详情" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "选择功能：验收目标" }));
    await screen.findByRole("button", { name: "添加追溯关系" });
    await user.click(screen.getByRole("tab", { name: "版本与发布" }));
    await screen.findByRole("button", { name: "建立第一份版本清单" });
    expect(screen.queryByRole("region", { name: "工作项详情" })).toBeNull();
  });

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
    await chooseWorkView("看板");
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
    await chooseWorkView("看板");
    expect(search().value).toBe("版本来源");
    fireEvent.change(search(), { target: { value: "看板关键词" } });
    await chooseWorkView("列表");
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

  it("加载更多失败保留已有工作项，重试直接请求同一游标", async () => {
    const second = item("root-a", { title: "第二页需求", ref: { ...item().ref, id: "second" } });
    api.queryLifecycleItems.mockImplementation(async ({ cursor }) => cursor ? page("root-a", [second])
      : page("root-a", [item()], { nextCursor: "next" }));
    render(workspace());
    const more = await screen.findByRole("button", { name: "加载更多" });
    api.queryLifecycleItems.mockRejectedValueOnce(new Error("读取下一页失败"));
    fireEvent.click(more);
    const retryMore = await screen.findByRole("button", { name: "重试加载更多" });
    expect(screen.getByRole("button", { name: "选择功能需求：root-a 的需求" })).toBeTruthy();
    fireEvent.click(retryMore);
    await screen.findByRole("button", { name: "选择功能需求：第二页需求" });
    expect(api.queryLifecycleItems.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, "next", "next"]);
  });

  it("分页校验拒绝时重试重新读取列表，不循环提交失效游标", async () => {
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [item()], { nextCursor: "next" }));
    render(workspace());
    const more = await screen.findByRole("button", { name: "加载更多" });
    api.queryLifecycleItems.mockRejectedValueOnce({ code: "VALIDATION_ERROR", message: "分页游标失效，请刷新列表" });
    fireEvent.click(more);
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.queryByRole("button", { name: "重试加载更多" })).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(api.queryLifecycleItems.mock.calls.map(([request]) => request.cursor))
      .toEqual([undefined, "next", undefined]));
    expect(screen.getByRole("button", { name: "选择功能需求：root-a 的需求" })).toBeTruthy();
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
    expect(screen.getByRole("combobox", { name: "工作项视图" }).textContent).toContain("关系图");
    fireEvent.click(screen.getByRole("button", { name: /^筛选/ }));
    expect(screen.getByRole("combobox", { name: "工作项范围" }).textContent).toContain("历史计划");
    expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceProjectId: "root-a", planScope: "history" }));
  });
  it("关系图定位使用临时历史筛选，消费请求后不覆盖项目的图谱偏好", async () => {
    const key = "task-dock:lifecycle:root-a:view";
    const daily = { planScope: "project", query: "常用查询", type: "all", status: "all", priority: "all" };
    localStorage.setItem(key, "graph");
    localStorage.setItem(key + ":graph:filters", JSON.stringify(daily));
    const ref = { ...item().ref, id: "archived-target", planningProjectId: "archived-plan" };
    function FocusedGraph() {
      const [request, setRequest] = useState<{ token: number; ref: EntityRef } | null>({ token: 9, ref });
      return <LifecycleWorkspace workspaceProjectId="root-a" active archived={false} onPlans={vi.fn()}
        onOpenFeature={vi.fn()} onNotice={vi.fn()} focusRequest={request} onFocusConsumed={() => setRequest(null)} />;
    }
    const view = render(<FocusedGraph />);
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledWith(ref));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ planScope: "history", query: "" }),
    ));
    expect(JSON.parse(localStorage.getItem(key + ":graph:filters")!)).toEqual(daily);
    view.unmount();

    render(workspace());
    const restored = await screen.findByRole<HTMLInputElement>("textbox", { name: "搜索工作项" });
    expect(restored.value).toBe(daily.query);
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ planScope: "project", query: daily.query }),
    ));
  });

  it("由历史关系图切回未保存的列表，不继承定位筛选或覆盖常用看板筛选", async () => {
    const key = "task-dock:lifecycle:root-a:view";
    const daily = { planScope: "current", query: "当期任务", type: "all", status: "all", priority: "all" };
    localStorage.setItem(key, "board");
    localStorage.setItem(key + ":board:filters", JSON.stringify(daily));
    const ref = { ...item().ref, id: "archived-target", planningProjectId: "archived-plan" };
    const focused = render(<LifecycleWorkspace workspaceProjectId="root-a" active archived={false} onPlans={vi.fn()}
      onOpenFeature={vi.fn()} onNotice={vi.fn()} focusRequest={{ token: 10, ref }} />);
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(expect.objectContaining({ planScope: "history" })));
    expect(localStorage.getItem(key + ":list:filters")).toBeNull();
    await chooseWorkView("列表");
    fireEvent.click(screen.getByRole("button", { name: "返回工作项" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ planScope: "current", query: daily.query }),
    ));
    expect(JSON.parse(localStorage.getItem(key + ":list:filters")!)).toEqual(daily);
    expect(JSON.parse(localStorage.getItem(key + ":board:filters")!)).toEqual(daily);
    expect(localStorage.getItem(key + ":graph:filters")).toBeNull();
    focused.unmount();

    render(workspace());
    expect(screen.getByRole("combobox", { name: "工作项视图" }).textContent).toContain("列表");
    const restored = screen.getByRole<HTMLInputElement>("textbox", { name: "搜索工作项" });
    expect(restored.value).toBe(daily.query);
  });

  it("当前计划范围的新建需求只查重当前未归档计划", async () => {
    const user = userEvent.setup();
    const plans = [
      { id: "plan-root-a", title: "当前研发计划", archived: false, active: true },
      { id: "plan-second", title: "第二研发计划", archived: false, active: false },
    ];
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [], { plans }));
    render(workspace());
    await openWorkFilters(user);
    await user.click(screen.getByRole("combobox", { name: "工作项范围" }));
    await user.click(screen.getByRole("option", { name: "当前计划" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ planScope: "current" }),
    ));
    await user.click(await screen.findByRole("button", { name: "新建需求" }));
    const create = screen.getByRole("dialog", { name: "新建需求" });
    await user.click(within(create).getByRole("combobox", { name: "所属计划" }));
    expect(screen.queryByRole("option", { name: "第二研发计划" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "当前研发计划" }));
    await user.type(within(create).getByRole("textbox", { name: "标题" }), "当前计划限定");
    await user.click(within(create).getByRole("button", { name: "检查相似需求" }));
    await waitFor(() => expect(api.previewLifecycleIssue).toHaveBeenCalledWith(
      "root-a", "plan-root-a", expect.objectContaining({ title: "当前计划限定" }),
    ));
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("当前计划变化保留草稿并丢弃旧计划迟到的查重结果", async () => {
    const user = userEvent.setup();
    const plans = [
      { id: "plan-root-a", title: "当前研发计划", archived: false, active: true },
      { id: "plan-second", title: "第二研发计划", archived: false, active: false },
    ];
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [], { plans }));
    const pending = deferred<{
      previewToken: string; workspaceProjectId: string; planningProjectId: string;
      candidates: []; previewedAt: string; expiresAt: string;
    }>();
    api.previewLifecycleIssue.mockReturnValueOnce(pending.promise);
    render(workspace());

    await openWorkFilters(user);
    await user.click(screen.getByRole("combobox", { name: "工作项范围" }));
    await user.click(screen.getByRole("option", { name: "当前计划" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ planScope: "current" }),
    ));
    const refresh = await screen.findByRole("button", { name: "刷新工作项" });
    await user.click(await screen.findByRole("button", { name: "新建需求" }));
    const dialog = screen.getByRole("dialog", { name: "新建需求" });
    const title = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "标题" });
    await user.type(title, "保留草稿");
    await user.click(within(dialog).getByRole("button", { name: "检查相似需求" }));
    expect(api.previewLifecycleIssue).toHaveBeenCalledWith(
      "root-a", "plan-root-a", expect.objectContaining({ title: "保留草稿" }),
    );

    api.queryLifecycleItems.mockResolvedValue(page("root-a", [], {
      plans: plans.map((plan) => ({ ...plan, active: plan.id === "plan-second" })),
    }));
    fireEvent.click(refresh);
    await waitFor(() => expect(
      within(dialog).getByRole<HTMLButtonElement>("button", { name: "检查相似需求" }).disabled,
    ).toBe(true));
    await act(async () => pending.resolve({
      previewToken: "late-old", workspaceProjectId: "root-a", planningProjectId: "plan-root-a",
      candidates: [], previewedAt: STAMP, expiresAt: "2099-12-08T08:10:00Z",
    }));
    expect(title.value).toBe("保留草稿");
    expect(screen.queryByRole("button", { name: /创建新需求/ })).toBeNull();
    await user.click(within(dialog).getByRole("combobox", { name: "所属计划" }));
    await user.click(screen.getByRole("option", { name: "第二研发计划" }));
    await user.click(within(dialog).getByRole("button", { name: "检查相似需求" }));
    await waitFor(() => expect(api.previewLifecycleIssue).toHaveBeenLastCalledWith(
      "root-a", "plan-second", expect.objectContaining({ title: "保留草稿" }),
    ));
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("当前计划已归档时不使用另一个未归档计划创建需求", async () => {
    const user = userEvent.setup();
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [], {
      plans: [
        { id: "plan-root-a", title: "已归档当前计划", archived: true, active: true },
        { id: "plan-second", title: "第二研发计划", archived: false, active: false },
      ],
    }));
    render(workspace());
    await openWorkFilters(user);
    await user.click(screen.getByRole("combobox", { name: "工作项范围" }));
    await user.click(screen.getByRole("option", { name: "当前计划" }));
    expect(await screen.findByText("没有可写的当前计划")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新建需求" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新建 Bug" })).toBeNull();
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
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "确认创建新需求" }));

    await waitFor(() => expect(api.createLifecycleIssue).toHaveBeenCalledWith("root-a", "plan-second",
      expect.objectContaining({ title: created.title, kind: "feature", clientRequestId: expect.any(String) }),
      { previewToken: "checked-issue-preview", confirmed: true }));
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
      previewToken: "with-candidate", workspaceProjectId: root, planningProjectId: plan,
      inputDigest: "input-digest", candidateDigest: "candidate-digest", previewedAt: STAMP, expiresAt: "2099-12-08T08:10:00Z",
      scope: { samePlanningProject: true, kind: input.kind, includeArchived: false,
        total: 1, scanned: 1, scanLimit: 40, candidateLimit: 8, truncated: false },
      candidates: [{ id: candidate.ref.id, title: candidate.title, kind: "feature",
        status: "open", priority: "P1", score: 0.92, reason: "标题一致", revision: 2 }],
    }));
    render(workspace("root-a", false, vi.fn()));
    await user.click(await screen.findByRole("button", { name: "新建需求" }));
    const create = screen.getByRole("dialog", { name: "新建需求" });
    await user.type(within(create).getByRole("textbox", { name: "标题" }), "我正在填写的原始草稿");
    await user.click(within(create).getByRole("button", { name: "检查相似需求" }));
    await user.click(await screen.findByRole("button", { name: "查看已有需求：已有相似需求" }));
    const opened = await screen.findByRole("dialog", { name: "已有相似需求" });
    expect(within(opened).getByText("已有需求的真实详情")).toBeTruthy();
    expect(api.queryLifecycleObject).toHaveBeenCalledWith(candidate.ref);
    await user.click(within(opened).getByRole("button", { name: "关闭" }));
    await user.click(await screen.findByRole("button", { name: "返回继续编辑" }));
    expect((screen.getByRole("textbox", { name: "标题" }) as HTMLInputElement).value)
      .toBe("我正在填写的原始草稿");
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("查重候选打开统一完整详情，关闭后恢复原预览与输入且不创建", async () => {
    const existing = item("root-a", { title: "已有 CSV 导出需求", ref: { ...item().ref, id: "existing-csv" } });
    api.previewLifecycleIssue.mockResolvedValue({ workspaceProjectId: "root-a", planningProjectId: "plan-root-a",
      inputDigest: "input-digest", candidateDigest: "candidate-digest", previewToken: "checked-issue-preview",
      previewedAt: STAMP, expiresAt: "2099-12-08T08:10:00Z",
      candidates: [{ id: existing.ref.id, revision: 1, title: existing.title, kind: "feature", status: "open", priority: "P1", score: 0.9, reason: "标题相似" }],
      scope: { samePlanningProject: true, kind: "feature", includeArchived: false, total: 1, scanned: 1, scanLimit: 40, candidateLimit: 8, truncated: false } });
    api.queryLifecycleObject.mockResolvedValue(detail(existing, "已有需求的完整说明"));
    api.collabIssueGet.mockResolvedValue(issueDetail(issue(existing.ref, existing.title)));
    render(workspace());
    fireEvent.click(await screen.findByRole("button", { name: "新建需求" }));
    fireEvent.change(screen.getByRole("textbox", { name: "标题" }), { target: { value: "新增 CSV 导出" } });
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "保留中文列名" } });
    fireEvent.click(screen.getByRole("button", { name: "检查相似需求" }));
    fireEvent.click(await screen.findByRole("button", { name: `查看已有需求：${existing.title}` }));
    const opened = await screen.findByRole("dialog", { name: existing.title });
    expect(within(opened).getByText("已有需求的完整说明")).toBeTruthy();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(api.queryLifecycleObject).toHaveBeenLastCalledWith(existing.ref);
    fireEvent.click(within(opened).getByRole("button", { name: "关闭" }));
    await screen.findByRole("dialog", { name: "检查相似需求" });
    expect(screen.getByRole("button", { name: "仍然创建新需求" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回继续编辑" }));
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveProperty("value", "新增 CSV 导出");
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveProperty("value", "保留中文列名");
    expect(api.previewLifecycleIssue).toHaveBeenCalledTimes(1);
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
    fireEvent.click(await screen.findByRole("button", { name: "确认创建新需求" }));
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
    expect(screen.getByText("新一轮 A 的准确详情")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "选择功能需求：新一轮 A 需求" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "返回工作项" }));
    expect(screen.getByRole("button", { name: "选择功能需求：新一轮 A 需求" })).toBeTruthy();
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

  it("行尾箭头展开与收起同一行，不会先弹出完整详情", async () => {
    const user = userEvent.setup();
    render(workspace());
    const arrow = await screen.findByRole("button", { name: "展开详情：root-a 的需求" });
    await user.click(arrow);
    const inline = screen.getByRole("region", { name: "行内工作项详情" });
    expect(await within(inline).findByText("需求正文")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "收起详情：root-a 的需求" })).toBe(arrow);
    await user.click(within(inline).getByRole("button", { name: "打开完整详情" }));
    await screen.findByRole("dialog", { name: "root-a 的需求" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("region", { name: "行内工作项详情" })).toBe(inline);
    await user.click(arrow);
    expect(screen.queryByRole("region", { name: "行内工作项详情" })).toBeNull();
    expect(screen.getByRole("button", { name: "展开详情：root-a 的需求" })).toBe(arrow);
  });

  it("无右栏宿主时选中对象仍出现详情，完整详情关闭后可返回并恢复焦点", async () => {
    const user = userEvent.setup();
    render(workspace());
    const title = await screen.findByRole("button", { name: "选择功能需求：root-a 的需求" });
    const search = screen.getByLabelText("搜索工作项");
    expect(title.closest("[hidden]")).toBeNull();
    expect(search.closest("[hidden]")).toBeNull();
    await user.click(title);
    const summary = await screen.findByRole("region", { name: "工作项详情" });
    expect(await within(summary).findByText("需求正文")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "选择功能需求：root-a 的需求" })).toBeNull();
    expect(title.closest("[hidden]")).not.toBeNull();
    expect(search.closest("[hidden]")).not.toBeNull();
    await user.click(within(summary).getByRole("button", { name: "打开完整详情" }));
    const opened = await screen.findByRole("dialog", { name: "root-a 的需求" });
    await user.click(within(opened).getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(within(summary).getByRole("button", { name: "返回工作项" }));
    expect(screen.queryByRole("region", { name: "工作项详情" })).toBeNull();
    expect(document.activeElement).toBe(title);
    expect(screen.getByRole("button", { name: "选择功能需求：root-a 的需求" })).toBe(title);
    expect(title.closest("[hidden]")).toBeNull();
    expect(screen.getByLabelText("搜索工作项")).toBe(search);
    expect(search.closest("[hidden]")).toBeNull();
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
    await chooseWorkView("看板");
    const source = await screen.findByRole("region", { name: "进行中工作项" });
    const title = within(source).getByRole("button", { name: "选择Bug：占位线被拖拽图标挡住" });
    const target = screen.getByRole("region", { name: "已解决工作项" });
    await user.click(within(source).getByRole("button", { name: "记录修复" }));
    const action = await screen.findByRole("dialog", { name: "记录修复" });
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    const confirm = within(action).getByRole("button", { name: "确认" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    // Wait for the nested dialog's initial focus handoff before typing.
    await waitFor(() => expect(action.contains(document.activeElement)).toBe(true));
    const resolution = within(action).getByRole("textbox", { name: "修复说明" });
    await user.type(resolution, "缩小拖拽预览并把落点线移到卡片外部");
    expect(resolution).toHaveProperty("value", "缩小拖拽预览并把落点线移到卡片外部");
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    const readyConfirm = within(action).getByRole("button", { name: "确认" });
    expect(readyConfirm).toHaveProperty("disabled", false);
    await user.click(readyConfirm);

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
    await chooseWorkView("看板");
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

  it("交付物可带入版本草稿：交付与验收 → 版本与发布，新建表单已预选该项", async () => {
    const user = userEvent.setup();
    api.projectHubGetProject.mockImplementation(async (id: string) => projectSnapshot(id, [deliverable()]));
    render(<ProjectManagementPanel project={managementProject()} archived={false} onNotice={vi.fn()} />);
    const main = within(within(screen.getByRole("region", { name: "研发管理" }))
      .getByRole("tablist", { name: "研发管理视图" }));
    await user.click(main.getByRole("tab", { name: "交付与质量" }));
    const detail = await screen.findByRole("region", { name: "交付物详情" });
    await user.click(within(detail).getByRole("button", { name: "带入版本草稿" }));

    expect(main.getByRole("tab", { name: "版本与发布" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("heading", { name: "建立版本清单" })).toBeTruthy();
    const chosen = screen.getByRole("region", { name: "已选择的版本范围" });
    expect(within(chosen).getByRole("button", { name: "移除交付物：验收通过的登录文档" })).toBeTruthy();
    // 预选来自本次入口，不是后端默认全选：版本清单初始为空，编辑器另开即清空预选。
    expect(api.queryLifecycleReleases).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "返回版本" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "建立版本清单" })).toBeNull());
    const reopened = await screen.findByRole("heading", { name: "版本清单与发布记录" });
    expect(reopened).toBeTruthy();
    expect(screen.queryByRole("region", { name: "已选择的版本范围" })).toBeNull();
  });

  it("外部定位带功能 ID 时直接打开该功能的质量详情，不带 ID 则回到验收待办", async () => {
    const feature = lifecycleItem("feature", "feature-a", "验收目标");
    api.queryLifecycleItems.mockResolvedValue(page("root-a", [feature]));
    api.queryLifecycleQualityQueue.mockResolvedValue({ features: [{ ...feature, qualityState: "unrecorded" }], total: 1 });
    api.queryLifecycleQuality.mockResolvedValue(lifecycleQuality());
    const panel = (request: { token: number; view: "quality"; qualityFeatureId?: string }) =>
      <ProjectManagementPanel project={managementProject()} archived={false} onNotice={vi.fn()} viewRequest={{ ...request, projectId: "root-a" }} />;
    const view = render(panel({ token: 1, view: "quality", qualityFeatureId: "feature-a" }));

    const main = within(within(screen.getByRole("region", { name: "研发管理" }))
      .getByRole("tablist", { name: "研发管理视图" }));
    await waitFor(() => expect(main.getByRole("tab", { name: "交付与质量" }).getAttribute("aria-selected")).toBe("true"));
    // 只带功能 ID 也定位到该功能：后端按项目 + 功能读取质量详情。
    await waitFor(() => expect(api.queryLifecycleQuality).toHaveBeenCalledWith("root-a", "feature-a"));
    expect(await screen.findByRole("button", { name: "返回验收待办" })).toBeTruthy();

    // 同一个质量页被「只看队列」的入口再次请求：清掉旧定位，回到待办列表。
    view.rerender(panel({ token: 2, view: "quality" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "返回验收待办" })).toBeNull());
    expect((await screen.findAllByRole("heading", { name: "质量与验收" })).length).toBeGreaterThan(0);
  });
});
