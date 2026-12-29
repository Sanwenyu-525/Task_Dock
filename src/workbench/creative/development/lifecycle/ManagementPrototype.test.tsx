// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectHubSnapshot, WorkspaceProject } from "../../../../lib/bridge";
import { FIXTURE_TIME, lifecycleItem, lifecyclePage } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({
  projectHubGetProject: vi.fn(), projectHubPlanList: vi.fn(),
  queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(),
  queryLifecycleQualityQueue: vi.fn(), queryLifecycleQuality: vi.fn(),
  queryLifecycleReleases: vi.fn(), queryLifecycleRoadmap: vi.fn(),
}));

vi.mock("../../../../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/bridge")>(),
  projectHubGetProject: api.projectHubGetProject,
  projectHubPlanList: api.projectHubPlanList,
}));
vi.mock("../../../../lib/developmentLifecycle", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: api.queryLifecycleItems,
  queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/developmentLifecycleDelivery")>(),
  queryLifecycleQualityQueue: api.queryLifecycleQualityQueue,
  queryLifecycleQuality: api.queryLifecycleQuality,
  queryLifecycleReleases: api.queryLifecycleReleases,
  queryLifecycleRoadmap: api.queryLifecycleRoadmap,
}));
vi.mock("../../../components/roadmap/PlanningWorkspace", () => ({
  default: () => <section aria-label="正式规划编辑器">规划编辑器</section>,
}));
vi.mock("../../../ProjectPlanContainers", () => ({ default: () => null }));

import ProjectManagementPanel, { type ProjectManagementView } from "../../../ProjectManagementPanel";
import { LifecycleWorkspace } from "./LifecycleWorkspace";

const STAMP = FIXTURE_TIME;

function project(kind: WorkspaceProject["kind"] = "development"): WorkspaceProject {
  return {
    id: "root-proto", name: "原型研发项目", kind, status: "active", rootPath: "D:/proto", rootExists: true,
    devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
    createdAt: STAMP, updatedAt: STAMP,
  };
}

function snapshot(): ProjectHubSnapshot {
  return {
    project: {
      id: "root-proto", name: "原型研发项目", kind: "development", status: "active",
      description: "桌面端研发管理", goal: "完成九模块收口", targetDate: "2027-01-31", activePlanId: "plan-a",
      createdAt: STAMP, updatedAt: STAMP, revision: 2, phaseCount: 3, taskCount: 10, completedTaskCount: 6,
      capabilityCount: 0, capabilityGapCount: 0, deliverableCount: 1,
    },
    planId: "plan-a",
    goals: [{
      id: "goal-a", parentId: null, title: "稳定版按期发布", note: "里程碑 2/3", kind: "goal", metric: "",
      targetValue: 10, currentValue: 7, unit: "项", status: "active", source: "manual", sortOrder: 0,
      revision: 1, priority: "P1", targetDate: "2027-01-31", lifecycleStageKey: "", createdAt: STAMP, updatedAt: STAMP, links: [],
    }],
    phases: [
      { id: "phase-1", revision: 1, name: "功能收口", description: "", targetDate: "2026-12-14", startDate: "2026-12-01", sortOrder: 1, taskCount: 6, completedTaskCount: 6, featureCount: 0, completedFeatureCount: 0 },
      { id: "phase-2", revision: 1, name: "体验收口", description: "", targetDate: "2026-12-25", startDate: "2026-12-15", sortOrder: 2, taskCount: 8, completedTaskCount: 5, featureCount: 0, completedFeatureCount: 0 },
      { id: "phase-3", revision: 1, name: "稳定版发布", description: "", targetDate: null, startDate: null, sortOrder: 3, taskCount: 0, completedTaskCount: 0, featureCount: 0, completedFeatureCount: 0 },
    ],
    milestones: [],
    features: [{ id: "feat-1", title: "质量闭环", description: "", status: "planned", priority: "P1", milestoneId: "phase-2", acceptanceCriteria: "", targetDate: null, sortOrder: 0 }],
    capabilities: [], tasks: [],
    deliverables: [{
      id: "del-a", title: "安装包", kind: "installer", status: "accepted", phaseId: "phase-1", targetPath: "a.exe",
      externalUrl: "", evidence: "", producedAt: STAMP, acceptedAt: STAMP, submittedAt: STAMP, reviewNote: "",
      rejectReason: "", rejectedAt: null, revision: 1,
    }],
    events: [], risks: ["签名证书待更新"],
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  api.projectHubGetProject.mockImplementation(async (id: string) => ({ ...snapshot(), project: { ...snapshot().project, id } }));
  api.projectHubPlanList.mockResolvedValue([{ id: "plan-a", projectId: "root-proto", name: "0.5 稳定版" }]);
  api.queryLifecycleItems.mockImplementation(async ({ workspaceProjectId }: { workspaceProjectId: string }) => {
    const base = lifecycleItem();
    return { ...lifecyclePage([{ ...base, ref: { ...base.ref, workspaceProjectId } }]), workspaceProjectId };
  });
  api.queryLifecycleObject.mockImplementation(async (ref: unknown) => ({
    item: lifecycleItem(), description: "", relations: [], relationsTruncated: false, ref,
  }));
  api.queryLifecycleQualityQueue.mockResolvedValue({ features: [], total: 0, truncated: false });
  api.queryLifecycleQuality.mockResolvedValue(null);
  api.queryLifecycleReleases.mockResolvedValue({ releases: [], deliverables: [], builds: [], readOnly: false, truncated: false, nextBeforeId: null });
  api.queryLifecycleRoadmap.mockResolvedValue({ total: 0, truncated: false, rows: [] });
});

afterEach(cleanup);

describe("研发管理原型结构复刻", () => {
  it("开发态一级只有 4 个分段页签，label 与 ARIA 回指精确匹配", async () => {
    render(<ProjectManagementPanel project={project()} archived={false} onNotice={vi.fn()} />);
    const management = screen.getByRole("region", { name: "研发管理" });
    const tabs = within(management).getByRole("tablist", { name: "研发管理视图" });
    const items = within(tabs).getAllByRole("tab");
    expect(items.map((tab) => tab.textContent)).toEqual(["工作项", "计划与资源", "交付与质量", "版本与发布"]);
    expect(items.map((tab) => tab.id)).toEqual(["pm-tab-workItems", "pm-tab-planning", "pm-tab-verification", "pm-tab-releases"]);
    expect(items.map((tab) => tab.getAttribute("aria-controls"))).toEqual([
      "pm-panel-workItems", "pm-panel-planning", "pm-panel-verification", "pm-panel-releases",
    ]);
    // 懒挂载契约：初始只挂载工作项容器，未访问的 group 不提前挂载。
    const workPanel = document.getElementById("pm-panel-workItems");
    expect(workPanel?.getAttribute("aria-labelledby")).toBe("pm-tab-workItems");
    expect(document.getElementById("pm-panel-planning")).toBeNull();
    expect(items[0].getAttribute("aria-selected")).toBe("true");
  });

  it("viewRequest 传 plan / capability 时选中计划与资源并同时挂载两个业务块", async () => {
    const req = (token: number, view: ProjectManagementView) => ({ projectId: project().id, token, view });
    const view = render(<ProjectManagementPanel project={project()} archived={false} onNotice={vi.fn()} viewRequest={req(1, "plan")} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: "计划与资源" }).getAttribute("aria-selected")).toBe("true"));
    const planBlock = await waitFor(() => document.getElementById("pm-block-plan") as HTMLElement);
    const capBlock = document.getElementById("pm-block-capability") as HTMLElement;
    expect(planBlock.querySelector(".pm-dev-block-title")?.textContent).toBe("目标与计划");
    expect(capBlock.querySelector(".pm-dev-block-title")?.textContent).toBe("能力与资源");
    expect(document.getElementById("pm-panel-planning")?.hidden).toBe(false);
    // 计划开发态摘要渲染真实结构化目标与阶段卡
    expect(await screen.findByText("完成九模块收口")).toBeTruthy();
    expect(screen.getByRole("button", { name: /功能收口/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /稳定版发布/ })).toBeTruthy();
    expect(document.querySelector(".pm-dev-card-stats")?.textContent).toContain("交付物 1 / 1 已验收");
    expect(document.querySelector(".pm-dev-card-stats")?.textContent).toContain("任务 11 / 14 完成");

    view.rerender(<ProjectManagementPanel project={project()} archived={false} onNotice={vi.fn()} viewRequest={req(2, "capability")} />);
    await waitFor(() => expect(document.getElementById("pm-block-capability")?.closest(".pm-view")?.id).toBe("pm-panel-planning"));
    expect(screen.getByRole("tab", { name: "计划与资源" }).getAttribute("aria-selected")).toBe("true");
  });

  it("viewRequest 传 delivery / quality 时选中交付与质量并同时挂载两个业务块", async () => {
    const req = (token: number, view: ProjectManagementView) => ({ projectId: project().id, token, view });
    const view = render(<ProjectManagementPanel project={project()} archived={false} onNotice={vi.fn()} viewRequest={req(1, "delivery")} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: "交付与质量" }).getAttribute("aria-selected")).toBe("true"));
    const deliveryBlock = await waitFor(() => document.getElementById("pm-block-delivery") as HTMLElement);
    const qualityBlock = document.getElementById("pm-block-quality") as HTMLElement;
    expect(deliveryBlock.querySelector(".pm-dev-block-title")?.textContent).toBe("交付与验收");
    expect(qualityBlock.querySelector(".pm-dev-block-title")?.textContent).toBe("质量与验收");
    expect((await within(qualityBlock).findAllByRole("heading", { name: "质量与验收" }, { timeout: 10000 })).length).toBeGreaterThan(0);
    expect(screen.getByRole("region", { name: "交付与验收" })).toBeTruthy();

    view.rerender(<ProjectManagementPanel project={project()} archived={false} onNotice={vi.fn()} viewRequest={req(2, "quality")} />);
    expect(screen.getByRole("tab", { name: "交付与质量" }).getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("pm-panel-verification")?.hidden).toBe(false);
  });

  it("非 development（novel）仍保持 3 个通用页签与单面板结构", async () => {
    render(<ProjectManagementPanel project={project("novel")} archived={false} onNotice={vi.fn()} />);
    const tabs = await screen.findByRole("tablist", { name: "项目管理视图" });
    await waitFor(() => {
      expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["目标与计划", "能力与资源", "交付与验收"]);
    });
    expect(screen.queryByRole("tab", { name: "工作项" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "工作项视图" })).toBeNull();
    expect(document.getElementById("pm-panel-plan")).not.toBeNull();
    expect(document.getElementById("pm-panel-planning")).toBeNull();
  });

  it("工作项通过 combobox 切换看板/待分诊，筛选默认收起且点击后展开范围与状态", async () => {
    const user = userEvent.setup();
    render(<LifecycleWorkspace workspaceProjectId="root-proto" active archived={false}
      onPlans={vi.fn()} onOpenFeature={vi.fn()} onNotice={vi.fn()} />);
    await screen.findByRole("button", { name: "选择功能需求：文件预览优化" });
    const picker = screen.getByRole("combobox", { name: "工作项视图" });
    expect(picker.textContent).toContain("列表");
    expect(screen.queryByRole("tablist", { name: "工作项视图" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "工作项类型" }).textContent).toContain("全部类型");
    expect(screen.getByRole("combobox", { name: "工作项优先级" })).toBeTruthy();

    expect(screen.queryByRole("combobox", { name: "工作项范围" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "工作项状态" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^筛选/ }));
    expect(screen.getByRole("combobox", { name: "工作项范围" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "工作项状态" })).toBeTruthy();

    const table = screen.getByRole("table", { name: "当前筛选的工作项" });
    const headers = within(table).getAllByRole("columnheader");
    expect(headers).toHaveLength(8);
    expect(headers.slice(0, 7).map((cell) => cell.textContent)).toEqual(
      ["类型", "标题", "业务状态", "优先级", "所属计划", "负责人", "目标日期"],
    );
    expect(headers[7].textContent).toContain("关系摘要");

    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "看板" }));
    expect(await screen.findByRole("region", { name: "工作项看板，可横向滚动" })).toBeTruthy();

    await user.click(screen.getByRole("combobox", { name: "工作项视图" }));
    await user.click(await screen.findByRole("option", { name: "待分诊" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ typeFilter: "triage" }),
    ));
    expect(screen.queryByRole("combobox", { name: "工作项类型" })).toBeNull();
  });
});
