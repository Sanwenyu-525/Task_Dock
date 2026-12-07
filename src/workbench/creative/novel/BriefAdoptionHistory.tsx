import { useCallback } from "react";
import { NovelNoteAdoptionHistory } from "./NovelNoteAdoptionHistory";
import { BRIEF_ADOPTION_FIELDS, novelStoryBriefAdoptionNote, novelStoryBriefAdoptionsList } from "./storyBriefIpc";

export function BriefAdoptionHistory({ projectId, label = "摘录来源记录", onResumeWriting }: {
  projectId: string;
  label?: string;
  onResumeWriting?: () => void;
}) {
  const readPage = useCallback(async (limit: number, offset: number) => {
    const page = await novelStoryBriefAdoptionsList(projectId, limit, offset);
    return { ...page, items: page.items.map((item) => ({
      ...item, fieldLabel: BRIEF_ADOPTION_FIELDS[item.field], versionLabel: `企划 v${item.briefRevision}`,
    })) };
  }, [projectId]);
  const readNote = useCallback((id: string) => novelStoryBriefAdoptionNote(projectId, id), [projectId]);

  return <NovelNoteAdoptionHistory scopeKey={projectId} label={label} emptyText="本书还没有已保存的摘录来源。"
    readPage={readPage} readNote={readNote} onResumeWriting={onResumeWriting} />;
}
