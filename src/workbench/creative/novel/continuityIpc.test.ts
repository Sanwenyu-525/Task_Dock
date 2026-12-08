import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelContinuityRun, novelContinuityFindingUpdate, novelContinuityFindingDelete, novelContinuityFindingDeletePreview } from "./ipc";
import { novelContinuityObservationsList } from "./continuityIpc";
beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue({ ok: true }); });
it("公开 IPC 重导出传递聚合/Finding 版本，并兼容省略版本的旧调用", async () => {
  await novelContinuityRun("p1", "book", null, ["rule"], 7);
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_run", { projectId: "p1", scopeKind: "book", scopeId: null, ruleIds: ["rule"], expectedRevision: 7 });
  await novelContinuityFindingUpdate("p1", "f1", "accepted", "原因", 3);
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_finding_update", { projectId: "p1", findingId: "f1", status: "accepted", reason: "原因", expectedRevision: 3 });
  await novelContinuityFindingDeletePreview("p1", "f1");
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_snapshot", { projectId: "p1", deleteFindingId: "f1" });
  await novelContinuityFindingDelete("p1", "f1", 4, "preview");
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_finding_delete", { projectId: "p1", findingId: "f1", expectedRevision: 4, previewHash: "preview" });
  await novelContinuityRun("p1", "book", null, []);
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_run", { projectId: "p1", scopeKind: "book", scopeId: null, ruleIds: [], expectedRevision: undefined });
});
it("历史观察按需分页，默认窗口不预取整库", async () => {
  await novelContinuityObservationsList({ projectId: "p1", findingId: "f1" });
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_observations_list", { projectId: "p1", findingId: "f1", limit: 20, offset: 0 });
  await novelContinuityObservationsList({ projectId: "p1", findingId: "f1", limit: 10, offset: 20 });
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_observations_list", { projectId: "p1", findingId: "f1", limit: 10, offset: 20 });
  await novelContinuityFindingUpdate("p1", "f1", "new", "再次发现，继续核对", 12);
  expect(invoke).toHaveBeenLastCalledWith("novel_continuity_finding_update", { projectId: "p1", findingId: "f1", status: "new", reason: "再次发现，继续核对", expectedRevision: 12 });
});
