import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelOutlineChapterCreate, novelOutlineNodeSave, novelOutlineNodeDeleteImpact, novelOutlineNodeDelete, novelOutlineNodeMove, novelOutlineReorder, novelOutlineNodePlotlinesSet } from "./outlineIpc";
beforeEach(() => vi.clearAllMocks());
it("从章纲建章透传项目、已保存节点与版本，默认未分卷", () => {
  novelOutlineChapterCreate("p", "n", 5);
  expect(invoke).toHaveBeenLastCalledWith("novel_outline_chapter_create", { projectId: "p", nodeId: "n", expectedRevision: 5, volumeId: null });
});
it("所有写入透传版本，保存透传完整关联；删除预览走只读快照", () => {
  const draft = { title: "幕一", summary: "", parentId: null, targetChapterId: null, sortOrder: 0, nodeKind: "act" as const, status: "planned" as const };
  novelOutlineNodeSave("p", draft, "n", 2, ["plot"]);
  expect(invoke).toHaveBeenLastCalledWith("novel_outline_node_save", { projectId: "p", id: "n", draft, expectedRevision: 2, plotlineIds: ["plot"] });
  novelOutlineNodeDeleteImpact("p", "n"); expect(invoke).toHaveBeenLastCalledWith("novel_story_planning_snapshot", { projectId: "p", outlineDeleteId: "n" });
  novelOutlineNodeDelete("p", "n", true, 2, "hash"); expect(invoke).toHaveBeenLastCalledWith("novel_outline_node_delete", { projectId: "p", id: "n", cascadeChildren: true, expectedRevision: 2, previewHash: "hash" });
  novelOutlineNodeMove("p", "n", null, 1, 2); expect(invoke).toHaveBeenLastCalledWith("novel_outline_node_move", { projectId: "p", nodeId: "n", parentId: null, sortOrder: 1, expectedRevision: 2 });
  novelOutlineReorder("p", null, ["n"], 2); expect(invoke).toHaveBeenLastCalledWith("novel_outline_reorder", { projectId: "p", parentId: null, orderedIds: ["n"], expectedRevision: 2 });
  novelOutlineNodePlotlinesSet("p", "n", [], 2); expect(invoke).toHaveBeenLastCalledWith("novel_outline_node_plotlines_set", { projectId: "p", nodeId: "n", plotlineIds: [], expectedRevision: 2 });
});
