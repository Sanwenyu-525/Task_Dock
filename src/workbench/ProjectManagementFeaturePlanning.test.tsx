// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectHubSnapshot, WorkspaceProject } from "../lib/bridge";
import { registerTabGuard } from "../lib/tabGuard";
import { __resetWindowHostForTests, setWindowHostRole } from "../lib/windowHost";
import { useUiStore } from "../store/useUiStore";
import { FIXTURE_TIME, lifecyclePage } from "./creative/development/lifecycle/lifecycleFixtures.testHelpers";
import { planningDetail, planningFeature, planningIssue, planningLink } from "./creative/development/lifecycle/featurePlanningFixtures.testHelpers";

const api = vi.hoisted(() => ({ projectHubGetProject: vi.fn(), queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(),
  collabIssueGet: vi.fn(), createLifecycleFeature: vi.fn() }));
vi.mock("../lib/bridge", async (original) => ({
  ...await original<typeof import("../lib/bridge")>(), projectHubGetProject: api.projectHubGetProject,
}));
vi.mock("../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../lib/developmentLifecycle")>(),
  queryLifecycleItems: api.queryLifecycleItems, queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../lib/developmentLifecycleTrace", async (original) => ({
  ...await original<typeof import("../lib/developmentLifecycleTrace")>(), createLifecycleFeature: api.createLifecycleFeature,
}));
vi.mock("../lib/collab", async (original) => ({
  ...await original<typeof import("../lib/collab")>(), collabIssueGet: api.collabIssueGet,
}));
// 此处验证真实工作项到项目规划外壳的往返契约；计划编辑器自身另有测试。
vi.mock("../components/roadmap/PlanningWorkspace", () => ({
  default: ({ initialPlanId }: { initialPlanId: string | null }) => <section aria-label="正式规划编辑器">计划 {initialPlanId}</section>,
}));
vi.mock("./ProjectPlanContainers", () => ({ default: () => null }));
import ProjectManagementPanel from "./ProjectManagementPanel";

function project(id = "root-a"): WorkspaceProject {
  return { id, name: id === "root-a" ? "文件工具" : "另一开发项目", kind: "development", status: "active",
    rootPath: "", rootExists: true, devProjectId: null, devProjectExists: false, devProjectName: null,
    note: "", itemCount: 0, taskLinkCount: 0, createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME };
}

function snapshot(id: string): ProjectHubSnapshot {
  return { project: { id, name: project(id).name, kind: "development", status: "active", description: "", goal: "",
    targetDate: null, activePlanId: "plan-a", createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME, revision: 3,
    phaseCount: 0, taskCount: 0, completedTaskCount: 0, capabilityCount: 0, capabilityGapCount: 0, deliverableCount: 0 },
  planId: "plan-a", goals: [], phases: [], milestones: [], features: [], capabilities: [], tasks: [], deliverables: [], events: [], risks: [] };
}

const unregisterGuards: (() => void)[] = [];
beforeEach(() => {
  localStorage.clear(); vi.resetAllMocks();
  setWindowHostRole("workbench");
  useUiStore.setState({ roadmapFocusRequest: null });
  api.projectHubGetProject.mockImplementation(async (id: string) => snapshot(id));
  api.queryLifecycleItems.mockImplementation(async ({ workspaceProjectId }: { workspaceProjectId: string }) => ({
    ...lifecyclePage(workspaceProjectId === "root-a" ? [planningDetail().item] : []), workspaceProjectId,
  }));
  api.queryLifecycleObject.mockResolvedValue(planningDetail());
  api.collabIssueGet.mockResolvedValue(planningIssue());
  api.createLifecycleFeature.mockResolvedValue({ featureId: "feature-a", link: planningLink(), replayed: false });
});
afterEach(() => {
  for (const unregister of unregisterGuards.splice(0)) unregister();
  cleanup(); __resetWindowHostForTests();
  useUiStore.setState({ roadmapFocusRequest: null });
});

async function openFormalPlanning() {
  await userEvent.click(await screen.findByRole("button", { name: "展开详情：导出中文文件名" }));
  const expanded = await screen.findByRole("region", { name: "行内工作项详情" });
  await userEvent.click(await within(expanded).findByRole("button", { name: "打开完整详情" }));
  await userEvent.click(await screen.findByRole("button", { name: "规划为功能" }));
  await userEvent.click(screen.getByRole("button", { name: "创建功能并关联需求" }));
  await screen.findByText("功能规划已保存");
  await userEvent.click(screen.getByRole("button", { name: "在项目规划中打开" }));
  await screen.findByRole("region", { name: "正式规划编辑器" });
  expect(useUiStore.getState().roadmapFocusRequest).toEqual(expect.objectContaining({ projectId: "root-a",
    planId: "plan-a", featureId: planningFeature().ref.id }));
}

describe("项目管理中的功能规划来源往返", () => {
  it.each(["dirty", "busy"])("规划编辑器 %s 时阻止返回，状态解除后打开准确的原需求完整详情", async (state) => {
    const onNotice = vi.fn();
    render(<ProjectManagementPanel project={project()} archived={false} onNotice={onNotice} />);
    await openFormalPlanning();
    let blocked = true;
    unregisterGuards.push(registerTabGuard({ id: "feature-planning-editor", label: () => "功能规划",
      isDirty: () => state === "dirty" && blocked, isBusy: () => state === "busy" && blocked, discard: vi.fn() }));
    await userEvent.click(screen.getByRole("button", { name: "返回来源需求" }));
    expect(onNotice).toHaveBeenCalledWith("info", "请先保存或放弃规划中的修改，再返回来源需求。");
    expect(screen.getByRole("region", { name: "正式规划编辑器" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "导出中文文件名" })).toBeNull();
    blocked = false;
    api.queryLifecycleObject.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "返回来源需求" }));
    expect(await screen.findByRole("dialog", { name: "导出中文文件名" })).toBeTruthy();
    expect(api.queryLifecycleObject).toHaveBeenCalledWith(planningDetail().item.ref);
  });

  it("切换项目清理原规划来源，另一个项目的目标与计划不出现旧返回入口", async () => {
    const onNotice = vi.fn();
    const view = render(<ProjectManagementPanel project={project()} archived={false} onNotice={onNotice} />);
    await openFormalPlanning();
    expect(screen.getByRole("button", { name: "返回来源需求" })).toBeTruthy();
    view.rerender(<ProjectManagementPanel project={project("root-b")} archived={false} onNotice={onNotice} />);
    await waitFor(() => expect(api.projectHubGetProject).toHaveBeenCalledWith("root-b"));
    await userEvent.click(screen.getByRole("tab", { name: "计划与资源" }));
    expect(screen.queryByRole("button", { name: "返回来源需求" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "导出中文文件名" })).toBeNull();
  });
});
