/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AgentPlanningLinks from "../components/agents/AgentPlanningLinks";
import type { WorkspaceProject } from "../lib/bridge";
import type { GlobalSearchResult } from "../lib/globalSearchBridge";
import { registerTabGuard } from "../lib/tabGuard";
import { useGlobalSearchStore } from "../store/useGlobalSearchStore";
import { useUiStore } from "../store/useUiStore";
import { useWorkbenchSearch } from "./useWorkbenchSearch";

const listPlans = vi.hoisted(() => vi.fn());
const listLinks = vi.hoisted(() => vi.fn());
vi.mock("../lib/bridge", async (original) => ({
  ...await original<typeof import("../lib/bridge")>(),
  planningListProjects: listPlans,
  planningListAgentFeatureLinks: listLinks,
}));

const ui = useUiStore.getState;
const search = useGlobalSearchStore.getState;
const plan = { id: "plan-b", workspace_project_id: "root-b" };
const roots = [{ id: "root-a" }, { id: "root-b" }] as WorkspaceProject[];
let unregister: (() => void) | undefined;

function mount(projectId = "root-a", atHome = false) {
  const projectIntentSeq = { current: 0 };
  const taskNavigationSeq = { current: 0 };
  const guard = vi.fn(async () => true);
  const setAtHome = vi.fn();
  const context = {
    projectId, projects: roots,
    refreshProjects: vi.fn(async () => roots),
    selectProject: vi.fn(async (_id: string | null) => {
      projectIntentSeq.current += 1;
      return true;
    }),
  };
  const { unmount, rerender } = renderHook((scope: { id: string; name: string } | null) =>
    useWorkbenchSearch(context, {
      scope, taskNavigationSeq, projectIntentSeq, workspaceLeaveGuardRef: { current: guard }, atHome, setAtHome,
    }), { initialProps: null as { id: string; name: string } | null });
  return { context, guard, taskNavigationSeq, projectIntentSeq, setAtHome, unmount, rerender };
}

function result(kind: string): GlobalSearchResult {
  return {
    category: "planning", kind, id: "hit", title: "同名", subtitle: "", snippet: "",
    priority: null, occurred_at: null, status: null, target_id: kind === "project" ? plan.id : "target",
    parent_id: kind === "project" ? null : plan.id, workspace_project_id: plan.workspace_project_id,
  };
}

beforeEach(() => {
  listPlans.mockReset().mockResolvedValue([plan]);
  useUiStore.setState(useUiStore.getInitialState(), true);
  useGlobalSearchStore.setState(useGlobalSearchStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  unregister?.();
  unregister = undefined;
});

describe("工作台内规划搜索与 Agent 关联功能", () => {
  it("进入和离开沉浸态同步快捷键与按钮共用的默认项目", () => {
    const { rerender } = mount();
    rerender({ id: "root-a", name: "项目甲" });
    expect(search()).toMatchObject({ scopeProjectId: "root-a", scopeProjectName: "项目甲" });
    rerender(null);
    expect(search()).toMatchObject({ scopeProjectId: null, scopeProjectName: null });
  });

  it("从 Agent 的查看功能按钮定位到关联计划中的目标，保留外部会话查询参数", async () => {
    mount();
    useUiStore.setState({ tab: "agents" });
    listLinks.mockResolvedValue([{
      id: "link", feature_id: "f-agent", feature_title: "会话功能", project_name: "项目乙",
      project_id: plan.id, workspace_project_id: plan.workspace_project_id,
    }]);
    render(<AgentPlanningLinks agentSource="codex" sessionId="external-id" />);
    fireEvent.click(await screen.findByRole("button", { name: "定位规划功能 会话功能" }));
    await waitFor(() => expect(ui().roadmapFocusRequest).toMatchObject({
      projectId: "root-b", planId: plan.id, featureId: "f-agent", revealProjectManagement: true,
    }));
    expect(listLinks).toHaveBeenCalledWith("codex", "external-id");
    expect(search().pendingLocate).toBeNull();
  });

  it.each([
    ["project", undefined, undefined],
    ["feature", "target", undefined],
    ["milestone", undefined, "target"],
  ])("冷进入 %s，使用独立项目根和计划，不向后台页面投递搜索意图", async (kind, featureId, milestoneId) => {
    const { context } = mount();
    search().openResult(result(kind));
    await waitFor(() => expect(ui().roadmapFocusRequest).not.toBeNull());
    expect(context.selectProject).toHaveBeenCalledWith("root-b");
    expect(ui().tab).toBe("workspace");
    expect(ui().roadmapFocusRequest).toMatchObject({
      projectId: "root-b", planId: "plan-b", featureId, milestoneId, revealProjectManagement: true,
    });
    expect(search().pendingLocate).toBeNull();
  });

  it("同项目、首页覆盖工作空间，Agent 关联先查旧计划的归属，重复点击仍可消费", async () => {
    const { context, guard, setAtHome } = mount("root-b", true);
    useUiStore.setState({ tab: "workspace" });
    for (const id of ["f-1", "f-2"]) {
      search().requestPlanningFeatureLocate(id, plan.id);
      await waitFor(() => expect(ui().roadmapFocusRequest?.featureId).toBe(id));
      expect(ui().consumeRoadmapFocus()).toMatchObject({ projectId: "root-b", planId: plan.id, featureId: id });
    }
    expect(guard).toHaveBeenCalledTimes(2);
    expect(context.selectProject).not.toHaveBeenCalled();
    expect(setAtHome).toHaveBeenCalledWith(false);
  });

  it("取消草稿或保存中都不能切项目，确认后才分发", async () => {
    const { context } = mount();
    let busy = false;
    unregister = registerTabGuard({
      id: "planning", label: () => "草稿", isDirty: () => true, isBusy: () => busy, discard: vi.fn(),
    });
    search().openResult(result("feature"));
    await waitFor(() => expect(ui().pendingTab?.tab).toBe("workspace"));
    ui().cancelPendingTab();
    busy = true;
    search().openResult(result("feature"));
    await waitFor(() => expect(ui().toast?.code).toBe("tab-guard-busy"));
    expect(context.selectProject).not.toHaveBeenCalled();
    expect(ui().roadmapFocusRequest).toBeNull();
    busy = false;
    search().requestPlanningFeatureLocate("f", plan.id, "root-b");
    await waitFor(() => expect(ui().pendingTab?.tab).toBe("workspace"));
    ui().confirmPendingTab();
    await waitFor(() => expect(ui().roadmapFocusRequest?.featureId).toBe("f"));
    expect(context.selectProject).toHaveBeenCalledTimes(1);
  });

  it.each(["root-a", "root-b"])("模块守卫或项目选择拒绝时恢复原路由，起点 %s", async (root) => {
    const { context, guard } = mount(root);
    useUiStore.setState({ tab: "agents" });
    guard.mockResolvedValue(false);
    context.selectProject.mockResolvedValue(false);
    await act(async () => search().requestPlanningFeatureLocate("f", plan.id, "root-b"));
    expect(root === "root-a" ? context.selectProject : guard).toHaveBeenCalledOnce();
    expect(ui().tab).toBe("agents");
    expect(ui().roadmapFocusRequest).toBeNull();
    expect(search().pendingLocate).toBeNull();
  });

  it.each([
    [[], "可用计划"],
    [[{ ...plan, workspace_project_id: null }], "未关联项目"],
    [[{ ...plan, workspace_project_id: "root-a" }], "不属于"],
  ] as const)("计划失效、缺根或归属冲突时不改选项目，说明原因 %s", async (plans, hint) => {
    const { context } = mount();
    listPlans.mockResolvedValue(plans);
    search().openResult(result("feature"));
    await waitFor(() => expect(ui().toast?.message).toContain(hint));
    expect(context.selectProject).not.toHaveBeenCalled();
    expect(ui().tab).toBe("tasks");
    expect(ui().roadmapFocusRequest).toBeNull();
  });

  it("项目不在壳缓存时只刷新一次，仍不可用则保留原页", async () => {
    const { context } = mount();
    context.projects = [];
    context.refreshProjects.mockResolvedValue([]);
    search().openResult(result("feature"));
    await waitFor(() => expect(ui().toast?.message).toContain("项目"));
    expect(context.refreshProjects).toHaveBeenCalledOnce();
    expect(ui().tab).toBe("tasks");
    expect(context.selectProject).not.toHaveBeenCalled();
  });

  it("计划列表读取失败与旧计划未关联分开提示", async () => {
    mount();
    listPlans.mockRejectedValue(new Error("读取失败甲"));
    search().openResult(result("project"));
    await waitFor(() => expect(ui().toast?.message).toContain("读取失败甲"));
    expect(ui().tab).toBe("tasks");
  });

  it("新请求先返回，旧请求不能改写新定位", async () => {
    const { context } = mount();
    let resolve!: (plans: typeof plan[]) => void;
    listPlans.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    search().openResult(result("milestone"));
    search().requestPlanningFeatureLocate("new", plan.id, "root-b");
    await waitFor(() => expect(ui().roadmapFocusRequest?.featureId).toBe("new"));
    await act(async () => resolve([plan]));
    expect(ui().roadmapFocusRequest?.featureId).toBe("new");
    expect(context.selectProject).toHaveBeenCalledOnce();
  });

  it.each(["route", "project", "unmount"])("异步选择期间发生 %s，迟到结果不再分发", async (action) => {
    const shell = mount();
    let resolve!: (selected: boolean) => void;
    shell.context.selectProject.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    search().openResult(result("feature"));
    await waitFor(() => expect(shell.context.selectProject).toHaveBeenCalledOnce());
    if (action === "route") shell.taskNavigationSeq.current += 1;
    if (action === "project") shell.projectIntentSeq.current += 1;
    if (action === "unmount") shell.unmount();
    await act(async () => resolve(true));
    expect(ui().roadmapFocusRequest).toBeNull();
  });
});
