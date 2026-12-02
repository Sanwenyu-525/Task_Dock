import { creativeInvoke } from "../ipc";
import type { NovelOutlineNode, OutlineNodeDraft, NovelNodePlotlineLink } from "./storyPlanning";

export interface SavedOutlineNode extends NovelOutlineNode { revision: number; plotlineIds: string[] }
export interface OutlineDeleteImpact {
  projectId: string;
  target: SavedOutlineNode;
  previewHash: string;
  nodes: Array<{ id: string; title: string; parentId: string | null; nodeKind: string }>;
  impact: { nodesDeleted: number; descendants: number; nodeLinksRemoved: number; arcNodesDetached: number; arcsTouched: number; chaptersDeleted: number };
}
export function novelOutlineNodeSave(projectId: string, draft: OutlineNodeDraft, id?: string | null, expectedRevision?: number, plotlineIds?: string[]) {
  return creativeInvoke<SavedOutlineNode>("novel_outline_node_save", { projectId, id: id ?? null, draft, expectedRevision, plotlineIds });
}
export function novelOutlineNodeDeleteImpact(projectId: string, id: string) {
  return creativeInvoke<OutlineDeleteImpact>("novel_story_planning_snapshot", { projectId, outlineDeleteId: id });
}
export function novelOutlineNodeDelete(projectId: string, id: string, cascadeChildren: boolean, expectedRevision?: number, previewHash?: string) {
  return creativeInvoke<{ ok: true }>("novel_outline_node_delete", { projectId, id, cascadeChildren, expectedRevision, previewHash });
}
export function novelOutlineNodeMove(projectId: string, nodeId: string, parentId: string | null, sortOrder: number, expectedRevision?: number) {
  return creativeInvoke<NovelOutlineNode[]>("novel_outline_node_move", { projectId, nodeId, parentId, sortOrder, expectedRevision });
}
export function novelOutlineReorder(projectId: string, parentId: string | null, orderedIds: string[], expectedRevision?: number) {
  return creativeInvoke<NovelOutlineNode[]>("novel_outline_reorder", { projectId, parentId, orderedIds, expectedRevision });
}
export function novelOutlineNodePlotlinesSet(projectId: string, nodeId: string, plotlineIds: string[], expectedRevision?: number) {
  return creativeInvoke<NovelNodePlotlineLink[]>("novel_outline_node_plotlines_set", { projectId, nodeId, plotlineIds, expectedRevision });
}
