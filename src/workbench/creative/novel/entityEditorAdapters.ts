import { novelCharacterGet, novelCharacterSave, novelCharacterDelete, novelWorldviewGet, novelWorldviewSave, novelWorldviewDelete } from "./ipc";
import type { CharacterDraft, NovelCharacter, NovelWorldviewEntry, WorldviewDraft } from "./types";
import type { NovelEntityEditorAdapter } from "./useNovelEntityEditor";

export const characterEditorAdapter: NovelEntityEditorAdapter<CharacterDraft, NovelCharacter> = {
  kind: "character",
  empty: { name: "", aliases: "", intro: "", appearance: "", background: "", motivation: "", faction: "", status: "unknown", notes: "", tags: [] },
  toDraft: (row) => ({ name: row.name, aliases: row.aliases, intro: row.intro, appearance: row.appearance, background: row.background, motivation: row.motivation, faction: row.faction, status: row.status, notes: row.notes, tags: row.tags }),
  get: async (id) => (await novelCharacterGet(id)).character,
  save: async (projectId, draft, id, revision) => (await novelCharacterSave(projectId, draft, id, revision)).character,
  remove: novelCharacterDelete,
};
export const worldviewEditorAdapter: NovelEntityEditorAdapter<WorldviewDraft, NovelWorldviewEntry> = {
  kind: "worldview", empty: { kind: "location", name: "", description: "", tags: [] },
  toDraft: (row) => ({ kind: row.kind, name: row.name, description: row.description, tags: row.tags }),
  get: async (id) => (await novelWorldviewGet(id)).entry,
  save: async (projectId, draft, id, revision) => (await novelWorldviewSave(projectId, draft, id, revision)).entry,
  remove: novelWorldviewDelete,
};
