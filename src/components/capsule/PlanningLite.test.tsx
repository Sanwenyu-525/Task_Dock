/**
 * @vitest-environment jsdom
 */
//! 规划中心胶囊面板（PlanningLite）行为测试：真实 store + mock 后端命令。
//!
//! 覆盖：
//! - 首屏读取项目并选择第一个未归档项目，渲染真实功能与进度；
//! - 空项目只请求一次（v0.7「空项目 effect 无限重发 IPC」回归）；
//! - 步骤勾选走真实 `planningUpdateStep`，失败不伪造完成；
//! - 项目切换走二级视图，不弹会被 Win32 区域裁掉的下拉浮层；
//! - 读取失败显示重试且不冒充「还没有项目」；完整入口仍可用。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const planningListProjects = vi.fn();
const planningListFeatures = vi.fn();
const planningListMilestones = vi.fn();
const planningUpdateStep = vi.fn();
const onPlanningChanged = vi.fn(async (_cb: () => void) => () => {});
const openWorkbenchPage = vi.fn(
  async (_tab: string, _projectId?: string | null) => ({ status: "succeeded", error: null as string | null }),
);
const openRoadmapFocus = vi.fn(
  async (_target: { projectId: string; planId?: string; featureId?: string }) => ({ status: "succeeded", error: null as string | null }),
);

vi.mock("../../lib/bridge", () => ({
  planningListProjects: (...a: unknown[]) => planningListProjects(...a),
  planningListFeatures: (...a: unknown[]) => planningListFeatures(...a),
  planningListMilestones: (...a: unknown[]) => planningListMilestones(...a),
  planningUpdateStep: (...a: unknown[]) => planningUpdateStep(...a),
  planningCreateProject: vi.fn(),
  planningUpdateProjectRoot: vi.fn(),
  planningUpdatePlan: vi.fn(),
  planningUpdateProjectAndPlan: vi.fn(),
  planningArchiveProject: vi.fn(),
  planningDeleteProject: vi.fn(),
  planningReorderProjects: vi.fn(),
  planningCreateFeature: vi.fn(),
  planningUpdateFeature: vi.fn(),
  planningDeleteFeature: vi.fn(),
  planningReorderFeatures: vi.fn(),
  planningAddStep: vi.fn(),
  planningDeleteStep: vi.fn(),
  planningReorderSteps: vi.fn(),
  planningCreateMilestone: vi.fn(),
  planningUpdateMilestone: vi.fn(),
  planningDeleteMilestone: vi.fn(),
  planningActivityPage: vi.fn(),
  planningAddNote: vi.fn(),
  onPlanningChanged: (cb: () => void) => onPlanningChanged(cb),
  // 运行时文案常量：与完整面板同一份 PLANNING_PROJECT_STATUS_LABELS（见 src/lib/bridge/agents.ts）
  PLANNING_PROJECT_STATUS_LABELS: {
    planning: "规划中",
    in_progress: "进行中",
    paused: "已暂停",
    completed: "已完成",
  },
}));

vi.mock("./actions", () => ({
  // 完整规划直达唯一工作台，失败由面板内可见区域呈现。
  // openRoadmapFocus({ projectId, planId, featureId? }) = 项目根/计划/功能定位。
  openWorkbenchPage: (tab: string, projectId?: string | null) => openWorkbenchPage(tab, projectId),
  openRoadmapFocus: (target: { projectId: string; planId?: string; featureId?: string }) => openRoadmapFocus(target),
}));

vi.mock("../roadmap/PlanningBits", () => ({
  PlanningFeatureStatusBadge: ({ status }: { status: string }) => (
    <span data-testid="status">{status}</span>
  ),
  PlanningProgressBar: ({ value }: { value: number }) => (
    <span data-testid="progress">{value}%</span>
  ),
}));

import type { PlanningFeature, PlanningProject } from "../../lib/bridge";
import { usePlanningStore } from "../../store/usePlanningStore";
import PlanningLite from "./PlanningLite";

function project(over: Partial<PlanningProject> = {}): PlanningProject {
  return {
    id: "p1",
    workspace_project_id: "wp1",
    name: "产品路线",
    description: "",
    status: "in_progress",
    archived: false,
    target_date: null,
    sort_order: 0,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    stats: {
      feature_total: 2,
      feature_completed: 0,
      feature_in_progress: 1,
      feature_blocked: 0,
      feature_planned: 1,
      feature_review: 0,
      feature_paused: 0,
      has_features: true,
      progress_percent: 0,
    },
    ...over,
  };
}

function feature(over: Partial<PlanningFeature> = {}): PlanningFeature {
  return {
    id: "f1",
    project_id: "p1",
    title: "登录流程",
    description: "支持邮箱登录",
    acceptance_criteria: "输入合法邮箱可以登录",
    status: "in_progress",
    priority: "P0",
    milestone_id: null,
    milestone_name: null,
    target_date: null,
    sort_order: 0,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    completed_at: null,
    revision: 1,
    steps: [
      {
        id: "s1",
        feature_id: "f1",
        title: "设计表单",
        done: false,
        sort_order: 0,
        created_at: "2026-11-01T00:00:00Z",
        updated_at: "2026-11-01T00:00:00Z",
        completed_at: null,
      },
    ],
    step_total: 1,
    step_done: 0,
    ...over,
  };
}

function resetStore() {
  usePlanningStore.setState({
    plans: [],
    plansLoading: false,
    plansError: null,
    activePlanId: null,
    features: [],
    featuresLoading: false,
    featuresError: null,
    loadedForPlan: null,
    milestones: [],
    milestonesLoading: false,
    milestonesError: null,
    activity: [],
    activityHasMore: false,
    activityLoading: false,
    activityError: null,
    activityScope: null,
  });
}

beforeEach(() => {
  cleanup();
  planningListProjects.mockReset();
  planningListFeatures.mockReset();
  planningListMilestones.mockReset();
  planningUpdateStep.mockReset();
  onPlanningChanged.mockClear();
  openWorkbenchPage.mockReset();
  openRoadmapFocus.mockReset();
  openWorkbenchPage.mockResolvedValue({ status: "succeeded", error: null });
  openRoadmapFocus.mockResolvedValue({ status: "succeeded", error: null });
  resetStore();
});

afterEach(() => cleanup());

describe("PlanningLite", () => {
  it("读取项目并选择第一个未归档项目，渲染功能与步骤进度", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);

    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());
    expect(planningListProjects).toHaveBeenCalledTimes(1);
    expect(planningListFeatures).toHaveBeenCalledWith("p1");
    expect(screen.getByText(/产品路线 · 0\/1 完成 · 0%/)).toBeTruthy();
    expect(screen.getByText("0/1 步骤")).toBeTruthy();
  });

  it("空项目只请求一次：项目/功能都不会被 effect 反复重发", async () => {
    planningListProjects.mockResolvedValue([
      project({
        stats: {
          feature_total: 0,
          feature_completed: 0,
          feature_in_progress: 0,
          feature_blocked: 0,
          feature_planned: 0,
          feature_review: 0,
          feature_paused: 0,
          has_features: false,
          progress_percent: 0,
        },
      }),
    ]);
    planningListFeatures.mockResolvedValue([]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);

    await waitFor(() => expect(screen.getByText("这个计划还没有功能")).toBeTruthy());
    await new Promise((resolve) => window.setTimeout(resolve, 60));
    expect(planningListProjects).toHaveBeenCalledTimes(1);
    expect(planningListFeatures).toHaveBeenCalledTimes(1);
  });

  it("没有任何用户项目时默认展示内置路线图，而不是空态", async () => {
    planningListProjects.mockResolvedValue([]);

    render(<PlanningLite />);

    await waitFor(() => expect(screen.getByText("全局快速捕获")).toBeTruthy());
    expect(
      screen.getByRole("tab", { name: "内置路线图" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByText(/内置路线图 · \d+ 项 · 已实现 \d+/)).toBeTruthy();
    expect(screen.queryByText("还没有计划")).toBeNull();
    expect(screen.queryByText("去工作空间创建项目")).toBeNull();
    expect(planningListFeatures).not.toHaveBeenCalled();
    expect(planningListMilestones).not.toHaveBeenCalled();

    // 只读目录也能就地展开详情，不需要额外 IPC。
    fireEvent.click(screen.getByRole("button", { name: "查看「全局快速捕获」详情" }));
    expect(screen.getByRole("button", { name: "收起「全局快速捕获」详情" })).toBeTruthy();
    const detail = screen.getByRole("button", { name: "收起「全局快速捕获」详情" }).getAttribute("aria-controls");
    fireEvent.click(within(document.getElementById(detail!)!).getByRole("button", { name: "完整规划" }));
    expect(openWorkbenchPage).toHaveBeenCalledWith("roadmap", undefined);
  });

  it("来源开关：内置路线图与我的计划互不影响，切回恢复用户功能", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());

    fireEvent.click(screen.getByRole("tab", { name: "内置路线图" }));
    expect(await screen.findByText("全局快速捕获")).toBeTruthy();
    expect(screen.queryByText("登录流程")).toBeNull();
    expect(screen.getByText("只读 · 来自功能目录")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "我的计划" }));
    expect(await screen.findByText("登录流程")).toBeTruthy();
    expect(screen.queryByText("全局快速捕获")).toBeNull();
  });

  it("步骤勾选调用真实命令；成功后使用后端权威实体更新勾选态", async () => {
    const initial = feature();
    const updated = feature({
      step_done: 1,
      steps: [{ ...initial.steps[0], done: true, completed_at: "2026-11-07T00:00:00Z" }],
    });
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([initial]);
    planningListMilestones.mockResolvedValue([]);
    planningUpdateStep.mockResolvedValue(updated);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "查看「登录流程」详情" }));
    fireEvent.click(screen.getByRole("button", { name: "完成步骤「设计表单」" }));

    await waitFor(() => expect(planningUpdateStep).toHaveBeenCalledWith("s1", { done: true }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "重新打开步骤「设计表单」" })).toBeTruthy(),
    );
    expect(screen.getByText("1/1 步骤")).toBeTruthy();
  });

  it("步骤更新失败：保留未完成态并提示，不伪装成功", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);
    planningUpdateStep.mockRejectedValue(new Error("db busy"));

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "查看「登录流程」详情" }));
    fireEvent.click(screen.getByRole("button", { name: "完成步骤「设计表单」" }));

    await waitFor(() => expect(screen.getByText("步骤更新失败，请重试")).toBeTruthy());
    expect(screen.getByRole("button", { name: "完成步骤「设计表单」" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重新打开步骤「设计表单」" })).toBeNull();
  });

  it("双来源功能卡与项目行都挂 .cap-card（共用同一张卡片内核）", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());

    // 我的计划：功能卡由共享内核提供（cap-card + cap-plan-feature）
    const mineCard = screen.getByText("登录流程").closest(".cap-plan-feature");
    expect(mineCard?.classList.contains("cap-card")).toBe(true);

    // 项目行（二级视图）：同样是 Card 级表面，不再挂扁平行的 cap-item
    fireEvent.click(screen.getByRole("button", { name: "切换计划" }));
    const projectCard = screen.getByRole("button", { name: "查看计划「产品路线」" });
    expect(projectCard.classList.contains("cap-card")).toBe(true);
    expect(projectCard.classList.contains("is-interactive")).toBe(true);
    expect(projectCard.classList.contains("cap-item")).toBe(false);

    // 内置路线图：只读目录的功能卡走同一内核（不是第二套卡片壳）
    fireEvent.click(screen.getByRole("button", { name: "返回规划面板" }));
    fireEvent.click(screen.getByRole("tab", { name: "内置路线图" }));
    const builtinCard = (await screen.findByText("全局快速捕获")).closest(".cap-plan-feature");
    expect(builtinCard?.classList.contains("cap-card")).toBe(true);
  });

  it("项目切换走面板内二级视图：选择后加载对应项目功能", async () => {
    const second = project({ id: "p2", name: "增长实验", sort_order: 1 });
    planningListProjects.mockResolvedValue([project(), second]);
    planningListFeatures.mockImplementation(async (id: string) =>
      id === "p2" ? [feature({ id: "f2", project_id: "p2", title: "邀请码实验" })] : [feature()],
    );
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "切换计划" }));
    fireEvent.click(screen.getByRole("button", { name: "查看计划「增长实验」" }));

    await waitFor(() => expect(planningListFeatures).toHaveBeenCalledWith("p2"));
    await waitFor(() => expect(screen.getByText("邀请码实验")).toBeTruthy());
  });

  it("计划读取失败：显示重试，不冒充「还没有计划」", async () => {
    planningListProjects.mockRejectedValue(new Error("network down"));

    render(<PlanningLite />);

    await waitFor(() => expect(screen.getByText("计划列表读取失败")).toBeTruthy());
    expect(screen.queryByText("还没有计划")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(planningListProjects).toHaveBeenCalledTimes(2));
  });

  it("底栏「完整计划」分别携带项目根和计划 ID，不把计划 ID 当项目根", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());

    // 根与计划使用不同 ID，防止工作台把 p1 当成不存在的项目根。
    fireEvent.click(screen.getByRole("button", { name: "完整计划" }));
    expect(openRoadmapFocus).toHaveBeenCalledWith({ projectId: "wp1", planId: "p1" });
    expect(openWorkbenchPage).not.toHaveBeenCalled();
  });

  it("未选择计划（读取失败）时完整入口去工作空间，不携带陈旧项目定位", async () => {
    // 没有可定位计划时去工作空间；不能把陈旧的计划 id 下发为项目根。
    planningListProjects.mockRejectedValue(new Error("planning db unavailable"));

    render(<PlanningLite />);

    const button = await screen.findByRole("button", { name: "完整计划" });
    fireEvent.click(button);
    expect(openWorkbenchPage).toHaveBeenCalledTimes(1);
    expect(openWorkbenchPage.mock.calls[0][0]).toBe("workspace");
    expect(openWorkbenchPage.mock.calls[0][1]).toBeUndefined();
    expect(openRoadmapFocus).not.toHaveBeenCalled();
  });

  it("功能详情的完整入口携带项目根、计划和功能 ID", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());

    // 展开功能详情，点击详情内的完整计划入口。
    // 功能级聚焦经跨窗协议 objectId 下发，由工作台窗口内 PlanningWorkspace 消费。
    fireEvent.click(screen.getByRole("button", { name: /查看「登录流程」详情/ }));
    const detailBtn = screen
      .getAllByRole("button", { name: "完整计划" })
      .find((el) => el.className.includes("cap-mini"));
    expect(detailBtn).toBeTruthy();
    fireEvent.click(detailBtn!);
    expect(openRoadmapFocus).toHaveBeenCalledTimes(1);
    expect(openRoadmapFocus).toHaveBeenCalledWith({ projectId: "wp1", planId: "p1", featureId: "f1" });
    expect(openWorkbenchPage).not.toHaveBeenCalled();
  });

  it("打开所属项目只使用项目根，不改变胶囊当前计划", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);
    render(<PlanningLite />);
    await screen.findByText("登录流程");
    fireEvent.click(screen.getByRole("button", { name: "打开所属项目" }));
    expect(openWorkbenchPage).toHaveBeenCalledWith("workspace", "wp1");
    expect(usePlanningStore.getState().activePlanId).toBe("p1");
    expect(openRoadmapFocus).not.toHaveBeenCalled();
  });

  it("空计划的添加入口仍定位该计划，而不是项目的默认计划", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([]);
    planningListMilestones.mockResolvedValue([]);
    render(<PlanningLite />);
    fireEvent.click(await screen.findByRole("button", { name: "去完整计划添加" }));
    expect(openRoadmapFocus).toHaveBeenCalledWith({ projectId: "wp1", planId: "p1" });
  });

  it("未关联旧计划保留功能和步骤，但完整入口明确反馈且不错误导航", async () => {
    planningListProjects.mockResolvedValue([project({ workspace_project_id: null })]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);
    render(<PlanningLite />);
    await screen.findByText("登录流程");
    expect(screen.queryByRole("button", { name: "打开所属项目" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "完整计划" }));
    fireEvent.click(screen.getByRole("button", { name: "查看「登录流程」详情" }));
    expect(screen.getByRole("button", { name: "完成步骤「设计表单」" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "完整计划" })
      .find((el) => el.className.includes("cap-mini"))!);
    expect(screen.getByText("该计划未关联项目（旧数据），无法打开完整计划")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "切换计划" }));
    expect(screen.getByRole("alert").textContent).toContain("该计划未关联项目");
    expect(openRoadmapFocus).not.toHaveBeenCalled();
    expect(openWorkbenchPage).not.toHaveBeenCalled();
  });

  it.each(["项目", "计划", "功能"])("%s导航失败原因留在胶囊面板内，切换视图仍可见", async (target) => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);
    const failure = { status: "failed", error: "目标工作台不可用，请重试或检查窗口状态" };
    const pending = { status: "pending", error: null, pending: true, settled: Promise.resolve(failure) };
    openWorkbenchPage.mockResolvedValue(pending);
    openRoadmapFocus.mockResolvedValue(failure);
    render(<PlanningLite />);
    await screen.findByText("登录流程");
    if (target === "项目") fireEvent.click(screen.getByRole("button", { name: "打开所属项目" }));
    else if (target === "功能") {
      fireEvent.click(screen.getByRole("button", { name: "查看「登录流程」详情" }));
      fireEvent.click(screen.getAllByRole("button", { name: "完整计划" })
        .find((el) => el.className.includes("cap-mini"))!);
    } else fireEvent.click(screen.getByRole("button", { name: "完整计划" }));
    expect((await screen.findByRole("alert")).textContent).toContain(failure.error);
    fireEvent.click(screen.getByRole("button", { name: "切换计划" }));
    expect(screen.getByRole("alert").textContent).toContain(failure.error);
  });

  it("快速查找：客户端过滤已加载功能（含内置目录），不新增 IPC", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([
      feature(),
      feature({ id: "f2", title: "导出报表", description: "按周导出" }),
    ]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());
    const callsBefore = planningListFeatures.mock.calls.length;

    fireEvent.change(screen.getByLabelText("查找规划功能"), {
      target: { value: "导出" },
    });
    // 250ms 防抖后过滤生效：未命中的「登录流程」从列表消失
    await waitFor(() => expect(screen.queryByText("登录流程")).toBeNull(), { timeout: 1000 });
    expect(screen.getByText("导出报表")).toBeTruthy();
    // 客户端过滤：不重发功能查询
    expect(planningListFeatures.mock.calls.length).toBe(callsBefore);

    // 清空搜索恢复完整列表
    fireEvent.change(screen.getByLabelText("查找规划功能"), { target: { value: "" } });
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy(), { timeout: 1000 });
    expect(screen.getByText("导出报表")).toBeTruthy();
  });

  it("快速查找覆盖验收标准与步骤标题（与完整面板同字段）", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([
      feature(),
      feature({
        id: "f2",
        title: "导出报表",
        description: "按周导出",
        acceptance_criteria: "支持 CSV 下载",
        steps: [],
        step_total: 0,
        step_done: 0,
      }),
    ]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());

    // 命中验收标准（旧实现只搜标题 + 描述）
    fireEvent.change(screen.getByLabelText("查找规划功能"), { target: { value: "CSV" } });
    await waitFor(() => expect(screen.queryByText("登录流程")).toBeNull(), { timeout: 1000 });
    expect(screen.getByText("导出报表")).toBeTruthy();

    // 命中步骤标题
    fireEvent.change(screen.getByLabelText("查找规划功能"), { target: { value: "设计表单" } });
    await waitFor(() => expect(screen.queryByText("导出报表")).toBeNull(), { timeout: 1000 });
    expect(screen.getByText("登录流程")).toBeTruthy();
  });

  it("功能详情：目标日期与多行验收标准与完整面板同口径", async () => {
    planningListProjects.mockResolvedValue([project()]);
    planningListFeatures.mockResolvedValue([
      feature({
        target_date: "2026-12-31",
        acceptance_criteria: "输入合法邮箱可以登录\n错误提示可见",
      }),
    ]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /查看「登录流程」详情/ }));

    expect(screen.getByText("目标日期")).toBeTruthy();
    expect(screen.getByText("2026-12-31")).toBeTruthy();
    const list = document.querySelector(".cap-plan-acceptance");
    expect(list?.querySelectorAll("li").length).toBe(2);
    expect(screen.getByText("输入合法邮箱可以登录")).toBeTruthy();
    expect(screen.getByText("错误提示可见")).toBeTruthy();
  });

  it("计划列表卡显示计划执行状态（与完整面板计划卡同口径）", async () => {
    planningListProjects.mockResolvedValue([
      project(),
      project({ id: "p2", name: "增长实验", status: "planning", sort_order: 1 }),
    ]);
    planningListFeatures.mockResolvedValue([feature()]);
    planningListMilestones.mockResolvedValue([]);

    render(<PlanningLite />);
    await waitFor(() => expect(screen.getByText("登录流程")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "切换计划" }));

    expect(screen.getByRole("button", { name: "查看计划「产品路线」" }).textContent).toContain(
      "进行中",
    );
    expect(screen.getByRole("button", { name: "查看计划「增长实验」" }).textContent).toContain(
      "规划中",
    );
  });
});
