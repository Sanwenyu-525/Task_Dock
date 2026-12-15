import { novelCharacterGet, novelCharacterSave, novelCharacterDelete, novelWorldviewGet, novelWorldviewSave, novelWorldviewDelete } from "./ipc";
import { characterAdoptionMatchesField, novelCharacterSaveWithAdoptions, type CharacterEditorDraft } from "./characterAdoptionIpc";
import type { NovelCharacter, NovelWorldviewEntry, WorldviewDraft } from "./types";
import type { NovelEntityEditorAdapter } from "./useNovelEntityEditor";

export const characterEditorAdapter: NovelEntityEditorAdapter<CharacterEditorDraft, NovelCharacter> = {
  kind: "character",
  empty: { name: "", aliases: "", intro: "", appearance: "", background: "", motivation: "", faction: "", factionEntryId: null, factionEntryName: null, status: "unknown", notes: "", tags: [] },
  toDraft: (row) => ({ name: row.name, aliases: row.aliases, intro: row.intro, appearance: row.appearance, background: row.background, motivation: row.motivation, faction: row.faction, factionEntryId: row.factionEntryId, factionEntryName: row.factionEntryName, status: row.status, notes: row.notes, tags: row.tags }),
  get: async (id) => (await novelCharacterGet(id)).character,
  save: async (projectId, { sourceAdoptions, ...draft }, id, revision) => {
    if (!sourceAdoptions?.length) return (await novelCharacterSave(projectId, draft, id, revision)).character;
    if (sourceAdoptions.some((adoption) => !characterAdoptionMatchesField(draft, adoption))) {
      throw new Error("有摘录的写入文字已修改。请恢复该段文字，或在待保存来源中选择「仅保留字段文字」。");
    }
    const adoptions = sourceAdoptions.map(({ noteTitle: _noteTitle, ...adoption }) => adoption);
    return (await novelCharacterSaveWithAdoptions(projectId, id, revision, draft, adoptions)).character;
  },
  remove: novelCharacterDelete,
};
export const worldviewEditorAdapter: NovelEntityEditorAdapter<WorldviewDraft, NovelWorldviewEntry> = {
  kind: "worldview", empty: { kind: "location", name: "", description: "", tags: [] },
  toDraft: (row) => ({ kind: row.kind, name: row.name, description: row.description, tags: row.tags }),
  get: async (id) => (await novelWorldviewGet(id)).entry,
  save: async (projectId, draft, id, revision) => (await novelWorldviewSave(projectId, draft, id, revision)).entry,
  remove: novelWorldviewDelete,
};
