import type { NovelTextSearchHit, NovelTextSearchPage, NovelTextSearchSource } from "./NovelTextSearchIpc";

export const searchContent = "风\r\n前🌊潮\r\n后";
export const searchHit: NovelTextSearchHit = {
  kind: "chapter", id: "chapter-1", chapterId: "chapter-1", title: "很长的第一章：渡河前夜",
  volumeId: "volume-1", volumeTitle: "第一卷", quote: "前🌊潮", matchText: "🌊潮",
  startScalar: 4, endScalar: 6, contentHash: "current-sha", noteId: null, documentId: null, linkId: null,
};
export const searchNoteHit: NovelTextSearchHit = {
  ...searchHit, kind: "note", id: "note-1", noteId: "note-1", linkId: "link-1", chapterId: null,
  title: "河岸调研笔记", volumeId: null, volumeTitle: null,
};
export const searchSource: NovelTextSearchSource = {
  projectId: "book", kind: "note", id: "note-1", title: searchNoteHit.title,
  content: searchContent, contentHash: searchNoteHit.contentHash,
};
export function searchPage(patch: Partial<NovelTextSearchPage> = {}): NovelTextSearchPage {
  return { projectId: "book", query: "🌊潮", scope: "all", hits: [searchHit, searchNoteHit],
    hasMore: false, nextCursor: null, truncated: false, indexedDocuments: 2, warning: null, ...patch };
}
