import { creativeInvoke } from "../ipc";
import type { CharacterArcDraft, CharacterArcNodeDraft, NovelCharacterArc, NovelCharacterArcNode, NovelCharacterArcSnapshot, NovelRelationStage, RelationStageDraft } from "./arcsThreads";
/** 一次拉取弧光、弧光节点与关系阶段；不含人物/关系主表。 */
export function novelCharacterArcSnapshot(projectId: string) {
  return creativeInvoke<NovelCharacterArcSnapshot>("novel_character_arc_snapshot", {
    projectId,
  });
}

export type ArcDeletionKind = "arc" | "arc-node" | "relation-stage";
export type ArcDeletionPreview = {
  projectId: string;
  target: { id: string; revision: number; title?: string; label?: string };
  impact: { arcNodes: number };
  previewHash: string;
};

export function novelArcDeletePreview(projectId: string, kind: ArcDeletionKind, id: string) {
  return creativeInvoke<ArcDeletionPreview>("novel_character_arc_snapshot", { projectId, deletePreview: { kind, id } });
}

export function novelCharacterArcSave(
  projectId: string,
  draft: CharacterArcDraft,
  id?: string | null,
  expectedRevision?: number,
) {
  return creativeInvoke<NovelCharacterArc>("novel_character_arc_save", {
    projectId,
    id: id ?? null,
    draft,
    expectedRevision,
  });
}

export function novelCharacterArcDelete(projectId: string, id: string, expectedRevision: number, previewHash: string) {
  return creativeInvoke<{ ok: true }>("novel_character_arc_delete", { projectId, id, expectedRevision, previewHash });
}

export function novelCharacterArcNodeSave(
  projectId: string,
  arcId: string,
  draft: CharacterArcNodeDraft,
  id?: string | null,
  expectedRevision?: number,
) {
  return creativeInvoke<NovelCharacterArcNode>("novel_character_arc_node_save", {
    projectId,
    arcId,
    id: id ?? null,
    draft,
    expectedRevision,
  });
}

export function novelCharacterArcNodeDelete(projectId: string, id: string, expectedRevision: number, previewHash: string) {
  return creativeInvoke<{ ok: true }>("novel_character_arc_node_delete", { projectId, id, expectedRevision, previewHash });
}

export function novelRelationStageSave(
  projectId: string,
  relationId: string,
  draft: RelationStageDraft,
  id?: string | null,
  expectedRevision?: number,
) {
  return creativeInvoke<NovelRelationStage>("novel_relation_stage_save", {
    projectId,
    relationId,
    id: id ?? null,
    draft,
    expectedRevision,
  });
}

export function novelRelationStageDelete(projectId: string, id: string, expectedRevision: number, previewHash: string) {
  return creativeInvoke<{ ok: true }>("novel_relation_stage_delete", { projectId, id, expectedRevision, previewHash });
}
