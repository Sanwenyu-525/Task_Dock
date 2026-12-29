import { expect, it, vi } from "vitest";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { planningPreviewPlanDelete, planningDeletePlanChecked, type PlanDeleteConfirmation } from "./bridge";

it("uses only exact checked plan deletion IPC envelopes and returns authoritative receipt", async () => {
  const preview = { projectId: "project-a", planId: "plan-a", planRevision: 4, rootRevision: 8,
    title: "计划", archived: false, isActive: true, successorId: "plan-b", blocked: null,
    impact: [], requiresChecked: false, previewHash: "b".repeat(64) };
  const confirmation: PlanDeleteConfirmation = { projectId: preview.projectId, planId: preview.planId,
    expectedPlanRevision: preview.planRevision, expectedRootRevision: preview.rootRevision,
    previewHash: preview.previewHash, confirm: true };
  const receipt = { projectId: "project-a", planId: "plan-a", deleted: true, impact: [], successorId: "plan-b" };
  invoke.mockResolvedValueOnce(preview).mockResolvedValueOnce(receipt);
  expect(await planningPreviewPlanDelete("project-a", "plan-a")).toEqual(preview);
  expect(await planningDeletePlanChecked(confirmation)).toEqual(receipt);
  expect(invoke.mock.calls).toEqual([
    ["planning_preview_plan_delete", { projectId: "project-a", planId: "plan-a" }],
    ["planning_delete_plan_checked", { confirmation }],
  ]);
});
