import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isWorkbenchHost: vi.fn(),
  openWorkbench: vi.fn(),
  requestRoadmapFocus: vi.fn(),
  setTab: vi.fn(),
}));
vi.mock("../lib/windowHost", () => ({ isWorkbenchHost: mocks.isWorkbenchHost }));
vi.mock("../lib/workbenchNav", () => ({ openWorkbench: mocks.openWorkbench }));
vi.mock("../store/useUiStore", () => ({
  useUiStore: { getState: () => mocks },
}));

import { openPlanningFeature } from "./featureTaskNavigation";

const target = { workspaceProjectId: "root-b", planId: "old-plan-b", featureId: "feature-b" };

describe("P2 exact task-to-feature navigation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.isWorkbenchHost.mockReturnValue(true);
    mocks.setTab.mockImplementation((_tab, options: { after: () => void }) => {
      options.after();
      return "switched";
    });
  });

  it("waits for A→B project switch before queuing B's precise plan/feature; no closing on rejection", async () => {
    let resolve!: (ok: boolean) => void;
    const selectProject = vi.fn().mockImplementation(() => new Promise<boolean>((done) => { resolve = done; }));
    const closeDrawer = vi.fn();
    const navigation = openPlanningFeature(target, selectProject, closeDrawer);
    expect(selectProject).toHaveBeenCalledWith("root-b");
    expect(mocks.requestRoadmapFocus).not.toHaveBeenCalled();
    expect(closeDrawer).not.toHaveBeenCalled();
    resolve(true);
    expect(await navigation).toBe(true);
    expect(mocks.requestRoadmapFocus).toHaveBeenCalledWith({
      projectId: "root-b", planId: "old-plan-b", featureId: "feature-b", revealProjectManagement: true,
    });
    expect(closeDrawer).toHaveBeenCalledOnce();
    const denied = await openPlanningFeature(target, vi.fn().mockResolvedValue(false), closeDrawer);
    expect(denied).toBe(false);
    expect(closeDrawer).toHaveBeenCalledOnce();
    expect(mocks.requestRoadmapFocus).toHaveBeenCalledOnce();
  });

  it("does not send a ghost success when workspace selection lacks a host controller", async () => {
    const closeDrawer = vi.fn();
    expect(await openPlanningFeature(target, undefined, closeDrawer)).toBe(false);
    expect(mocks.setTab).not.toHaveBeenCalled();
    expect(closeDrawer).not.toHaveBeenCalled();
  });

  it("uses the existing acknowledged window handoff from main, not the workspace-only callback", async () => {
    mocks.isWorkbenchHost.mockReturnValue(false);
    mocks.openWorkbench.mockResolvedValue({ settled: Promise.resolve({ status: "succeeded" }) });
    const closeDrawer = vi.fn();
    expect(await openPlanningFeature(target, undefined, closeDrawer)).toBe(true);
    expect(mocks.openWorkbench).toHaveBeenCalledWith({
      tab: "roadmap", projectId: "root-b", objectId: "feature-b", sub: "plan:old-plan-b",
    });
    expect(closeDrawer).toHaveBeenCalledOnce();
  });
});
