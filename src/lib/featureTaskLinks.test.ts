import { beforeEach, expect, it, vi } from "vitest";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { addFeatureTaskLink, listFeatureTaskLinks, listTaskFeatureLinks, removeFeatureTaskLink } from "./featureTaskLinks";

beforeEach(() => invoke.mockReset());
it("uses the four real v124 command envelopes and preserves snake_case DTO result fields", async () => {
  const input = { workspaceProjectId: "root-not-plan", featureId: "feature-a", taskId: "task-a", relation: "tests" as const };
  const base = { id: "link", workspace_project_id: input.workspaceProjectId, feature_id: input.featureId,
    task_id: input.taskId, relation: input.relation, created_by: "QA", created_at: "2026-12-04" };
  const forward = { ...base, task_title: "Task", task_status: "pending", task_priority: 2, task_due_at: null };
  const reverse = { ...base, feature_title: "Feature", feature_status: "planned",
    feature_priority: "P1", feature_target_date: null, project_id: "plan-a", project_name: "Plan A" };
  invoke.mockResolvedValueOnce(forward).mockResolvedValueOnce([forward]).mockResolvedValueOnce([reverse]).mockResolvedValueOnce(null);
  expect(await addFeatureTaskLink({ ...input, createdBy: "QA" })).toEqual(forward);
  expect(await listFeatureTaskLinks(input.workspaceProjectId, input.featureId)).toEqual([forward]);
  expect(await listTaskFeatureLinks(input.workspaceProjectId, input.taskId)).toEqual([reverse]);
  await removeFeatureTaskLink(input);
  expect(invoke.mock.calls).toEqual([
    ["planning_add_feature_task_link", { ...input, createdBy: "QA" }],
    ["planning_list_feature_task_links", { workspaceProjectId: input.workspaceProjectId, featureId: input.featureId }],
    ["planning_list_task_feature_links", { workspaceProjectId: input.workspaceProjectId, taskId: input.taskId }],
    ["planning_remove_feature_task_link", input],
  ]);
});

