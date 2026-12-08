import type { NovelTextSearchHit, NovelTextSearchPage, NovelTextSearchSource } from "./NovelTextSearchIpc";
import type { NovelChapterSummary, NovelSourceRoot, NovelVolume } from "../../../lib/bridge";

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
export const searchExternalRoots: NovelSourceRoot[] = [
  { id: "root-1", projectId: "book", folderPath: "D:\\小说资料\\调研", sourceKind: "project_folder", role: "reference",
    enabled: true, recursive: true, maxDepth: 5, includeHidden: false, includeExtensions: ["txt", "md"],
    excludePatterns: [], status: "ready", lastScanAt: "2026-12-08", lastScanId: "scan-1", fileCount: 2,
    readyCount: 2, createdAt: "2026-12-08", updatedAt: "2026-12-08" },
  { id: "root-2", projectId: "book", folderPath: "D:\\小说资料\\设定", sourceKind: "project_folder", role: "reference",
    enabled: true, recursive: true, maxDepth: 5, includeHidden: false, includeExtensions: ["txt", "md"],
    excludePatterns: [], status: "ready", lastScanAt: "2026-12-08", lastScanId: "scan-2", fileCount: 1,
    readyCount: 1, createdAt: "2026-12-08", updatedAt: "2026-12-08" },
];
export const searchExternalHit: NovelTextSearchHit = {
  ...searchNoteHit, kind: "external", id: "file-1", noteId: null, linkId: null, title: "河岸.md",
  sourcePath: "水文/河岸.md", sourceRootName: "调研", sourceRootId: "root-1",
};
export const searchExternalSource: NovelTextSearchSource = {
  ...searchSource, kind: "external", id: searchExternalHit.id, title: searchExternalHit.title,
  sourcePath: searchExternalHit.sourcePath, sourceRootName: searchExternalHit.sourceRootName,
  sourceRootId: searchExternalHit.sourceRootId,
};
export function searchPage(patch: Partial<NovelTextSearchPage> = {}): NovelTextSearchPage {
  return { projectId: "book", query: "🌊潮", scope: "all", hits: [searchHit, searchNoteHit],
    hasMore: false, nextCursor: null, truncated: false, indexedDocuments: 2, warning: null, ...patch };
}

const directoryRecord = { projectId: "book", createdAt: "2026-12-08", updatedAt: "2026-12-08" };
export const searchDirectory: { volumes: NovelVolume[]; chapters: NovelChapterSummary[] } = {
  volumes: [
    { ...directoryRecord, id: "volume-1", title: "第一卷", sortOrder: 0 },
    { ...directoryRecord, id: "volume-2", title: "第二卷", sortOrder: 1 },
  ],
  chapters: [
    { ...directoryRecord, id: "chapter-1", volumeId: "volume-1", title: "第十二章：渡河前夜", wordCount: 7, sortOrder: 0 },
    { ...directoryRecord, id: "chapter-2", volumeId: "volume-2", title: "第十二章：渡河前夜", wordCount: 8, sortOrder: 0 },
    { ...directoryRecord, id: "chapter-112", volumeId: "volume-1", title: "第一百一十二章：返航", wordCount: 9, sortOrder: 1 },
    { ...directoryRecord, id: "chapter-unfiled", volumeId: null, title: "尾声", wordCount: 4, sortOrder: 2 },
  ],
};
