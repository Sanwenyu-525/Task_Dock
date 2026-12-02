import { expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelPlotlineDelete, novelPlotlineDeleteImpact, novelPlotlineReorder, novelPlotlineSave } from "./plotlineIpc";
import type { PlotlineDraft } from "./storyPlanning";
it("预览走只读快照入口，写入传递起始版本与预览指纹", () => {
  const draft = { name: "主线" } as PlotlineDraft;
  novelPlotlineSave("p1", draft, "line", 2);
  novelPlotlineDeleteImpact("p1", "line");
  novelPlotlineDelete("p1", "line", 2, "hash");
  novelPlotlineReorder("p1", ["line"], 2);
  expect(invoke.mock.calls).toEqual([
    ["novel_plotline_save", { projectId: "p1", draft, id: "line", expectedRevision: 2 }],
    ["novel_story_planning_snapshot", { projectId: "p1", plotlineDeleteId: "line" }],
    ["novel_plotline_delete", { projectId: "p1", id: "line", expectedRevision: 2, previewHash: "hash" }],
    ["novel_plotline_reorder", { projectId: "p1", orderedIds: ["line"], expectedRevision: 2 }],
  ]);
});
