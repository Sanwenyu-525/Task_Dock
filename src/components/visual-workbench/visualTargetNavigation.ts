//! Typed handoff from the Visual Workbench to existing business details.
import { useSyncExternalStore } from "react";
import { fetchTask, planningListProjects } from "../../lib/bridge";
import {
  collabPlanGet,
  collabPlanProgress,
  collabIssueGet,
  type IssueDetail,
  type PlanDetail,
  type PlanProgress,
  type VisualLinkTarget,
} from "../../lib/collab";
import { useUiStore, type Tab } from "../../store/useUiStore";

export interface VisualTargetOrigin {
  workspaceProjectId: string;
  documentId: string;
}

export interface VisualWorkspaceItemFocus {
  id: string;
  token: number;
}

interface CollabFocusBase {
  origin: VisualTargetOrigin;
  planningProjectId: string;
}

type CollabFocus = CollabFocusBase & (
  | { kind: "issue"; detail: IssueDetail }
  | { kind: "collab_plan"; detail: PlanDetail; progress: PlanProgress | null }
);

type FocusSnapshot = { token: number; focus: CollabFocus } | null;
let collabFocus: FocusSnapshot = null;
let sequence = 0;
let expiration: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publishCollabFocus(focus: CollabFocus) {
  const token = ++sequence;
  collabFocus = { token, focus };
  if (expiration !== null) clearTimeout(expiration);
  expiration = setTimeout(() => consumeVisualCollabFocus(token), 20_000);
  for (const listener of listeners) listener();
}

export function useVisualCollabFocus() {
  return useSyncExternalStore(subscribe, () => collabFocus, () => null);
}

export function consumeVisualCollabFocus(token: number) {
  if (collabFocus?.token !== token) return;
  if (expiration !== null) clearTimeout(expiration);
  expiration = null;
  collabFocus = null;
  for (const listener of listeners) listener();
}

/** Let the existing tab guard confirm/discard, and only publish after a real switch. */
function guardedTab(tab: Tab, commit: () => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const result = useUiStore.getState().setTab(tab, {
      after: () => resolve(commit()),
      onResolve: (resolution) => { if (resolution === "cancelled") resolve(false); },
    });
    if (result === "blocked") resolve(false);
  });
}

export function returnToVisualCanvas(origin: VisualTargetOrigin): Promise<boolean> {
  return guardedTab("workspace", () => {
    useUiStore.getState().requestWorkspaceVisualFocus(origin.workspaceProjectId, origin.documentId);
    return true;
  });
}

export async function openVisualTask(targetId: string, isCurrent: () => boolean): Promise<boolean> {
  const task = await fetchTask(targetId);
  if (!isCurrent()) return false;
  if (!task || String(task.id) !== targetId) throw new Error("任务已经不可用。");
  useUiStore.getState().openContext(task);
  return true;
}

export async function openVisualCollabTarget(
  target: VisualLinkTarget,
  origin: VisualTargetOrigin,
  isCurrent: () => boolean,
): Promise<boolean> {
  if (target.kind !== "issue" && target.kind !== "collab_plan") return false;
  const [detail, projects] = await Promise.all([
    target.kind === "issue" ? collabIssueGet(target.id) : collabPlanGet(target.id),
    planningListProjects(true),
  ]);
  if (!isCurrent()) return false;
  const entity = "issue" in detail ? detail.issue : detail.plan;
  if (entity.id !== target.id || !projects.some(
    (project) => project.id === entity.projectId && project.workspace_project_id === origin.workspaceProjectId,
  )) {
    throw new Error("关联对象不存在或不再属于当前项目。");
  }
  const focus: CollabFocus = "issue" in detail
    ? { kind: "issue", detail, origin, planningProjectId: entity.projectId }
    : { kind: "collab_plan", detail, origin, planningProjectId: entity.projectId,
      progress: await collabPlanProgress(entity.id).catch(() => null) };
  if (!isCurrent()) return false;

  return guardedTab("roadmap", () => {
    if (!isCurrent()) return false;
    publishCollabFocus(focus);
    return true;
  });
}

