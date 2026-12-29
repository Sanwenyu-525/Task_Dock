/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanningPlan, PlanDeletePreview, PlanDeleteResult, WorkspaceProject } from "../../lib/bridge";
import ProjectsView from "./ProjectsView";
import { ProjectContextProvider } from "../../workbench/ProjectContext";
import { usePlanningStore } from "../../store/usePlanningStore";
import { resetOverlayStack } from "../../lib/overlayStack";

const bridge = vi.hoisted(() => ({
  planningPreviewPlanDelete: vi.fn(), planningDeletePlanChecked: vi.fn(), planningDeleteProject: vi.fn(),
  planningListProjects: vi.fn(), planningActivityPage: vi.fn(),
  onPlanningChanged: vi.fn(async () => () => {}),
}));
vi.mock("../../lib/bridge", async (original) => ({
  ...(await original<typeof import("../../lib/bridge")>()), ...bridge,
}));

const effects = [
  "milestonesDeleted", "featuresDeleted", "stepsDeleted", "activityDeleted", "issuesDeleted",
  "evidenceDeleted", "collabPlansDeleted", "visualDocsDeleted", "visualAssetsDeleted", "aiJobsDeleted",
  "issueLinksDeleted", "collabPlanLinksDeleted", "visualVersionsDeleted", "visualLinksDeleted",
  "issueFeatureLinksDeleted", "issueTaskLinksDeleted", "issueItemLinksDeleted", "issueCapabilityLinksDeleted",
  "importRecordsDeleted", "collabPlansDetached", "visualDocsDetached", "visualAssetsDetached",
  "aiJobsDetached", "releaseRetrosDetached", "taskScheduleLinksDeleted", "planDependenciesDeleted",
  "capabilityRequirementsDetached", "deliverablesDetached", "planVersionsPreserved",
  "tasksPreserved", "workspaceTaskMembershipsAdded",
] as const;
function preview(patch: Partial<PlanDeletePreview> = {}): PlanDeletePreview {
  return { projectId: "root-a", planId: "plan-a", planRevision: 4, rootRevision: 8,
    title: "当前计划", archived: false, isActive: true, successorId: "plan-next", blocked: null,
    impact: effects.map((key, index) => ({ key, count: key === "featuresDeleted" ? 3 : key === "issuesDeleted" ? 2 :
      key === "tasksPreserved" ? 4 : 0, requiresChecked: index >= 4 && index <= 23 })),
    requiresChecked: true, previewHash: "a".repeat(64), ...patch };
}
function plan(id: string, root: string, name: string): PlanningPlan {
  return { id, name, description: "", status: "planning", archived: false, target_date: null,
    sort_order: 0, created_at: "", updated_at: "", workspace_project_id: root,
    stats: { feature_total: 999, feature_completed: 0, feature_in_progress: 0, feature_blocked: 0,
      feature_planned: 0, feature_review: 0, feature_paused: 0, has_features: false, progress_percent: 0 } };
}
const A = plan("plan-a", "root-a", "本地旧计划名");
const NEXT = plan("plan-next", "root-a", "继任");
const B = plan("plan-b", "root-b", "另一个项目");
function project(id: string): WorkspaceProject {
  return { id, name: id, kind: "general", status: "active", rootPath: "", rootExists: false,
    devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0,
    taskLinkCount: 0, createdAt: "", updatedAt: "" };
}
function screenFor(id = "root-a") {
  const p = project(id);
  return <ProjectContextProvider value={{ projectId: id, selectedProject: p, projects: [p],
    projectsLoading: false, projectsError: null, selectProject: async () => true, refreshProjects: async () => [p] }}>
    <ProjectsView onOpenFeatures={() => {}} onOpenMilestones={() => {}} />
  </ProjectContextProvider>;
}
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
function open() { fireEvent.click(screen.getByRole("button", { name: "删除计划" })); return screen.getByRole("dialog", { name: "删除计划" }); }
function confirm(dialog: HTMLElement) { return within(dialog).getByRole("button", { name: "删除计划" }) as HTMLButtonElement; }
// Label and count are separate aligned cells; assert their actual row content.
const impactRow = (expected: string) => (_: string, node: Element | null) => node?.tagName === "LI" && node.textContent === expected;
beforeEach(() => {
  vi.clearAllMocks();
  bridge.planningPreviewPlanDelete.mockReset().mockResolvedValue(preview());
  bridge.planningDeletePlanChecked.mockReset();
  bridge.planningListProjects.mockReset().mockResolvedValue([NEXT, B]);
  bridge.planningActivityPage.mockReset().mockResolvedValue({ items: [], has_more: false });
  usePlanningStore.setState({ plans: [A, NEXT, B], plansLoading: false, plansError: null,
    activePlanId: A.id, loadedForPlan: A.id, features: [], featuresLoading: false, featuresError: null,
    milestones: [], milestonesLoading: false, milestonesError: null, activity: [], activityHasMore: false,
    activityLoading: false, activityError: null, activityScope: null });
});
afterEach(() => { cleanup(); resetOverlayStack(); });
describe("plan deletion authoritative preview and confirmation", () => {
  it("one dialog shows loading, allows cancellation; late preview cannot revive it", async () => {
    const pending = deferred<PlanDeletePreview>();
    bridge.planningPreviewPlanDelete.mockReturnValueOnce(pending.promise);
    render(screenFor());
    const dialog = open();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(dialog).getByRole("status").textContent).toContain("核对删除影响");
    expect(confirm(dialog).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await act(async () => pending.resolve(preview()));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bridge.planningDeletePlanChecked).not.toHaveBeenCalled();
  });

  it("displays authoritative grouped counts/retention and submits exact preview once", async () => {
    const committed = deferred<PlanDeleteResult>();
    bridge.planningDeletePlanChecked.mockReturnValueOnce(committed.promise);
    render(screenFor());
    const dialog = open();
    await within(dialog).findByText(impactRow("功能：3"));
    expect(within(dialog).getByText(impactRow("需求 / 问题：2"))).toBeTruthy();
    expect(within(dialog).getByText(impactRow("保留任务：4"))).toBeTruthy();
    expect(within(dialog).getByText("继任计划：继任")).toBeTruthy();
    expect(dialog.textContent).not.toContain("999");
    expect(dialog.textContent).not.toContain("issuesDeleted");
    expect(confirm(dialog).disabled).toBe(false);
    fireEvent.click(confirm(dialog)); fireEvent.click(confirm(dialog));
    expect(bridge.planningDeletePlanChecked).toHaveBeenCalledExactlyOnceWith({
      projectId: "root-a", planId: "plan-a", expectedPlanRevision: 4, expectedRootRevision: 8,
      previewHash: "a".repeat(64), confirm: true,
    });
    expect(bridge.planningDeleteProject).not.toHaveBeenCalled();
    expect(confirm(dialog).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await act(async () => committed.resolve({ projectId: "root-a", planId: "plan-a", deleted: true,
      successorId: "plan-next", impact: preview().impact }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(usePlanningStore.getState().plans.map((p) => p.id)).toEqual(["plan-next", "plan-b"]);
  });

  it.each(["最后一个计划不可删除", "没有未归档继任计划", "已归档项目只读"])("blocked: %s", async (reason) => {
    bridge.planningPreviewPlanDelete.mockResolvedValueOnce(preview({ blocked: reason, successorId: null }));
    render(screenFor());
    const dialog = open();
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain(reason));
    expect(confirm(dialog).disabled).toBe(true);
    fireEvent.click(confirm(dialog));
    expect(bridge.planningDeletePlanChecked).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("unsupported impact disables confirm; explicit retry displays a fresh checked preview", async () => {
    const bad = preview(); bad.impact.push({ key: "unknown_internal", count: 1, requiresChecked: true });
    bridge.planningPreviewPlanDelete.mockResolvedValueOnce(bad);
    render(screenFor());
    const dialog = open();
    await within(dialog).findByText(/删除影响不完整/);
    expect(confirm(dialog).disabled).toBe(true);
    expect(dialog.textContent).not.toContain("unknown_internal");
    fireEvent.click(within(dialog).getByRole("button", { name: "重新预览" }));
    await within(dialog).findByText(impactRow("功能：3"));
    expect(bridge.planningPreviewPlanDelete).toHaveBeenCalledTimes(2);
    expect(bridge.planningDeletePlanChecked).not.toHaveBeenCalled();
  });

  it("stale/failed checked result discards old token, never retries or falls back", async () => {
    bridge.planningDeletePlanChecked.mockRejectedValueOnce(new Error("计划或删除影响已变化，请重新预览确认"));
    bridge.planningPreviewPlanDelete.mockResolvedValueOnce(preview()).mockResolvedValueOnce(preview({ previewHash: "b".repeat(64) }));
    render(screenFor());
    const dialog = open();
    await within(dialog).findByText(impactRow("功能：3"));
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText(/不会自动重试删除/);
    expect(confirm(dialog).disabled).toBe(true);
    expect(bridge.planningDeletePlanChecked).toHaveBeenCalledTimes(1);
    expect(bridge.planningDeleteProject).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "重新预览" }));
    await within(dialog).findByText(impactRow("功能：3"));
    expect(confirm(dialog).disabled).toBe(false);
    expect(bridge.planningDeletePlanChecked).toHaveBeenCalledTimes(1);
  });

  it("ordinary deletion also uses checked execution; failed preview never invokes legacy", async () => {
    const ordinary = preview();
    ordinary.impact = ordinary.impact.map((entry) => ({ ...entry, count: entry.requiresChecked ? 0 : entry.count }));
    ordinary.requiresChecked = false;
    bridge.planningPreviewPlanDelete.mockRejectedValueOnce(new Error("预览不可用")).mockResolvedValueOnce(ordinary);
    bridge.planningDeletePlanChecked.mockResolvedValueOnce({ projectId: "root-a", planId: "plan-a", deleted: true,
      impact: ordinary.impact, successorId: "plan-next" });
    render(screenFor());
    const dialog = open();
    await within(dialog).findByText(/预览不可用/);
    expect(confirm(dialog).disabled).toBe(true);
    expect(bridge.planningDeleteProject).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "重新预览" }));
    await within(dialog).findByText(impactRow("功能：3"));
    expect(within(dialog).queryByText(impactRow("需求 / 问题：2"))).toBeNull();
    fireEvent.click(confirm(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bridge.planningDeletePlanChecked).toHaveBeenCalledTimes(1);
    expect(bridge.planningDeleteProject).not.toHaveBeenCalled();
  });

  it("incomplete or mismatched preview cannot be confirmed", async () => {
    const incomplete = preview(); incomplete.impact.pop();
    bridge.planningPreviewPlanDelete.mockResolvedValueOnce(incomplete)
      .mockResolvedValueOnce(preview({ projectId: "root-b" }));
    render(screenFor());
    const dialog = open();
    await within(dialog).findByText(/删除影响不完整/);
    expect(confirm(dialog).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "重新预览" }));
    await within(dialog).findByText(/删除影响不完整/);
    expect(confirm(dialog).disabled).toBe(true);
    expect(bridge.planningDeletePlanChecked).not.toHaveBeenCalled();
  });

  it("project switch invalidates pending preview and ignores old response", async () => {
    const pending = deferred<PlanDeletePreview>();
    bridge.planningPreviewPlanDelete.mockReturnValueOnce(pending.promise);
    const { rerender } = render(screenFor());
    open();
    act(() => usePlanningStore.setState({ activePlanId: B.id, loadedForPlan: B.id }));
    rerender(screenFor("root-b"));
    await act(async () => pending.resolve(preview()));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bridge.planningDeletePlanChecked).not.toHaveBeenCalled();
  });
});
