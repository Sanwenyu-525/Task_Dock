import { useUiStore } from "../store/useUiStore";
import { isWorkbenchHost } from "../lib/windowHost";
import { openWorkbench } from "../lib/workbenchNav";

export interface PlanningFeatureTarget {
  workspaceProjectId: string;
  featureId: string;
  planId?: string;
}

/** Same canonical workspace/plan Feature page from its host or the main window. */
export async function openPlanningFeature(
  target: PlanningFeatureTarget,
  selectProject?: (projectId: string) => Promise<boolean>,
  after?: () => void,
  options?: { enterCurrentProjectManagement: (projectId: string) => Promise<boolean> },
): Promise<boolean> {
  if (!target.workspaceProjectId || !target.featureId) return false;
  if (!isWorkbenchHost()) {
    const outcome = await openWorkbench({
      tab: "roadmap", projectId: target.workspaceProjectId, objectId: target.featureId,
      sub: target.planId ? `plan:${target.planId}` : undefined,
    });
    if ((await outcome.settled).status !== "succeeded") return false;
    after?.();
    return true;
  }
  // A caller already inside this project can use its guarded module switch
  // instead of selecting the project again or asking the shell to switch twice.
  if (options) {
    if (!await options.enterCurrentProjectManagement(target.workspaceProjectId)) return false;
    useUiStore.getState().requestRoadmapFocus({
      projectId: target.workspaceProjectId, featureId: target.featureId, planId: target.planId,
    });
    after?.();
    return true;
  }
  // The host cannot navigate a different project without the shell owner.
  if (!selectProject || !await selectProject(target.workspaceProjectId)) return false;
  return new Promise((resolve) => {
    const ui = useUiStore.getState();
    const status = ui.setTab("workspace", {
      after: () => {
        useUiStore.getState().requestRoadmapFocus({
          projectId: target.workspaceProjectId, featureId: target.featureId,
          planId: target.planId, revealProjectManagement: true,
        });
        after?.();
        resolve(true);
      },
      onResolve: (result) => { if (result === "cancelled") resolve(false); },
    });
    if (status === "blocked") resolve(false);
  });
}

