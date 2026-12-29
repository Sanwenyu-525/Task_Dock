import { creativeInvoke } from "../ipc";

export interface ChapterResearchAnchor {
  start: number;
  end: number;
  text: string;
}

export interface ChapterResearchSource {
  linkId: string;
  noteId: string;
  noteRevision: number;
  sourceExcerpts: string[];
  appliedText: string;
}

export interface ChapterResearchRecord extends ChapterResearchSource {
  id: string;
  chapterId: string;
  chapterTitle: string;
  chapterAvailable: boolean;
  locationCurrent: boolean;
  contentSha256: string;
  anchor: ChapterResearchAnchor | null;
  noteTitle: string;
  sourceAvailable: boolean;
  createdAt: string;
}

export function novelChapterResearchSave(projectId: string, chapterId: string,
  expectedContentSha256: string, source: ChapterResearchSource, anchor: ChapterResearchAnchor | null, requestId?: string, pendingGuard?: {generation:string;digest:string},
) {
  return creativeInvoke<ChapterResearchRecord>("novel_chapter_research_save", { projectId, chapterId, expectedContentSha256, source, anchor, ...(requestId ? { requestId } : {}), ...(pendingGuard ? {pendingGuard} : {}) });
}

export function novelChapterResearchList(projectId: string, chapterId: string | null, limit: number, offset: number) {
  return creativeInvoke<{ items: ChapterResearchRecord[]; hasMore: boolean; supportsRequestId?: boolean; supportsPendingOperations?: boolean }>("novel_chapter_research_list", { projectId, chapterId, limit, offset });
}

export function novelChapterResearchNote(projectId: string, recordId: string) {
  return creativeInvoke<{ id: string; title: string; content: string; revision: number }>("novel_chapter_research_note", { projectId, recordId });
}
