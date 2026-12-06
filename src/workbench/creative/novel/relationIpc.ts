//! 人物关系 IPC，沿用统一专业命令出口。
import { creativeInvoke } from "../ipc";
import type { NovelCharacterRelation, RelationType } from "./types";

interface NovelRelationList {
  relations: NovelCharacterRelation[];
}

export interface NovelRelationPage extends NovelRelationList {
  limit: number;
  offset: number;
  total: number;
  hasMore: boolean;
}

export type NovelRelationPageOptions =
  | { limit: number; offset?: number }
  | { limit?: number; offset: number };

export function novelCharacterRelationList(
  projectId: string,
  characterId?: string | null,
): Promise<NovelRelationList>;
export function novelCharacterRelationList(
  projectId: string,
  characterId: string | null | undefined,
  options: NovelRelationPageOptions,
): Promise<NovelRelationPage>;
export function novelCharacterRelationList(
  projectId: string,
  characterId?: string | null,
  options?: NovelRelationPageOptions,
): Promise<NovelRelationList | NovelRelationPage> {
  const scope = { projectId, characterId: characterId ?? null };
  if (!options) return creativeInvoke<NovelRelationList>("novel_character_relation_list", scope);
  return creativeInvoke<NovelRelationPage>("novel_character_relation_list", {
    ...scope,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.offset === undefined ? {} : { offset: options.offset }),
  });
}

export function novelCharacterRelationSave(input: {
  projectId: string;
  fromCharacterId: string;
  toCharacterId: string;
  relationType: RelationType;
  description: string;
  id?: string | null;
  expectedRevision?: number;
}) {
  return creativeInvoke<{ relation: NovelCharacterRelation }>(
    "novel_character_relation_save",
    {
      id: input.id ?? null,
      expectedRevision: input.expectedRevision,
      projectId: input.projectId,
      fromCharacterId: input.fromCharacterId,
      toCharacterId: input.toCharacterId,
      relationType: input.relationType,
      description: input.description,
    },
  );
}

export type RelationDeletionPreview = {
  projectId: string;
  target: NovelCharacterRelation & { revision: number };
  impact: { relationStages: number };
  previewHash: string;
};

export function novelCharacterRelationDeletePreview(projectId: string, id: string) {
  return creativeInvoke<RelationDeletionPreview>("novel_character_relation_list", { projectId, deleteId: id });
}

export function novelCharacterRelationDelete(projectId: string, id: string, expectedRevision: number, previewHash: string) {
  return creativeInvoke<{ ok: true }>("novel_character_relation_delete", { projectId, id, expectedRevision, previewHash });
}
