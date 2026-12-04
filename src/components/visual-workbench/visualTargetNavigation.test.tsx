/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUiStore } from "../../store/useUiStore";
import type { VisualLinkTarget } from "../../lib/collab";
import {
  consumeVisualCollabFocus,
  openVisualCollabTarget,
  openVisualTask,
  returnToVisualCanvas,
  useVisualCollabFocus,
} from "./visualTargetNavigation";

const ipc = vi.hoisted(() => ({
  fetchTask: vi.fn(),
  planningListProjects: vi.fn(),
  collabIssueGet: vi.fn(),
  collabPlanGet: vi.fn(),
  collabPlanProgress: vi.fn(),
}));
vi.mock("../../lib/bridge", () => ipc);
vi.mock("../../lib/collab", () => ipc);

const origin = { workspaceProjectId: "WS", documentId: "original-visual" };
const bug: VisualLinkTarget = { kind: "issue", id: "bug-51", name: "Existing bug", status: "open" };
const plan: VisualLinkTarget = { kind: "collab_plan", id: "plan-51", name: "Existing plan", status: "draft" };

beforeEach(() => {
  vi.clearAllMocks();
  useUiStore.setState({ tab: "workspace", pendingTab: null, workspaceVisualFocusRequest: null });
  ipc.planningListProjects.mockResolvedValue([{ id: "planning-old", workspace_project_id: "WS" }]);
  ipc.collabIssueGet.mockResolvedValue({ issue: { id: bug.id, projectId: "planning-old", kind: "bug" } });
  ipc.collabPlanGet.mockResolvedValue({ plan: { id: plan.id, projectId: "planning-old" } });
  ipc.collabPlanProgress.mockResolvedValue({ completed: 0, total: 1 });
});
afterEach(cleanup);

it("hands exact Issue/Plan details to the existing Collab shell and returns to the exact canvas", async () => {
  const page = renderHook(useVisualCollabFocus);
  await act(async () => {
    expect(await openVisualCollabTarget(bug, origin, () => true)).toBe(true);
  });
  expect(useUiStore.getState().tab).toBe("roadmap");
  expect(page.result.current?.focus).toMatchObject({
    kind: "issue", planningProjectId: "planning-old", origin, detail: { issue: { id: bug.id } },
  });
  const issueToken = page.result.current!.token;
  await act(async () => {
    expect(await openVisualCollabTarget(plan, origin, () => true)).toBe(true);
  });
  expect(ipc.collabPlanProgress).toHaveBeenCalledWith(plan.id);
  expect(page.result.current?.focus).toMatchObject({ kind: "collab_plan", detail: { plan: { id: plan.id } } });
  act(() => consumeVisualCollabFocus(issueToken));
  expect(page.result.current).not.toBeNull();
  act(() => consumeVisualCollabFocus(page.result.current!.token));
  await returnToVisualCanvas(origin);
  expect(useUiStore.getState().workspaceVisualFocusRequest).toMatchObject(origin);
});

it("does not open cross-root details or honor a late request", async () => {
  ipc.planningListProjects.mockResolvedValue([{ id: "planning-old", workspace_project_id: "OTHER" }]);
  await expect(openVisualCollabTarget(bug, origin, () => true)).rejects.toThrow("不再属于当前项目");
  await expect(openVisualCollabTarget(bug, origin, () => false)).resolves.toBe(false);
  expect(useUiStore.getState().tab).toBe("workspace");
});

it("reads the exact global Task and opens its existing context instead of a preview", async () => {
  const task = { id: "9", text: "Actual task" };
  ipc.fetchTask.mockResolvedValue(task);
  await expect(openVisualTask("9", () => true)).resolves.toBe(true);
  expect(ipc.fetchTask).toHaveBeenCalledWith("9");
  expect(useUiStore.getState().context).toEqual({ open: true, task });
  expect(useUiStore.getState().tab).toBe("workspace");
});

