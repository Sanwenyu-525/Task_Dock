import type { CharacterDraft } from "./types";

/** 嵌套命令区分未提供、明确解除与按 ID 绑定；展示名称不进入写入契约。 */
export function characterFactionBinding(draft: CharacterDraft) {
  return draft.factionEntryId === undefined
    ? {}
    : { factionBinding: { entryId: draft.factionEntryId } };
}
