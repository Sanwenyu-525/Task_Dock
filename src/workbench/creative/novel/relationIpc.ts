//! 人物关系 IPC，沿用统一专业命令出口。
import { creativeInvoke } from "../ipc";
import type { NovelCharacterRelation, RelationType } from "./types";

export function novelCharacterRelationList(
  projectId: string,
  characterId?: string | null,
) {
  return creativeInvoke<{ relations: NovelCharacterRelation[] }>(
    "novel_character_relation_list",
    { projectId, characterId: characterId ?? null },
  );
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

export function novelCharacterRelationDelete(id: string, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_character_relation_delete", { id, expectedRevision });
}
