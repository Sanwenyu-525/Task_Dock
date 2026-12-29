import { creativeInvoke } from "../ipc";
import type { NovelOutlineNode, OutlineNodeDraft, NovelNodePlotlineLink } from "./storyPlanning";
import type { NovelChapterSummary } from "./types";
import type { PlanningReferenceCounts, PlanningReferenceGroups } from "./planningReferenceImpact";

export interface SavedOutlineNode extends NovelOutlineNode { revision: number; plotlineIds: string[] }
export function novelOutlineChapterCreate(projectId: string, nodeId: string, expectedRevision: number, volumeId?: string | null) {
  return creativeInvoke<{ chapter: NovelChapterSummary; node: SavedOutlineNode; created: boolean }>("novel_outline_chapter_create", {
    projectId, nodeId, expectedRevision, volumeId: volumeId ?? null,
  });
}
export interface OutlineDeleteImpact {
  projectId: string;
  target: SavedOutlineNode;
  previewHash: string;
  nodes: Array<{ id: string; title: string; parentId: string | null; nodeKind: string }>;
  currentReferences?: PlanningReferenceGroups;
  impact: PlanningReferenceCounts & {
    nodesDeleted: number; descendants: number; nodeLinksRemoved: number; arcNodesDetached: number; arcsTouched: number; chaptersDeleted: number;
    /** Older desktop runtimes omit these; omission must not be interpreted as zero. */
    briefRefsRemoved?: number; briefRefVersionsRemoved?: number;
  };
}
export function outlineBriefRemovalCounts(impact: OutlineDeleteImpact["impact"] | undefined) {
  const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const refs = count(impact?.briefRefsRemoved);
  const versions = count(impact?.briefRefVersionsRemoved);
  return { refs, versions, complete: refs !== null && versions !== null };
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
