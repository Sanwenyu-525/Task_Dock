import { creativeInvoke } from "../ipc";
import { characterFactionBinding } from "./characterFactionBinding";
import type { NoteExcerptSelection } from "./NovelNoteExcerpt";
import type { CharacterDraft, NovelCharacter } from "./types";

export const CHARACTER_ADOPTION_FIELDS = {
  intro: "简介",
  appearance: "外貌与性格",
  background: "背景经历",
  motivation: "目标与动机",
  faction: "阵营 / 身份 / 组织",
  notes: "备注",
} as const;

export type CharacterAdoptionField = keyof typeof CHARACTER_ADOPTION_FIELDS;
type CharacterAdoptionInput = Omit<NoteExcerptSelection<CharacterAdoptionField>, "noteTitle">;
export type PendingCharacterAdoption = NoteExcerptSelection<CharacterAdoptionField>;
export type CharacterEditorDraft = CharacterDraft & { sourceAdoptions?: PendingCharacterAdoption[] };
export const MAX_CHARACTER_ADOPTIONS = 30;

export function characterAdoptionMatchesField(draft: CharacterDraft, adoption: PendingCharacterAdoption): boolean {
  const field = draft[adoption.field].replace(/\r\n?/g, "\n");
  return field.includes(adoption.appliedText.replace(/\r\n?/g, "\n"));
}

export type CharacterAdoption = PendingCharacterAdoption & {
  id: string;
  characterId: string;
  characterName: string;
  characterRevision: number;
  characterAvailable: boolean;
  createdAt: string;
  sourceAvailable: boolean;
};

export function novelCharacterSaveWithAdoptions(
  projectId: string, characterId: string | null, expectedRevision: number,
  draft: CharacterDraft, adoptions: CharacterAdoptionInput[],
) {
  const { factionEntryId: _factionEntryId, factionEntryName: _factionEntryName, ...fields } = draft;
  return creativeInvoke<{ character: NovelCharacter }>("novel_character_save_with_adoptions", {
    projectId, characterId, expectedRevision, draft: { ...fields, ...characterFactionBinding(draft) }, adoptions,
  });
}

export function novelCharacterAdoptionsList(projectId: string, characterId: string | null, limit: number, offset: number) {
  return creativeInvoke<{ items: CharacterAdoption[]; hasMore: boolean }>("novel_character_adoptions_list", {
    projectId, characterId, limit, offset,
  });
}

export function novelCharacterAdoptionNote(projectId: string, adoptionId: string) {
  return creativeInvoke<{ id: string; title: string; content: string; revision: number }>("novel_character_adoption_note", {
    projectId, adoptionId,
  });
}
