import { creativeInvoke } from "../ipc";

export type NovelTextSearchScope = "all" | "manuscript" | "materials" | "external";
export type NovelTextSearchKind = "chapter" | "note" | "document" | "external";
export type NovelTextSearchManuscriptFilter =
  | { kind: "volume"; volumeId: string }
  | { kind: "unfiled" }
  | { kind: "chapter"; chapterId: string };

export interface NovelTextSearchHit {
  kind: NovelTextSearchKind;
  id: string;
  title: string;
  quote: string;
  matchText: string;
  startScalar: number;
  endScalar: number;
  contentHash: string;
  chapterId: string | null;
  volumeId: string | null;
  volumeTitle: string | null;
  noteId: string | null;
  documentId: string | null;
  linkId: string | null;
  sourcePath?: string | null;
  sourceRootName?: string | null;
  sourceRootId?: string | null;
}

export interface NovelTextSearchPage {
  projectId: string;
  query: string;
  scope: NovelTextSearchScope;
  hits: NovelTextSearchHit[];
  hasMore: boolean;
  nextCursor: string | null;
  truncated: boolean;
  indexedDocuments: number;
  warning: string | null;
}

export interface NovelTextSearchSource {
  projectId: string;
  kind: NovelTextSearchKind;
  id: string;
  title: string;
  content: string;
  contentHash: string;
  volumeId?: string | null;
  sourcePath?: string | null;
  sourceRootName?: string | null;
  sourceRootId?: string | null;
}

export interface NovelTextSearchIndexStatus {
  projectId: string;
  state: "notBuilt" | "current" | "stale";
  indexedDocuments: number;
  currentDocuments: number;
  upToDateDocuments: number;
  staleDocuments: number;
  missingDocuments: number;
  removedDocuments: number;
  pendingDocuments: number;
  indexedChapters: number;
  indexedNotes: number;
  indexedKnowledgeDocuments: number;
}

export interface NovelTextSearchIndexRebuildPage {
  projectId: string;
  processedDocuments: number;
  totalDocuments: number;
  done: boolean;
  nextCursor: string | null;
}

/** 创作命令沿用受控 creativeInvoke 出口；组件不直接调用 Tauri。 */
export function novelTextSearch(projectId: string, query: string, scope: NovelTextSearchScope,
  cursor: string | null = null, manuscriptFilter?: NovelTextSearchManuscriptFilter, externalRootId?: string) {
  return creativeInvoke<NovelTextSearchPage>("novel_text_search", {
    projectId, query, scope: manuscriptFilter ? "manuscript" : scope, cursor, limit: 30,
    ...(manuscriptFilter ? { manuscriptFilter } : {}),
    ...(scope === "external" && !manuscriptFilter && externalRootId ? { externalRootId } : {}),
  });
}

/** 后端重新核对本书关联及内容哈希，不从搜索结果路径读取磁盘。 */
export function novelTextSearchSource(projectId: string, hit: NovelTextSearchHit) {
  return creativeInvoke<NovelTextSearchSource>("novel_text_search_source", {
    projectId, kind: hit.kind, id: hit.id, contentHash: hit.contentHash,
  });
}

/** 显式读取本书正文与资料的全文索引状态，不触发自动建库或补齐。 */
export function novelTextSearchIndexStatus(projectId: string) {
  return creativeInvoke<NovelTextSearchIndexStatus>("novel_text_search_index_status", { projectId });
}

/** 每批仅处理少量资料并返回续跑游标；批次之间核对来源清单指纹。 */
export function novelTextSearchRebuildIndex(projectId: string, cursor: string | null = null, batchSize = 8) {
  return creativeInvoke<NovelTextSearchIndexRebuildPage>("novel_text_search_rebuild_index", {
    projectId, cursor, batchSize,
  });
}
