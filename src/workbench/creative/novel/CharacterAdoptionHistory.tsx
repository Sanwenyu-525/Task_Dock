import { useCallback } from "react";
import {
  CHARACTER_ADOPTION_FIELDS, novelCharacterAdoptionNote, novelCharacterAdoptionsList,
} from "./characterAdoptionIpc";
import { NovelNoteAdoptionHistory } from "./NovelNoteAdoptionHistory";

export function CharacterAdoptionHistory({ projectId, characterId, label = "调研来源", onResumeWriting }: {
  projectId: string;
  characterId: string | null;
  label?: string;
  onResumeWriting?: () => void;
}) {
  const readPage = useCallback(async (limit: number, offset: number) => {
    const page = await novelCharacterAdoptionsList(projectId, characterId, limit, offset);
    return { ...page, items: page.items.map((item) => ({
      ...item,
      fieldLabel: CHARACTER_ADOPTION_FIELDS[item.field],
      versionLabel: `${item.characterName}${item.characterAvailable ? "" : "（已删除）"} v${item.characterRevision}`,
    })) };
  }, [projectId, characterId]);
  const readNote = useCallback((adoptionId: string) => novelCharacterAdoptionNote(projectId, adoptionId), [projectId]);

  return <NovelNoteAdoptionHistory scopeKey={JSON.stringify([projectId, characterId])} label={label}
    emptyText={characterId ? "此人物还没有已保存的调研来源。" : "本书还没有已保存的人物调研来源。"}
    readPage={readPage} readNote={readNote} onResumeWriting={onResumeWriting} />;
}
