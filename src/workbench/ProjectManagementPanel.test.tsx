/**
 * @vitest-environment jsdom
 */
//! 项目管理页（01 页）状态机、三视图从属结构、能力资源状态区分与业务闭环测试。
//!
//! 覆盖任务要求的 15 项中前端可验证部分：
//! 1 空能力需求 / 6 资源关联与解除关联 / 7 共享资源保护（不渲染解除按钮）/
//! 8 资源失效 / 15 项目切换后的状态一致性；以及目标、交付物写操作的真实命令调用。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquirePendingPlanCreate, readPendingPlanCreate } from "../lib/projectHub/pendingPlanCreate";
import { formatLocalizedDate, formatLocalizedDateTime } from "../i18n/format";
import { openExternalUrl } from "../lib/externalLinks";

const bridge = vi.hoisted(() => ({
  projectHubGetProject: vi.fn(),
  projectHubResourceCandidates: vi.fn(),
  projectHubResourceLink: vi.fn(),
  projectHubResourceLinks: vi.fn(),
  projectHubResourceUnlink: vi.fn(),
  projectHubResourceValidate: vi.fn(),
  projectHubGoalCreate: vi.fn(),
  projectHubGoalUpdate: vi.fn(),
  projectHubGoalDelete: vi.fn(),
  projectHubCapabilityRequirementCreate: vi.fn(),
  projectHubCapabilityRequirementUpdate: vi.fn(),
  projectHubCapabilityRequirementDelete: vi.fn(),
  projectHubDeliverableCreate: vi.fn(),
  projectHubDeliverableUpdate: vi.fn(),
  projectHubDeliverableTransition: vi.fn(),
  projectHubDeliverableDelete: vi.fn(),
  projectHubDeliverableHistory: vi.fn(),
  projectHubDeletedDeliverables: vi.fn(),
  planningCreateMilestone: vi.fn(),
  planningUpdateMilestone: vi.fn(),
  planningDeleteMilestone: vi.fn(),
  fsOpen: vi.fn(),
  fsStat: vi.fn(),
}));

const externalApi = vi.hoisted(() => ({ openExternalUrl: vi.fn() }));
vi.mock("../lib/externalLinks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/externalLinks")>()),
  ...externalApi,
}));

const planApi = vi.hoisted(() => ({
  projectHubPlanList: vi.fn(),
  projectHubPlanCreate: vi.fn(),
  projectHubPlanActivate: vi.fn(),
  projectHubPlanFindCreated: vi.fn(),
  projectHubPlanRestore: vi.fn(),
}));
vi.mock("../lib/bridge", () => ({ ...bridge, ...planApi }));
beforeEach(() => planApi.projectHubPlanList.mockResolvedValue([]));

// 计划编辑器按需挂载：测试只验证入口联动，不拉整条规划 UI。
vi.mock("../components/roadmap/PlanningWorkspace", () => ({
  default: () => <div data-testid="planning-stub" />,
}));

import type { ProjectHubSnapshot, WorkspaceProject } from "../lib/bridge";
import { useUiStore } from "../store/useUiStore";
import ProjectManagementPanel from "./ProjectManagementPanel";
const STAMP = "2026-12-02T09:00:00+00:00";

function makeProject(over: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    id: "p1",
    name: "小说 A",
    kind: "novel",
    status: "active",
    rootPath: "D:\\Novel\\A",
    rootExists: true,
    devProjectId: null,
    devProjectExists: false,
    devProjectName: null,
    note: "初稿阶段",
    itemCount: 0,
    taskLinkCount: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function makeSnapshot(over: Partial<ProjectHubSnapshot> = {}): ProjectHubSnapshot {
  return {
    project: {
      id: "p1",
      name: "小说 A",
      kind: "novel",
      status: "active",
      description: "一部长篇连载",
      goal: "完成第一卷长篇",
      targetDate: "2027-01-01",
      activePlanId: "plan-1",
      createdAt: STAMP,
      updatedAt: STAMP,
      revision: 3,
      phaseCount: 1,
      taskCount: 2,
      completedTaskCount: 1,
      capabilityCount: 1,
      capabilityGapCount: 0,
      deliverableCount: 1,
    },
    planId: "plan-1",
    activePlanGoalIds: [],
    goals: [
      {
        id: "g1",
        parentId: null,
        title: "完成第一卷",
        note: "",
        kind: "goal",
        metric: "10 万字",
        targetValue: 10,
        unit: "万字",
        status: "active",
        source: "user",
        sortOrder: 0,
        revision: 1,
        priority: "P1",
        targetDate: null,
        currentValue: null,
        lifecycleStageKey: "",
        createdAt: STAMP,
        updatedAt: STAMP,
        links: [],
      },
    ],
    phases: [
      {
        id: "ph1",
        revision: 7,
        name: "开局阶段",
        description: "序章与主角登场",
        targetDate: "2026-12-31",
        startDate: "2026-12-01",
        sortOrder: 0,
        taskCount: 2,
        completedTaskCount: 1,
        featureCount: 2,
        completedFeatureCount: 1,
      },
    ],
    milestones: [
      {
        id: "m1",
        revision: 4,
        name: "卷一完结节点",
        description: "",
        targetDate: "2026-12-20",
        phaseId: "ph1",
        sortOrder: 0,
        featureCount: 1,
        completedFeatureCount: 0,
      },
    ],
    features: [
      {
        id: "f1",
        title: "主角登场功能",
        description: "",
        status: "in_progress",
        priority: "P1",
        milestoneId: "ph1",
        acceptanceCriteria: "",
        targetDate: null,
        sortOrder: 0,
      },
    ],
    capabilities: [
      {
        id: "c1-row",
        capabilityId: "cap-1",
        name: "长篇叙事",
        category: "human",
        description: "持续叙事能力",
        mastery: "proficient",
        necessity: "required",
        targetLevel: "expert",
        assessmentLevel: "basic",
        status: "open",
        impact: "影响主线节奏",
        alternative: "模板辅助",
        phaseId: null,
        resourceCount: 2,
        availableResourceCount: 1,
        verifiedResourceCount: 2,
        revision: 1,
      },
    ],
    tasks: [],
    deliverables: [
      {
        id: "d1",
        title: "卷一大纲",
        kind: "document",
        status: "accepted",
        phaseId: "ph1",
        targetPath: "outlines/vol1.md",
        externalUrl: "",
        evidence: "评审通过",
        producedAt: "2026-12-01",
        acceptedAt: "2026-12-02",
        submittedAt: "2026-12-01",
        reviewNote: "评审通过",
        rejectReason: "",
        rejectedAt: null,
        revision: 3,
      },
    ],
    events: [],
    risks: ["配角线节奏拖沓"],
    ...over,
  };
}

function makeLink(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "lk1",
    projectId: "p1",
    scope: "project",
    capabilityId: "cap-1",
    capabilityName: "长篇叙事",
    resourceKind: "knowledge",
    resourceId: "kb-1",
    label: "写作手册",
    availability: "available",
    detail: "知识库可读",
    lastCheckedAt: STAMP,
    createdAt: STAMP,
    ...over,
  };
}

function renderPanel(over: { project?: WorkspaceProject; archived?: boolean } = {}) {
  const onNotice = vi.fn();
  const onSwitchModule = vi.fn();
  const view = render(
    <ProjectManagementPanel
      project={over.project ?? makeProject()}
      archived={over.archived ?? false}
      onNotice={onNotice}
      onSwitchModule={onSwitchModule}
    />,
  );
  return { view, onNotice, onSwitchModule };
}

beforeEach(() => {
  vi.clearAllMocks();
  useUiStore.setState({ roadmapFocusRequest: null });
  bridge.projectHubDeliverableHistory.mockResolvedValue([]);
  bridge.projectHubDeletedDeliverables.mockResolvedValue([]);
  bridge.fsOpen.mockResolvedValue(undefined);
  bridge.fsStat.mockResolvedValue([{ path: "", exists: true, kind: "file" }]);
  externalApi.openExternalUrl.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

describe("项目管理页", () => {
  it("首次加载成功：展示三视图标签与真实目标摘要", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();

    await waitFor(() => expect(screen.getByText("完成第一卷长篇")).toBeTruthy());
    expect(screen.getByRole("tab", { name: "目标与计划" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "能力与资源" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "交付与验收" })).toBeTruthy();
    // 阻塞项来自快照 risks，不伪造统计。
    expect(screen.getByText("配角线节奏拖沓")).toBeTruthy();
  });

  it("界面不暴露数据库表名与 revision 技术说明", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷长篇")).toBeTruthy());

    const text = document.body.textContent ?? "";
    for (const forbidden of [
      "workspace_projects",
      "project_goals",
      "project_capability_requirements",
      "capability_resource_links",
      "planning_features",
      "project_events",
      "project_deliverables",
      "revision",
    ]) {
      expect(text).not.toContain(forbidden);
    }
    // 计划 ID 不在普通界面展示。
    expect(text).not.toContain("plan-1");
  });

  it("首次加载失败：错误态 + 重试，不呈现为空列表", async () => {
    bridge.projectHubGetProject.mockRejectedValue(new Error("快照读取失败"));
    renderPanel();

    const state = await screen.findByTestId("pm-snapshot-error");
    expect(state.getAttribute("role")).toBe("alert");
    expect(state.textContent ?? "").toContain("快照读取失败");

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(bridge.projectHubGetProject).toHaveBeenCalledTimes(2);
  });

  it("快照返回 null：归入页面错误态与重试，不解引用空值、不冒充空快照", async () => {
    bridge.projectHubGetProject.mockResolvedValue(null);
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    renderPanel();

    const state = await screen.findByTestId("pm-snapshot-error");
    expect(state.getAttribute("role")).toBe("alert");
    expect(state.textContent ?? "").toContain("项目快照返回为空");
    expect(screen.queryByText("完成第一卷长篇")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(bridge.projectHubGetProject).toHaveBeenCalledTimes(2);
  });

  it("后台刷新失败：保留上次成功数据，只叠加 stale-error 提示", async () => {
    bridge.projectHubGetProject
      .mockResolvedValueOnce(makeSnapshot())
      .mockRejectedValueOnce(new Error("网络中断"));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷长篇")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    const stale = await screen.findByTestId("pm-snapshot-stale-error");
    expect(stale.textContent ?? "").toContain("网络中断");
    // 旧数据仍在视图里，没有被清空成空态。
    expect(screen.getByText("完成第一卷长篇")).toBeTruthy();
  });

  it("切换项目：清空上一项目快照，不闪现旧项目数据", async () => {
    bridge.projectHubGetProject.mockResolvedValueOnce(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    const { view } = renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷长篇")).toBeTruthy());

    let pendingResolve: (value: ProjectHubSnapshot) => void = () => {};
    const pending = new Promise<ProjectHubSnapshot>((resolve) => {
      pendingResolve = resolve;
    });
    bridge.projectHubGetProject.mockReturnValueOnce(pending);

    view.rerender(
      <ProjectManagementPanel
        project={makeProject({ id: "p2", name: "小说 B" })}
        archived={false}
        onNotice={vi.fn()}
        onSwitchModule={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.queryByText("完成第一卷长篇")).toBeNull(),
    );
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);

    await act(async () => {
      pendingResolve(makeSnapshot({ project: { ...makeSnapshot().project, id: "p2" } }));
    });
    await waitFor(() => expect(bridge.projectHubGetProject).toHaveBeenCalledWith("p2"));
  });

  it("目标与计划：阶段详情从属所选阶段，里程碑与功能归在阶段下", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getAllByText("开局阶段").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: /开局阶段/ }));
    expect(await screen.findByText("卷一完结节点")).toBeTruthy();
    expect(screen.getAllByText("主角登场功能").length).toBeGreaterThan(0);
  });

  it("空的当前计划可新增首个阶段，取消不写入，刷新后选中新阶段", async () => {
    const first = makeSnapshot();
    bridge.projectHubGetProject.mockResolvedValueOnce(makeSnapshot({ phases: [], milestones: [], features: [] })).mockResolvedValue(first);
    bridge.planningCreateMilestone.mockRejectedValueOnce(new Error("保存暂不可用")).mockResolvedValue({ id: "ph1" });
    renderPanel();

    const nav = await screen.findByRole("navigation", { name: "阶段列表" });
    fireEvent.click(within(nav).getByRole("button", { name: "新增阶段" }));
    let form = within(nav).getByRole("group", { name: "新增计划阶段" });
    fireEvent.change(within(form).getByRole("textbox", { name: "阶段名称" }), { target: { value: "取消草稿" } });
    fireEvent.click(within(form).getByRole("button", { name: "取消" }));
    expect(bridge.planningCreateMilestone).not.toHaveBeenCalled();

    fireEvent.click(within(nav).getByRole("button", { name: "新增阶段" }));
    form = within(nav).getByRole("group", { name: "新增计划阶段" });
    const name = within(form).getByRole("textbox", { name: "阶段名称" }) as HTMLInputElement;
    expect(name.value).toBe("");
    fireEvent.change(name, { target: { value: "开局阶段" } });
    fireEvent.click(within(form).getByRole("button", { name: "创建阶段" }));
    expect(bridge.planningCreateMilestone).toHaveBeenCalledWith("plan-1", expect.objectContaining({ name: "开局阶段", kind: "phase" }));
    expect(await within(form).findByRole("alert")).toBeTruthy();
    expect(name.value).toBe("开局阶段");
    expect(bridge.projectHubGetProject).toHaveBeenCalledTimes(1);
    fireEvent.click(within(form).getByRole("button", { name: "创建阶段" }));
    const selected = await within(nav).findByRole("button", { name: /开局阶段/ });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
  });

  it("阶段更新冲突时保留草稿，显式重读并采用最新版本后才允许重试", async () => {
    const original = makeSnapshot();
    const latest = makeSnapshot({ phases: [{ ...original.phases[0], revision: 8, name: "其他人更新的阶段", targetDate: "2027-02-25" }] });
    const newer = makeSnapshot({ phases: [{ ...latest.phases[0], revision: 9, targetDate: "2027-03-01", description: "对方的新说明" }] });
    bridge.projectHubGetProject.mockResolvedValueOnce(original).mockResolvedValueOnce(latest).mockResolvedValue(newer);
    bridge.planningUpdateMilestone.mockRejectedValueOnce({ code: "CONFLICT", message: "阶段已更新" })
      .mockRejectedValueOnce({ code: "CONFLICT", message: "阶段再次更新" }).mockResolvedValue({ id: "ph1" });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "编辑阶段" }));
    const form = screen.getByRole("group", { name: /编辑计划阶段/ });
    const field = within(form).getByRole("textbox", { name: "阶段名称" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "留在草稿的阶段" } });
    const submit = within(form).getByRole("button", { name: "保存阶段" }) as HTMLButtonElement;
    fireEvent.click(submit);
    expect(await within(form).findByRole("alert")).toBeTruthy();
    expect(field.value).toBe("留在草稿的阶段");
    expect(submit.disabled).toBe(true);
    expect(bridge.planningUpdateMilestone).toHaveBeenNthCalledWith(1, "ph1", expect.anything(), 7);
    fireEvent.click(within(form).getByRole("button", { name: "重新读取版本" }));
    const rebase = await within(form).findByRole("button", { name: "保留草稿并使用当前版本" });
    expect(submit.disabled).toBe(true);
    fireEvent.click(rebase);
    expect(field.value).toBe("留在草稿的阶段");
    fireEvent.click(submit);
    expect(bridge.planningUpdateMilestone).toHaveBeenNthCalledWith(2, "ph1", expect.objectContaining({ name: "留在草稿的阶段" }), 8);
    // Either a sparse patch or the rebased value is valid; the old date must not be written over the latest one.
    const retryPatch = bridge.planningUpdateMilestone.mock.calls[1][1] as { target_date?: string | null };
    expect({ target_date: latest.phases[0].targetDate, ...retryPatch }.target_date).toBe("2027-02-25");
    expect(await within(form).findByRole("alert")).toHaveProperty("textContent", "阶段再次更新");

    const description = within(form).getByRole("textbox", { name: "阶段目标 / 说明" });
    fireEvent.change(description, { target: { value: "" } });
    fireEvent.click(within(form).getByRole("button", { name: "重新读取版本" }));
    fireEvent.click(await within(form).findByRole("button", { name: "保留草稿并使用当前版本" }));
    expect(description).toHaveProperty("value", "");
    fireEvent.click(submit);
    expect(bridge.planningUpdateMilestone).toHaveBeenNthCalledWith(3, "ph1", expect.objectContaining({
      name: "留在草稿的阶段", description: "",
    }), 9);
    const lastPatch = bridge.planningUpdateMilestone.mock.calls[2][1] as { target_date?: string | null };
    expect({ target_date: newer.phases[0].targetDate, ...lastPatch }.target_date).toBe("2027-03-01");
  });

  it("里程碑名称发生保存冲突后，重试采用他人的新目标日期和最新版本", async () => {
    const original = makeSnapshot();
    const latest = makeSnapshot({ milestones: [{ ...original.milestones[0], revision: 5, targetDate: "2027-02-25" }] });
    bridge.projectHubGetProject.mockResolvedValueOnce(original).mockResolvedValue(latest);
    bridge.planningUpdateMilestone.mockRejectedValueOnce({ code: "CONFLICT", message: "里程碑已更新" })
      .mockResolvedValue({ id: "m1" });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "编辑里程碑：卷一完结节点" }));
    const form = within(screen.getByRole("group", { name: "编辑里程碑" }));
    const name = form.getByRole("textbox", { name: "里程碑名称" });
    fireEvent.change(name, { target: { value: "我的里程碑名称" } });
    const submit = form.getByRole("button", { name: "保存修改" });
    fireEvent.click(submit);
    expect(await form.findByRole("alert")).toHaveProperty("textContent", "里程碑已更新");
    expect(submit).toHaveProperty("disabled", true);
    expect(bridge.planningUpdateMilestone).toHaveBeenNthCalledWith(1, "m1", expect.objectContaining({
      name: "我的里程碑名称",
    }), 4);

    fireEvent.click(form.getByRole("button", { name: "重新读取版本" }));
    fireEvent.click(await form.findByRole("button", { name: "保留草稿并使用当前版本" }));
    expect(name).toHaveProperty("value", "我的里程碑名称");
    fireEvent.click(submit);
    expect(bridge.planningUpdateMilestone).toHaveBeenNthCalledWith(2, "m1", expect.objectContaining({
      name: "我的里程碑名称",
    }), 5);
    const retryPatch = bridge.planningUpdateMilestone.mock.calls[1][1] as { target_date?: string | null };
    expect({ target_date: latest.milestones[0].targetDate, ...retryPatch }.target_date).toBe("2027-02-25");
  });

  it("里程碑新增归属当前阶段，更新和删除携带打开时的版本", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.planningCreateMilestone.mockResolvedValue({ id: "m2" });
    bridge.planningUpdateMilestone.mockResolvedValue({ id: "m1" });
    bridge.planningDeleteMilestone.mockResolvedValue(undefined);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "新增里程碑" }));
    const create = screen.getByRole("group", { name: "新增里程碑" });
    fireEvent.change(within(create).getByRole("textbox", { name: "里程碑名称" }), { target: { value: "新增交付" } });
    fireEvent.click(within(create).getByRole("button", { name: "创建里程碑" }));
    expect(bridge.planningCreateMilestone).toHaveBeenCalledWith("plan-1", expect.objectContaining({ kind: "milestone", phase_id: "ph1" }));

    const edit = screen.getByRole("button", { name: "编辑里程碑：卷一完结节点" }) as HTMLButtonElement;
    await waitFor(() => expect(edit.disabled).toBe(false));
    fireEvent.click(edit);
    const form = screen.getByRole("group", { name: "编辑里程碑" });
    fireEvent.change(within(form).getByRole("textbox", { name: "里程碑名称" }), { target: { value: "修改交付" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存修改" }));
    expect(bridge.planningUpdateMilestone).toHaveBeenCalledWith("m1", expect.objectContaining({ name: "修改交付" }), 4);
    const remove = screen.getByRole("button", { name: "删除里程碑：卷一完结节点" }) as HTMLButtonElement;
    await waitFor(() => expect(remove.disabled).toBe(false));
    fireEvent.click(remove);
    expect(bridge.planningDeleteMilestone).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));
    expect(bridge.planningDeleteMilestone).toHaveBeenCalledWith("m1", 4);
  });

  it("编辑模式复用 PlanningWorkspace，不另建表单", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getAllByText("开局阶段").length).toBeGreaterThan(0));
    const modes = screen.getByRole("group", { name: "规划视图" });
    expect(modes.getAttribute("data-tab-appearance")).toBe("segmented");
    expect(modes.classList.contains("ui-horizontal-tabs")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "编辑里程碑与功能" }));
    expect(await screen.findByTestId("planning-stub")).toBeTruthy();
  });

  it("精确打开非当前计划时不展示当前计划的目标关联编辑", async () => {
    const project = makeProject({ kind: "game" });
    const snapshot = makeSnapshot({ activePlanGoalIds: ["g1"] });
    bridge.projectHubGetProject.mockResolvedValue({
      ...snapshot,
      project: { ...snapshot.project, kind: project.kind },
    });
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel({ project });
    const editLinks = { name: "编辑关联" };
    expect(await screen.findByRole("button", editLinks)).toBeTruthy();

    const targetPlanId = "other-plan";
    expect(targetPlanId).not.toBe(snapshot.planId);
    act(() => {
      useUiStore.getState().requestRoadmapFocus({ projectId: project.id, planId: targetPlanId });
    });

    expect(await screen.findByTestId("planning-stub")).toBeTruthy();
    expect(screen.queryByRole("button", editLinks)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "摘要" }));
    expect(await screen.findByRole("button", editLinks)).toBeTruthy();
  });

  it.each([
    ["目标与计划", "新增第一个目标", "新增目标", "目标标题"],
    ["能力与资源", "新增第一个能力需求", "新增能力需求", "能力名称"],
    ["交付与验收", "登记第一个交付物", "登记交付物", "交付物名称"],
  ])("%s：新增重入保留草稿，取消回到原入口", async (tab, empty, header, label) => {
    const project = makeProject({ kind: "general" });
    const snapshot = makeSnapshot({ goals: [], capabilities: [], deliverables: [] });
    bridge.projectHubGetProject.mockResolvedValue({ ...snapshot, project: { ...snapshot.project, kind: project.kind } });
    renderPanel({ project });
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    const first = await screen.findByRole("button", { name: empty });
    const top = screen.getByRole("button", { name: header });
    fireEvent.click(first);
    const input = screen.getByLabelText(label) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: empty })).toBeNull();
    fireEvent.change(input, { target: { value: "长文档审核位置恢复测试草稿" } });
    top.focus();
    fireEvent.click(top);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("长文档审核位置恢复测试草稿");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: empty }));
    fireEvent.click(top);
    expect(document.activeElement).toBe(screen.getByLabelText(label));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(document.activeElement).toBe(top);
    expect(bridge.projectHubGoalCreate).not.toHaveBeenCalled();
    expect(bridge.projectHubCapabilityRequirementCreate).not.toHaveBeenCalled();
    expect(bridge.projectHubDeliverableCreate).not.toHaveBeenCalled();
  });

  // ── 结构化目标 CRUD ────────────────────────────────────────────────

  it("结构化目标：新增调用真实命令并刷新快照", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubGoalCreate.mockResolvedValue({ id: "g2" });

    const { onNotice } = renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /新增目标/ }));
    const form = await screen.findByRole("group", { name: "新增目标" });
    fireEvent.change(within(form).getByLabelText("目标标题"), { target: { value: "完成第二卷" } });
    fireEvent.click(within(form).getByRole("button", { name: "创建目标" }));

    await waitFor(() =>
      expect(bridge.projectHubGoalCreate).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ title: "完成第二卷" }),
      ),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已新增目标"));
  });

  it("结构化目标：编辑携带行级 expectedRevision；失败保留草稿", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubGoalUpdate.mockRejectedValueOnce(new Error("版本冲突"));

    renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "编辑目标：完成第一卷" }));
    const form = await screen.findByRole("group", { name: /编辑目标/ });
    fireEvent.change(within(form).getByLabelText("目标标题"), { target: { value: "改过的标题" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存修改" }));

    await waitFor(() =>
      expect(bridge.projectHubGoalUpdate).toHaveBeenCalledWith(
        "p1",
        "g1",
        expect.objectContaining({ expectedRevision: 1, title: "改过的标题" }),
      ),
    );
    // 失败后表单仍在，草稿不丢。
    expect(await screen.findByText("版本冲突")).toBeTruthy();
    expect((within(form).getByLabelText("目标标题") as HTMLInputElement).value).toBe("改过的标题");
  });

  it("结构化目标：删除需确认，并告知会级联删除子目标", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubGoalDelete.mockResolvedValue({ removed: 1, cascadedChildren: 2 });

    const { onNotice } = renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "删除目标：完成第一卷" }));
    // 未确认前不写入。
    expect(bridge.projectHubGoalDelete).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));

    await waitFor(() =>
      expect(bridge.projectHubGoalDelete).toHaveBeenCalledWith("p1", "g1", 1),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("2 个子目标"));
  });

  it("结构化目标为空：真实空态 + 新增入口；筛选无结果另有清空筛选", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ goals: [] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    expect(await screen.findByTestId("pm-goals-empty")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新增第一个目标" })).toBeTruthy();
    // 小说项目空态只保留一个入口，取消后应回到这个重新挂载的按钮。
    expect(screen.queryByRole("button", { name: "新增目标" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "新增第一个目标" }));
    expect(document.activeElement).toBe(screen.getByLabelText("目标标题"));
    fireEvent.click(within(screen.getByRole("group", { name: "新增目标" })).getByRole("button", { name: "取消" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "新增第一个目标" }));
  });

  // ── 能力与资源 ────────────────────────────────────────────────────

  it("空能力需求：完整空态，不显示选择提示、候选资源与空下拉框", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ capabilities: [] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([
      { kind: "knowledge", id: "kb-9", label: "不该出现的候选", scope: "project", availability: "unknown", detail: "" },
    ]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));

    const empty = await screen.findByTestId("pm-capability-empty");
    expect(empty.textContent ?? "").toContain("还没有能力需求");
    // 关键：不再出现「选择一项能力查看资源关联」。
    expect(screen.queryByText("选择一项能力查看资源关联")).toBeNull();
    // 不展示无法操作的候选资源。
    expect(screen.queryByText("不该出现的候选")).toBeNull();
    // 不展示没有意义的空下拉框。
    expect(screen.queryByLabelText("资源类型")).toBeNull();
    expect(screen.queryByLabelText("关联到能力")).toBeNull();
    // 有明确新增入口。
    expect(screen.getByRole("button", { name: "新增第一个能力需求" })).toBeTruthy();
  });

  it("新增能力需求：调用真实命令；未评估必须传 null 而不是 unknown", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ capabilities: [] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubCapabilityRequirementCreate.mockResolvedValue({
      id: "c2-row",
      capabilityId: "cap-2",
      name: "分镜设计",
    });

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await screen.findByTestId("pm-capability-empty");

    fireEvent.click(screen.getByRole("button", { name: "新增第一个能力需求" }));
    const form = await screen.findByRole("group", { name: "新增能力需求" });
    fireEvent.change(within(form).getByLabelText("能力名称"), { target: { value: "分镜设计" } });
    fireEvent.click(within(form).getByRole("button", { name: "创建能力需求" }));

    await waitFor(() =>
      expect(bridge.projectHubCapabilityRequirementCreate).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ name: "分镜设计", assessmentLevel: null }),
      ),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("分镜设计"));
  });

  it("能力列表展示缺口：待评估不显示为无缺口", async () => {
    const unassessed = {
      ...makeSnapshot().capabilities[0],
      id: "c2-row",
      capabilityId: "cap-2",
      name: "未评估能力",
      assessmentLevel: null,
      targetLevel: "expert",
    };
    bridge.projectHubGetProject.mockResolvedValue(
      makeSnapshot({ capabilities: [unassessed] }),
    );
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));

    const list = await screen.findByRole("complementary", { name: "能力清单" });
    const row = await within(list).findByRole("button", { name: /未评估能力/ });
    expect(row.textContent ?? "").toContain("待评估");
    expect(row.textContent ?? "").not.toContain("已达标");
  });

  it("能力与资源：可用 / 部分可用 / 不可用 / 已失效 / 未校验 为不同状态", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([
      makeLink({ id: "lk1", label: "可用手册", availability: "available", detail: "知识库可读" }),
      makeLink({ id: "lk2", label: "部分素材", availability: "partial", detail: "部分片段缺失" }),
      makeLink({
        id: "lk3",
        label: "已禁用来源",
        availability: "unavailable",
        detail: "知识库已被禁用",
      }),
      makeLink({
        id: "lk4",
        label: "已删除资源",
        availability: "unavailable",
        detail: "资源不在当前项目可见范围内（可能已删除或作用域变化）",
      }),
      makeLink({
        id: "lk5",
        label: "待校验资源",
        availability: "unknown",
        detail: "",
        lastCheckedAt: null,
      }),
    ]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));

    await waitFor(() => expect(screen.getByText("可用手册")).toBeTruthy());
    expect(screen.getByText("可用")).toBeTruthy();
    expect(screen.getByText("部分可用")).toBeTruthy();
    expect(screen.getByText("不可用")).toBeTruthy();
    expect(screen.getByText("已失效")).toBeTruthy();
    expect(screen.getByText("未校验")).toBeTruthy();
  });

  it("未关联与读取失败是不同状态：候选/关联分别报错且保留语义", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockRejectedValue(new Error("候选清单读取失败"));

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));

    const noLink = await screen.findByTestId("pm-capability-no-link");
    expect(noLink.textContent ?? "").toContain("该能力还没有关联资源");

    const candidatesError = await screen.findByTestId("pm-candidates-error");
    expect(candidatesError.textContent ?? "").toContain("候选清单读取失败");
  });

  it("关联资源：调用真实绑定命令，携带能力与资源类型", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([
      { kind: "knowledge", id: "kb-9", label: "新素材库", scope: "project", availability: "unknown", detail: "" },
    ]);

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await waitFor(() => expect(screen.getByText("新素材库")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /关联/ }));
    await waitFor(() =>
      expect(bridge.projectHubResourceLink).toHaveBeenCalledWith("p1", {
        capabilityId: "cap-1",
        resourceKind: "knowledge",
        resourceId: "kb-9",
      }),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已关联"));
  });

  it("解除关联与可用性校验：只操作关联，不删除资源本体", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([
      makeLink({ id: "lk1", label: "写作手册", scope: "project" }),
    ]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await waitFor(() => expect(screen.getByText("写作手册")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /解除/ }));
    await waitFor(() => expect(bridge.projectHubResourceUnlink).toHaveBeenCalledWith("p1", "lk1"));

    fireEvent.click(screen.getByRole("button", { name: "校验" }));
    await waitFor(() => expect(bridge.projectHubResourceValidate).toHaveBeenCalledWith("p1", "lk1"));
  });

  it("共享资源保护：其他项目创建的共享关联不渲染解除按钮", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([
      makeLink({ id: "lk-shared", label: "共享手册", scope: "global", projectId: "other-project" }),
    ]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await waitFor(() => expect(screen.getByText("共享手册")).toBeTruthy());

    expect(screen.getByText("共享")).toBeTruthy();
    // 注定被后端拒绝的按钮不展示。
    expect(screen.queryByRole("button", { name: /解除/ })).toBeNull();
    // 但仍可校验。
    expect(screen.getByRole("button", { name: "校验" })).toBeTruthy();
  });

  it("删除能力需求：提示能力定义与共享资源保留", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubCapabilityRequirementDelete.mockResolvedValue({
      removed: 1,
      removedProjectLinks: 2,
      capabilityDefinitionKept: true,
    });

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    const list = await screen.findByRole("complementary", { name: "能力清单" });
    await within(list).findByRole("button", { name: /长篇叙事/ });

    fireEvent.click(screen.getByRole("button", { name: "删除能力需求：长篇叙事" }));
    expect(bridge.projectHubCapabilityRequirementDelete).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));

    await waitFor(() =>
      expect(bridge.projectHubCapabilityRequirementDelete).toHaveBeenCalledWith("p1", "c1-row", 1),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("能力定义与共享资源保留"));
  });

  it("归档只读：目标 / 能力 / 交付写入口全部不出现", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([
      makeLink({ id: "lk1", label: "写作手册", scope: "project" }),
    ]);
    bridge.projectHubResourceCandidates.mockResolvedValue([
      { kind: "knowledge", id: "kb-9", label: "新素材库", scope: "project", availability: "unknown", detail: "" },
    ]);

    renderPanel({ archived: true });
    await waitFor(() => expect(screen.getByText("完成第一卷")).toBeTruthy());
    expect(screen.queryByRole("button", { name: /新增目标/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑目标：完成第一卷" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await waitFor(() => expect(screen.getByText("写作手册")).toBeTruthy());
    expect(screen.queryByRole("button", { name: /新增/ })).toBeNull();
    expect((screen.getByRole("button", { name: "校验" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /解除/ }) as HTMLButtonElement).disabled).toBe(true);
    // 关联入口存在但被禁用：归档只读，不隐藏真实能力。
    expect((screen.getByRole("button", { name: /关联/ }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /卷一大纲/ });
    expect(screen.queryByRole("button", { name: "登记交付物" })).toBeNull();
    expect(screen.queryByRole("button", { name: "通过验收" })).toBeNull();
    expect(screen.queryByRole("button", { name: /删除登记/ })).toBeNull();
  });

  // ── 交付与验收 ────────────────────────────────────────────────────

  it("交付与验收：验收日期与历史按本地时区跨日，保留原始时间", async () => {
    const stamp = "2026-12-02T23:14:46Z";
    const item = { ...makeSnapshot().deliverables[0], status: "accepted", acceptedAt: stamp };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [item] }));
    bridge.projectHubDeliverableHistory.mockResolvedValue([
      { id: "e1", kind: "deliverable_accepted", actor: "user", summary: "验收完成", createdAt: stamp, payload: null },
    ]);
    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const entry = await screen.findByText(formatLocalizedDateTime(stamp));
    expect(entry.getAttribute("datetime")).toBe(stamp);
    expect(screen.getByText(`验收于 ${formatLocalizedDate(stamp)}`)).toBeTruthy();
  });

  it("交付与验收：五个状态计数只出现一次，并展示验收记录", async () => {
    bridge.projectHubGetProject.mockResolvedValue(
      makeSnapshot({
        deliverables: [
          { ...makeSnapshot().deliverables[0], id: "d1", status: "accepted" },
          { ...makeSnapshot().deliverables[0], id: "d2", title: "待提交物", status: "planned", acceptedAt: null },
          { ...makeSnapshot().deliverables[0], id: "d3", title: "待验收物", status: "produced", acceptedAt: null },
          { ...makeSnapshot().deliverables[0], id: "d4", title: "被驳回物", status: "rejected", acceptedAt: null, rejectReason: "证据不足", rejectedAt: "2026-12-03" },
        ],
      }),
    );
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableHistory.mockResolvedValue([
      { id: "e1", kind: "deliverable_accepted", actor: "user", summary: "交付物「卷一大纲」produced → accepted", createdAt: STAMP, payload: null },
    ]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));

    const stats = await screen.findByRole("group", { name: "交付物状态统计" });
    expect(within(stats).getByText("交付物总数").nextSibling?.textContent).toBe("4");
    expect(within(stats).getByText("待提交").nextSibling?.textContent).toBe("1");
    expect(within(stats).getByText("待验收").nextSibling?.textContent).toBe("1");
    expect(within(stats).getByText("已通过").nextSibling?.textContent).toBe("1");
    expect(within(stats).getByText("已驳回").nextSibling?.textContent).toBe("1");

    // 验收记录来自真实命令。
    await waitFor(() =>
      expect(bridge.projectHubDeliverableHistory).toHaveBeenCalledWith("p1", expect.any(String)),
    );
    expect(await screen.findByText(/produced → accepted/)).toBeTruthy();
  });

  it("交付物为空：真实空态，不把失败渲染成 0 行表格", async () => {
    bridge.projectHubGetProject.mockResolvedValue(
      makeSnapshot({ deliverables: [], project: { ...makeSnapshot().project, deliverableCount: 0 } }),
    );
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));

    await waitFor(() => expect(screen.getByTestId("pm-delivery-empty")).toBeTruthy());
    expect(screen.getByRole("button", { name: "登记第一个交付物" })).toBeTruthy();
  });

  it("交付物状态决定可用操作：已通过不可再流转，内容只读", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /卷一大纲/ });

    // accepted：没有提交 / 通过 / 驳回按钮。
    expect(screen.queryByRole("button", { name: "提交验收" })).toBeNull();
    expect(screen.queryByRole("button", { name: "通过验收" })).toBeNull();
    expect(screen.queryByRole("button", { name: "驳回" })).toBeNull();
    // 内容只读，但删除登记仍可用。
    expect((screen.getByRole("button", { name: /编辑/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: /删除登记/ })).toBeTruthy();
  });

  it("提交验收与驳回：调用真实命令，驳回必须填原因", async () => {
    const produced = {
      ...makeSnapshot().deliverables[0],
      id: "d2",
      title: "待验收物",
      status: "produced",
      acceptedAt: null,
      revision: 2,
    };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [produced] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableTransition.mockRejectedValue(new Error("驳回必须填写驳回原因"));

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /待验收物/ });

    fireEvent.click(screen.getByRole("button", { name: "驳回" }));
    // 未填原因时把 undefined 交给后端，由后端拒绝（前端不本地判定通过）。
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "驳回" }));

    await waitFor(() =>
      expect(bridge.projectHubDeliverableTransition).toHaveBeenCalledWith(
        "p1",
        "d2",
        "reject",
        2,
        expect.objectContaining({ rejectReason: undefined }),
      ),
    );
    // 后端拒绝后如实展示错误，不显示成功。
    expect(await screen.findByText("驳回必须填写驳回原因")).toBeTruthy();
    expect(onNotice).not.toHaveBeenCalledWith("ok", expect.stringContaining("已驳回"));
  });

  it("登记交付物：调用真实命令并刷新快照", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableCreate.mockResolvedValue({ id: "d9", title: "新交付物" });

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    await screen.findByTestId("pm-delivery-empty");

    fireEvent.click(screen.getByRole("button", { name: "登记第一个交付物" }));
    const form = await screen.findByRole("group", { name: "登记交付物" });
    fireEvent.change(within(form).getByLabelText("交付物名称"), { target: { value: "新交付物" } });
    fireEvent.click(within(form).getByRole("button", { name: "登记交付物" }));

    await waitFor(() =>
      expect(bridge.projectHubDeliverableCreate).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ title: "新交付物" }),
      ),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("新交付物"));
  });

  it("删除交付物登记：说明原始文件与验收历史保留", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableDelete.mockResolvedValue(undefined);

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /卷一大纲/ });

    fireEvent.click(screen.getByRole("button", { name: /删除登记/ }));
    expect(bridge.projectHubDeliverableDelete).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));

    await waitFor(() =>
      expect(bridge.projectHubDeliverableDelete).toHaveBeenCalledWith("p1", "d1", 3),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("原始文件与验收历史保留"));
  });

  // ── 第二轮验收修复（2026-12-05）────────────────────────────────────

  it("能力缺口：unknown 显示无法判定，不产生等级差，也不算已达标", async () => {
    const base = makeSnapshot().capabilities[0];
    const unknownCap = {
      ...base,
      id: "c2-row",
      capabilityId: "cap-2",
      name: "无法判定能力",
      assessmentLevel: "unknown",
      targetLevel: "expert",
      revision: 1,
    };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ capabilities: [unknownCap] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));

    const list = await screen.findByRole("complementary", { name: "能力清单" });
    const row = await within(list).findByRole("button", { name: /无法判定能力/ });
    expect(row.textContent ?? "").toContain("无法判定");
    expect(row.textContent ?? "").not.toContain("差 4 级");
    expect(row.textContent ?? "").not.toContain("已达标");

    // 筛选：unknown 只出现在「无法判定」，不出现在「有缺口」。
    fireEvent.click(screen.getByRole("combobox", { name: "按缺口筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: /^有缺口$/ }));
    expect(await screen.findByText("没有符合筛选条件的能力需求")).toBeTruthy();

    fireEvent.click(screen.getByRole("combobox", { name: "按缺口筛选" }));
    const listbox = screen.getByRole("listbox");
    fireEvent.click(within(listbox).getByRole("option", { name: /无法判定/ }));
    expect(await within(list).findByRole("button", { name: /无法判定能力/ })).toBeTruthy();
  });

  it("目标值：真正的数字输入；合法小数可提交；排序留空不写 0", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    const { onNotice } = renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "编辑目标：完成第一卷" }));
    const form = await screen.findByRole("group", { name: "编辑目标" });
    const target = within(form).getByLabelText(/^目标值/) as HTMLInputElement;
    // 数字输入 + 非负下限：浏览器不会把文本塞进受控值（非数字由解析层单测覆盖）。
    expect(target.type).toBe("number");
    expect(target.min).toBe("0");
    expect(target.step).toBe("0.01");

    // 合法小数：可以提交；标题变化不应把目标值清空。
    fireEvent.change(target, { target: { value: "0.5" } });
    fireEvent.change(within(form).getByLabelText("目标标题"), { target: { value: "完成第一卷（修订）" } });
    // 显式清空排序输入 = 保持当前排序（不能写死成 0）。
    fireEvent.change(within(form).getByLabelText(/^排序/), { target: { value: "" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存修改" }));

    await waitFor(() =>
      expect(bridge.projectHubGoalUpdate).toHaveBeenCalledWith(
        "p1",
        "g1",
        expect.objectContaining({
          expectedRevision: 1,
          title: "完成第一卷（修订）",
          targetValue: 0.5,
        }),
      ),
    );
    const patch = bridge.projectHubGoalUpdate.mock.calls[0][2] as Record<string, unknown>;
    // 编辑留空排序：补丁不得携带 sortOrder（不能写死成 0）。
    expect(patch.sortOrder).toBeUndefined();
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已保存目标修改"));
  });

  it("目标值：真正空输入是显式清空（null），不是 0 也不是 NaN", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "编辑目标：完成第一卷" }));
    const form = await screen.findByRole("group", { name: "编辑目标" });

    fireEvent.change(within(form).getByLabelText(/^目标值/), { target: { value: "" } });
    fireEvent.change(within(form).getByLabelText(/^排序/), { target: { value: "" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存修改" }));

    await waitFor(() =>
      expect(bridge.projectHubGoalUpdate).toHaveBeenCalledWith(
        "p1",
        "g1",
        expect.objectContaining({ targetValue: null }),
      ),
    );
    const patch = bridge.projectHubGoalUpdate.mock.calls[0][2] as Record<string, unknown>;
    expect(patch.targetValue).toBeNull();
    expect(patch.sortOrder).toBeUndefined();
  });

  it("目标值：负数被就地拦截，不提交、不转成 null", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "编辑目标：完成第一卷" }));
    const form = await screen.findByRole("group", { name: "编辑目标" });
    fireEvent.change(within(form).getByLabelText(/^目标值/), { target: { value: "-1" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存修改" }));

    expect((await within(form).findByRole("alert")).textContent).toContain("目标值不能小于 0");
    expect(bridge.projectHubGoalUpdate).not.toHaveBeenCalled();
  });

  it("能力需求编辑：只改需求字段；共享能力说明只读，补丁不含 capabilityId", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubCapabilityRequirementUpdate.mockResolvedValue({ id: "c1-row" });

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    const list = await screen.findByRole("complementary", { name: "能力清单" });
    await within(list).findByRole("button", { name: /长篇叙事/ });

    fireEvent.click(screen.getByRole("button", { name: "编辑能力需求：长篇叙事" }));
    const form = await screen.findByRole("group", { name: "编辑能力需求" });

    const description = within(form).getByLabelText(/能力说明/) as HTMLTextAreaElement;
    expect(description.disabled).toBe(true);
    expect(description.value).toBe("持续叙事能力");

    fireEvent.click(within(form).getByRole("combobox", { name: "必要程度" }));
    fireEvent.click(await screen.findByRole("option", { name: /^推荐$/ }));
    fireEvent.click(within(form).getByRole("button", { name: "保存修改" }));

    await waitFor(() =>
      expect(bridge.projectHubCapabilityRequirementUpdate).toHaveBeenCalledWith(
        "p1",
        "c1-row",
        expect.objectContaining({ expectedRevision: 1, necessity: "recommended" }),
      ),
    );
    const patch = bridge.projectHubCapabilityRequirementUpdate.mock.calls[0][2] as Record<string, unknown>;
    expect(patch.capabilityId).toBeUndefined();
  });

  it("能力定义复用：提示复用现有说明，不假装写入了新说明", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ capabilities: [] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubCapabilityRequirementCreate.mockResolvedValue({
      id: "c2-row",
      capabilityId: "cap-1",
      name: "长篇叙事",
      description: "持续叙事能力",
      capabilityReused: true,
    });

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await screen.findByTestId("pm-capability-empty");
    fireEvent.click(screen.getByRole("button", { name: "新增第一个能力需求" }));
    const form = await screen.findByRole("group", { name: "新增能力需求" });
    fireEvent.change(within(form).getByLabelText("能力名称"), { target: { value: "长篇叙事" } });
    fireEvent.click(within(form).getByRole("button", { name: "创建能力需求" }));

    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith(
        "ok",
        expect.stringContaining("已复用共享能力定义"),
      ),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("持续叙事能力"));
  });

  it("交付物编辑：改名称不携带 sortOrder，且无非法数字", async () => {
    const planned = {
      ...makeSnapshot().deliverables[0],
      id: "d2",
      title: "待提交物",
      status: "planned",
      acceptedAt: null,
      revision: 2,
    };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [planned] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableUpdate.mockResolvedValue({ id: "d2" });

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /待提交物/ });

    fireEvent.click(screen.getByRole("button", { name: /编辑/ }));
    const form = await screen.findByRole("group", { name: "编辑交付物" });
    fireEvent.change(within(form).getByLabelText("交付物名称"), { target: { value: "待提交物（修订）" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存修改" }));

    await waitFor(() =>
      expect(bridge.projectHubDeliverableUpdate).toHaveBeenCalledWith(
        "p1",
        "d2",
        expect.objectContaining({ expectedRevision: 2, title: "待提交物（修订）" }),
      ),
    );
    const patch = bridge.projectHubDeliverableUpdate.mock.calls[0][2] as Record<string, unknown>;
    expect(patch.sortOrder).toBeUndefined();
  });

  it("重新提交：按钮与成功提示都使用「重新提交」，提交不带验收意见", async () => {
    const rejected = {
      ...makeSnapshot().deliverables[0],
      id: "d4",
      title: "被驳回物",
      status: "rejected",
      acceptedAt: null,
      reviewNote: "上一轮意见",
      rejectReason: "证据不足",
      rejectedAt: "2026-12-03",
      revision: 2,
    };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [rejected] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableTransition.mockResolvedValue({ id: "d4", status: "produced" });

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /被驳回物/ });

    expect(screen.queryByRole("button", { name: "提交验收" })).toBeNull();
    expect(screen.getByText("驳回原因")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新提交" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "重新提交" }));

    await waitFor(() =>
      expect(bridge.projectHubDeliverableTransition).toHaveBeenCalledWith(
        "p1",
        "d4",
        "submit",
        2,
        expect.objectContaining({ reviewNote: undefined }),
      ),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已重新提交"));
    expect(onNotice).not.toHaveBeenCalledWith("ok", expect.stringContaining("已提交验收"));
  });

  it("验收流转后按行版本重新读取验收记录，驳回事件不会停留在旧列表", async () => {
    const rejected = {
      ...makeSnapshot().deliverables[0],
      id: "d4",
      title: "被驳回物",
      status: "rejected",
      acceptedAt: null,
      reviewNote: "上一轮意见",
      rejectReason: "证据不足",
      rejectedAt: "2026-12-03",
      revision: 2,
    };
    const produced = {
      ...rejected,
      status: "produced",
      reviewNote: "",
      revision: 3,
    };
    let snapshot = makeSnapshot({ deliverables: [rejected] });
    bridge.projectHubGetProject.mockImplementation(() => Promise.resolve(snapshot));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableHistory.mockResolvedValue([
      { id: "e1", kind: "deliverable_rejected", actor: "user", summary: "交付物「被驳回物」produced → rejected", createdAt: STAMP, payload: null },
    ]);
    bridge.projectHubDeliverableTransition.mockImplementation(async () => {
      snapshot = makeSnapshot({ deliverables: [produced] });
      return { id: "d4", status: "produced" };
    });

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /被驳回物/ });
    await waitFor(() => expect(bridge.projectHubDeliverableHistory).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "重新提交" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "重新提交" }));

    // 行版本变化必须触发验收记录重读，否则刚写入的驳回事件会停留在旧列表。
    await waitFor(() => expect(bridge.projectHubDeliverableHistory).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/produced → rejected/)).toBeTruthy();
  });

  it("切换交付物立即清空旧验收记录；迟到的旧请求不覆盖新结果；失败不伪装成空", async () => {
    const base = makeSnapshot().deliverables[0];
    const d1 = { ...base, id: "d1", title: "甲交付物", status: "planned", acceptedAt: null, revision: 1 };
    const d2 = { ...base, id: "d2", title: "乙交付物", status: "produced", acceptedAt: null, revision: 2 };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [d1, d2] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    const pending: Array<{ id: string; resolve: (rows: unknown[]) => void; reject: (e: unknown) => void }> = [];
    bridge.projectHubDeliverableHistory.mockImplementation(
      (_projectId: string, deliverableId: string) =>
        new Promise((resolve, reject) => {
          pending.push({ id: deliverableId, resolve: resolve as (rows: unknown[]) => void, reject });
        }),
    );

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /甲交付物/ });
    await waitFor(() => expect(pending.some((p) => p.id === "d1")).toBe(true));

    // 切到乙：旧记录立即消失，显示读取中。
    fireEvent.click(within(list).getByRole("button", { name: /乙交付物/ }));
    expect(screen.queryByText("甲的旧记录")).toBeNull();
    expect(screen.getAllByText(/正在读取验收记录/).length).toBeGreaterThan(0);
    await waitFor(() => expect(pending.some((p) => p.id === "d2")).toBe(true));

    // 乙的结果先到。
    const d2Pending = pending.find((p) => p.id === "d2")!;
    await act(async () => {
      d2Pending.resolve([
        { id: "e-b", kind: "deliverable_submitted", actor: "user", summary: "B 记录", createdAt: STAMP, payload: null },
      ]);
    });
    expect(await screen.findByText("B 记录")).toBeTruthy();

    // 切回甲：立即清空乙记录；旧的甲请求迟到不得覆盖新结果。
    fireEvent.click(within(list).getByRole("button", { name: /甲交付物/ }));
    expect(screen.queryByText("B 记录")).toBeNull();
    const oldD1 = pending.find((p) => p.id === "d1")!;
    await act(async () => {
      oldD1.resolve([
        { id: "e-a-old", kind: "deliverable_created", actor: "user", summary: "甲的旧记录", createdAt: STAMP, payload: null },
      ]);
    });
    expect(screen.queryByText("甲的旧记录")).toBeNull();
    await waitFor(() => expect(pending.filter((p) => p.id === "d1")).toHaveLength(2));
    const newD1 = pending.filter((p) => p.id === "d1")[1]!;
    await act(async () => {
      newD1.resolve([
        { id: "e-a-new", kind: "deliverable_created", actor: "user", summary: "甲的新记录", createdAt: STAMP, payload: null },
      ]);
    });
    expect(await screen.findByText("甲的新记录")).toBeTruthy();

    // 读取失败：显示错误与重试，不显示「还没有验收记录」。
    fireEvent.click(within(list).getByRole("button", { name: /乙交付物/ }));
    await waitFor(() => expect(pending.filter((p) => p.id === "d2")).toHaveLength(2));
    const d2Fail = pending.filter((p) => p.id === "d2")[1]!;
    await act(async () => {
      d2Fail.reject(new Error("记录读取失败"));
    });
    expect(await screen.findByText(/验收记录读取失败：记录读取失败/)).toBeTruthy();
    expect(screen.queryByText("还没有验收记录。")).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("已删除交付物：仍可打开验收记录，并标注登记已删除", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeletedDeliverables.mockResolvedValue([
      { deliverableId: "d9", title: "旧稿", status: "rejected", targetPath: "", deletedAt: STAMP },
    ]);
    bridge.projectHubDeliverableHistory.mockImplementation((_projectId: string, deliverableId: string) =>
      Promise.resolve(
        deliverableId === "d9"
          ? [
              { id: "e9", kind: "deliverable_rejected", actor: "user", summary: "驳回：证据不足", createdAt: STAMP, payload: null },
              { id: "e8", kind: "deliverable_deleted", actor: "user", summary: "删除交付物登记「旧稿」", createdAt: STAMP, payload: null },
            ]
          : [],
      ),
    );

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));

    const deleted = await screen.findByRole("region", { name: "已删除交付物" });
    expect(await within(deleted).findByText("旧稿")).toBeTruthy();
    fireEvent.click(within(deleted).getByRole("button", { name: "查看验收记录" }));

    await waitFor(() => expect(bridge.projectHubDeliverableHistory).toHaveBeenCalledWith("p1", "d9"));
    expect(await within(deleted).findByText("驳回：证据不足")).toBeTruthy();
    expect(within(deleted).getByText("登记已删除，历史保留")).toBeTruthy();
  });

  it("本地文件：按项目根解析并调用 fs_open；失败给出明确反馈", async () => {
    const planned = {
      ...makeSnapshot().deliverables[0],
      id: "d2",
      title: "待提交物",
      status: "planned",
      acceptedAt: null,
      targetPath: "outlines/vol1.md",
      revision: 2,
    };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [planned] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableHistory.mockResolvedValue([]);
    bridge.fsOpen.mockRejectedValue(new Error("文件被占用"));

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /待提交物/ });

    fireEvent.click(screen.getByRole("button", { name: "打开文件" }));
    await waitFor(() =>
      expect(bridge.fsOpen).toHaveBeenCalledWith("D:\\Novel\\A\\outlines\\vol1.md"),
    );
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("无法打开本地文件")),
    );
  });

  it("本地文件不存在时明确提示，不静默失败", async () => {
    const planned = {
      ...makeSnapshot().deliverables[0],
      id: "d2",
      title: "待提交物",
      status: "planned",
      acceptedAt: null,
      targetPath: "missing.md",
      revision: 2,
    };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [planned] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableHistory.mockResolvedValue([]);
    bridge.fsStat.mockResolvedValue([{ path: "D:\\Novel\\A\\missing.md", exists: false, kind: "missing" }]);

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /待提交物/ });
    fireEvent.click(screen.getByRole("button", { name: "打开文件" }));

    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("本地文件不存在")),
    );
    expect(bridge.fsOpen).not.toHaveBeenCalled();
  });

  it("外部链接：非法协议被拒绝，不调用系统打开", async () => {
    const planned = {
      ...makeSnapshot().deliverables[0],
      id: "d2",
      title: "待提交物",
      status: "planned",
      acceptedAt: null,
      externalUrl: "javascript:alert(1)",
      revision: 2,
    };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [planned] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableHistory.mockResolvedValue([]);

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /待提交物/ });
    fireEvent.click(screen.getByRole("button", { name: "打开链接" }));

    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("外部链接无效")),
    );
    expect(externalApi.openExternalUrl).not.toHaveBeenCalled();
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it("外部链接：合法 https 地址交给系统打开能力", async () => {
    const planned = {
      ...makeSnapshot().deliverables[0],
      id: "d2",
      title: "待提交物",
      status: "planned",
      acceptedAt: null,
      externalUrl: "https://example.com/brief",
      revision: 2,
    };
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [planned] }));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    bridge.projectHubDeliverableHistory.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));
    const list = await screen.findByRole("list", { name: "交付物清单" });
    await within(list).findByRole("button", { name: /待提交物/ });
    fireEvent.click(screen.getByRole("button", { name: "打开链接" }));

    await waitFor(() =>
      expect(openExternalUrl).toHaveBeenCalledWith(expect.stringContaining("https://example.com/brief")),
    );
  });
});

describe("ADR-0027 当前计划恢复", () => {
  const noActive = () => {
    const base = makeSnapshot();
    return { ...base, project: { ...base.project, activePlanId: null }, planId: null };
  };
  const plan = (id: string, isActive = false, archived = false) => ({
    id, projectId: "p1", name: "项目备用计划", description: "", status: "planning",
    targetDate: null, isActive, archived, revision: 2, createdAt: STAMP, updatedAt: STAMP,
  });

  beforeEach(() => {
    localStorage.clear();
    planApi.projectHubPlanList.mockReset().mockResolvedValue([]);
    planApi.projectHubPlanCreate.mockReset();
    planApi.projectHubPlanActivate.mockReset();
    planApi.projectHubPlanFindCreated.mockReset();
    planApi.projectHubPlanRestore.mockReset();
  });

  it("没有当前计划时显示属于本项目的计划，显式激活后刷新项目快照及计划", async () => {
    bridge.projectHubGetProject.mockResolvedValueOnce(noActive()).mockResolvedValue(makeSnapshot());
    planApi.projectHubPlanList.mockResolvedValueOnce([plan("plan-1")]).mockResolvedValue([plan("plan-1", true)]);
    planApi.projectHubPlanActivate.mockResolvedValue(plan("plan-1", true));
    renderPanel();
    await screen.findByTestId("pm-plan-no-plan");
    fireEvent.click(await screen.findByRole("button", { name: "激活计划" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认激活" }));
    await waitFor(() => expect(planApi.projectHubPlanActivate).toHaveBeenCalledWith("p1", "plan-1", 3));
    await waitFor(() => expect(screen.queryByTestId("pm-plan-no-plan")).toBeNull());
    expect(planApi.projectHubPlanList).toHaveBeenCalledTimes(2);
  });

  it("创建只由显式确认发生；已归档项目只读", async () => {
    bridge.projectHubGetProject.mockResolvedValue(noActive());
    planApi.projectHubPlanCreate.mockResolvedValue(plan("plan-1", true));
    const active = renderPanel();
    await screen.findByText("本项目还没有计划。");
    fireEvent.click(screen.getByRole("button", { name: "创建并激活新计划" }));
    expect(planApi.projectHubPlanCreate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "创建并激活" }));
    await waitFor(() => expect(planApi.projectHubPlanCreate).toHaveBeenCalledWith("p1", 3, expect.any(String)));
    await screen.findByText("已创建并激活计划");
    expect(readPendingPlanCreate("p1")).toBeNull();
    active.view.unmount();
    planApi.projectHubPlanList.mockResolvedValue([plan("plan-archive", false, true)]);
    renderPanel({ archived: true });
    await screen.findByText(/项目备用计划/);
    expect(screen.queryByRole("button", { name: "创建并激活新计划" })).toBeNull();
    expect(screen.queryByRole("button", { name: "激活计划" })).toBeNull();
    expect(screen.queryByRole("button", { name: /恢复计划/ })).toBeNull();
  });

  it("响应丢失后核对同一请求的权威回执，已提交则不重复写入", async () => {
    bridge.projectHubGetProject.mockResolvedValueOnce(noActive()).mockResolvedValue(makeSnapshot());
    planApi.projectHubPlanCreate.mockRejectedValueOnce(new Error("通信超时"));
    planApi.projectHubPlanFindCreated.mockResolvedValueOnce({ status: "created", plan: plan("plan-1", true) });
    renderPanel();
    await screen.findByText("本项目还没有计划。");
    fireEvent.click(screen.getByRole("button", { name: "创建并激活新计划" }));
    fireEvent.click(await screen.findByRole("button", { name: "创建并激活" }));
    await screen.findByText("已核实：该请求已经创建计划，未重复创建");
    expect(planApi.projectHubPlanCreate).toHaveBeenCalledTimes(1);
    expect(planApi.projectHubPlanFindCreated).toHaveBeenCalledWith("p1", planApi.projectHubPlanCreate.mock.calls[0][2]);
    await waitFor(() => expect(planApi.projectHubPlanList).toHaveBeenCalledTimes(2));
    expect(bridge.projectHubGetProject).toHaveBeenCalledTimes(2);
  });

  it("核对失败时不重发；查无回执后明确使用同一 ID 重试", async () => {
    bridge.projectHubGetProject.mockResolvedValue(noActive());
    planApi.projectHubPlanCreate.mockRejectedValueOnce(new Error("通信超时")).mockResolvedValueOnce(plan("plan-1", true));
    planApi.projectHubPlanFindCreated.mockResolvedValueOnce({ status: "not_created" })
      .mockRejectedValueOnce(new Error("核实通道暂不可用")).mockResolvedValueOnce({ status: "not_created" });
    renderPanel();
    await screen.findByText("本项目还没有计划。");
    fireEvent.click(screen.getByRole("button", { name: "创建并激活新计划" }));
    fireEvent.click(await screen.findByRole("button", { name: "创建并激活" }));
    await screen.findByText(/尚未查到此请求的创建记录/);
    const retry = await screen.findByRole("button", { name: "核实并继续" }) as HTMLButtonElement;
    await waitFor(() => expect(retry.disabled).toBe(false));
    fireEvent.click(retry);
    await screen.findByText(/暂时无法核实上次创建结果/);
    expect(planApi.projectHubPlanCreate).toHaveBeenCalledTimes(1);
    expect(readPendingPlanCreate("p1")).toBe(planApi.projectHubPlanCreate.mock.calls[0][2]);
    await waitFor(() => expect(retry.disabled).toBe(false));
    fireEvent.click(retry);
    await screen.findByText("已创建并激活计划");
    expect(planApi.projectHubPlanCreate).toHaveBeenCalledTimes(2);
    expect(planApi.projectHubPlanCreate.mock.calls[1]).toEqual(planApi.projectHubPlanCreate.mock.calls[0]);
    expect(planApi.projectHubPlanFindCreated.mock.invocationCallOrder[2])
      .toBeLessThan(planApi.projectHubPlanCreate.mock.invocationCallOrder[1]);
  });

  it("从计划管理页离开再返回时，仍能核实保存未确认的同一请求", async () => {
    bridge.projectHubGetProject.mockResolvedValue(noActive());
    planApi.projectHubPlanCreate.mockRejectedValueOnce(new Error("通信中断"));
    planApi.projectHubPlanFindCreated.mockResolvedValueOnce({ status: "not_created" })
      .mockResolvedValueOnce({ status: "created", plan: plan("plan-1", true) });
    const first = renderPanel();
    await screen.findByText("本项目还没有计划。");
    fireEvent.click(screen.getByRole("button", { name: "创建并激活新计划" }));
    fireEvent.click(await screen.findByRole("button", { name: "创建并激活" }));
    await screen.findByText(/尚未查到此请求的创建记录/);
    first.view.unmount();

    renderPanel();
    await screen.findByText("本项目还没有计划。");

    await screen.findByText("已核实：该请求已经创建计划，未重复创建");
    expect(planApi.projectHubPlanCreate).toHaveBeenCalledTimes(1);
    expect(planApi.projectHubPlanFindCreated.mock.calls[1]).toEqual(planApi.projectHubPlanFindCreated.mock.calls[0]);
  });

  it("初次加载无回执只恢复原请求，不自动写入；用户确认后沿用原 ID", async () => {
    bridge.projectHubGetProject.mockResolvedValue(noActive());
    await acquirePendingPlanCreate("p1", () => "from-previous-webview");
    await acquirePendingPlanCreate("p2", () => "other-project-token");
    planApi.projectHubPlanFindCreated.mockResolvedValue({ status: "not_created" });
    planApi.projectHubPlanCreate.mockResolvedValue(plan("new", true));
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "继续上次创建" }));
    expect(planApi.projectHubPlanCreate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "核实并继续" }));
    await screen.findByText("已创建并激活计划");
    expect(planApi.projectHubPlanFindCreated.mock.calls).toEqual([
      ["p1", "from-previous-webview"], ["p1", "from-previous-webview"],
    ]);
    expect(planApi.projectHubPlanCreate).toHaveBeenCalledWith("p1", 3, "from-previous-webview");
    expect(readPendingPlanCreate("p1")).toBeNull();
    expect(readPendingPlanCreate("p2")).toBe("other-project-token");
  });

  it("装载时数据库不可用或旧版回执不兼容均保留原 ID 且不允许新建", async () => {
    bridge.projectHubGetProject.mockResolvedValue(noActive());
    await acquirePendingPlanCreate("p1", () => "unconfirmed");
    planApi.projectHubPlanFindCreated.mockRejectedValueOnce(new Error("数据库暂不可用"))
      .mockResolvedValueOnce(null);
    renderPanel();
    await screen.findByText(/数据库暂不可用/);
    expect(screen.queryByRole("button", { name: "创建并激活新计划" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新核实" }));
    await screen.findByText(/计划回执格式不兼容/);
    expect(readPendingPlanCreate("p1")).toBe("unconfirmed");
    expect(planApi.projectHubPlanCreate).not.toHaveBeenCalled();
  });

  it("终结回执不会重放，用户确认放弃后才允许使用新 ID", async () => {
    bridge.projectHubGetProject.mockResolvedValue(noActive());
    await acquirePendingPlanCreate("p1", () => "deleted-plan");
    planApi.projectHubPlanFindCreated.mockResolvedValue({ status: "created_but_deleted" });
    planApi.projectHubPlanCreate.mockResolvedValue(plan("new", true));
    renderPanel();
    await screen.findByText(/该计划后来被删除/);
    expect(screen.queryByRole("button", { name: "创建并激活新计划" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "放弃旧请求" }));
    expect(readPendingPlanCreate("p1")).toBe("deleted-plan");
    fireEvent.click(await screen.findByRole("button", { name: "确认放弃" }));
    await screen.findByText(/已放弃旧请求/);
    expect(readPendingPlanCreate("p1")).toBeNull();
    expect(planApi.projectHubPlanCreate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "创建并激活新计划" }));
    fireEvent.click(await screen.findByRole("button", { name: "创建并激活" }));
    await screen.findByText("已创建并激活计划");
    expect(planApi.projectHubPlanCreate.mock.calls[0][2]).not.toBe("deleted-plan");
  });

  it("本机待处理记录写入失败时不调用计划创建", async () => {
    bridge.projectHubGetProject.mockResolvedValue(noActive());
    renderPanel();
    const button = await screen.findByRole("button", { name: "创建并激活新计划" });
    const reject = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("磁盘不可写"); });
    try {
      fireEvent.click(button);
      fireEvent.click(await screen.findByRole("button", { name: "创建并激活" }));
      await screen.findByText("磁盘不可写");
      expect(planApi.projectHubPlanCreate).not.toHaveBeenCalled();
    } finally { reject.mockRestore(); }
  });

  it("同日同名计划有序号；归档恢复失败不会显示成功，可显式选择恢复并激活", async () => {
    bridge.projectHubGetProject.mockResolvedValue(noActive());
    planApi.projectHubPlanList.mockResolvedValue([plan("x"), plan("z", false, true), plan("a")]);
    planApi.projectHubPlanRestore.mockRejectedValueOnce(new Error("计划版本冲突"))
      .mockResolvedValueOnce(plan("z", true));
    renderPanel();
    const others = await screen.findByRole("list", { name: "其他计划" });
    expect(within(others).getByText("计划 1")).toBeTruthy();
    expect(within(others).getByText("计划 2")).toBeTruthy();
    expect(within(others).getByText(/#x · 项目备用计划/)).toBeTruthy();
    const old = screen.getByRole("list", { name: "计划历史" });
    expect(within(old).getByText("计划 3")).toBeTruthy();
    fireEvent.click(within(old).getByRole("button", { name: /恢复计划/ }));
    const confirm = await screen.findByRole("button", { name: "确认恢复" }) as HTMLButtonElement;
    fireEvent.click(confirm);
    await screen.findByText(/计划版本冲突/);
    expect(planApi.projectHubPlanRestore).toHaveBeenNthCalledWith(1, "p1", "z", 3, false);
    expect(screen.queryByText("已恢复并激活计划")).toBeNull();
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(screen.getByRole("checkbox", { name: "恢复后设为当前计划" }));
    fireEvent.click(confirm);
    await screen.findByText("已恢复并激活计划");
    expect(planApi.projectHubPlanRestore).toHaveBeenNthCalledWith(2, "p1", "z", 3, true);
  });

});
