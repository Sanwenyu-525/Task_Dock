import { creativeInvoke } from "../ipc";

export type ObjectResearchKind = "worldview" | "timeline_event" | "scene";

export interface ObjectResearchSource {
  linkId: string;
  noteId: string;
  noteRevision: number;
  sourceExcerpts: string[];
  appliedText: string;
}

export interface ObjectResearchRecord extends ObjectResearchSource {
  id: string;
  targetKind: ObjectResearchKind;
  targetId: string;
  targetTitle: string;
  targetAvailable: boolean;
  noteTitle: string;
  createdAt: string;
  sourceAvailable: boolean;
}

export function novelObjectResearchSave(projectId: string, targetKind: ObjectResearchKind, targetId: string, source: ObjectResearchSource) {
  return creativeInvoke<ObjectResearchRecord>("novel_object_research_save", { projectId, targetKind, targetId, source });
}

export function novelObjectResearchList(projectId: string, targetKind: ObjectResearchKind | null, targetId: string | null, limit: number, offset: number) {
  return creativeInvoke<{ items: ObjectResearchRecord[]; hasMore: boolean }>("novel_object_research_list", { projectId, targetKind, targetId, limit, offset });
}

export function novelObjectResearchNote(projectId: string, recordId: string) {
  return creativeInvoke<{ id: string; title: string; content: string; revision: number }>("novel_object_research_note", { projectId, recordId });
}
