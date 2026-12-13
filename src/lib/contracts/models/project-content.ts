//! 从 `models.ts` 拆出的快速笔记、项目工作空间与小说卷章契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface NoteSummary {
  id: string;
  title: string;
  excerpt: string;
  pinned: boolean;
  favorite: boolean;
  task_id: string | null;
  workspace_id: string | null;
  source_capture_id: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  content_chars: number;
}

export type WorkspaceKind = "development" | "game" | "ai_comic" | "general" | "novel";

export type WorkspaceProjectStatus = "active" | "archived";

export type WorkspaceItemStatus = "todo" | "doing" | "blocked" | "done" | "archived";

export interface WorkspaceProject {
  id: string;
  name: string;
  kind: WorkspaceKind;
  status: WorkspaceProjectStatus;
  revision?: number;
  rootPath: string;
  rootExists: boolean;
  devProjectId: string | null;
  devProjectExists: boolean;
  devProjectName: string | null;
  note: string;
  itemCount: number;
  taskLinkCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceInstance {
  projectId: string;
  activeModule: string;
  layoutJson: string;
  lastOpenedAt: string | null;
}

export interface WorkspaceItem {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  stage: string;
  status: WorkspaceItemStatus;
  sortOrder: number;
  metadataJson: string;
  createdAt: string;
  updatedAt: string;
  /**
   * 有效版本号。桌面端写回时必须随请求携带 expectedRevision；
   * 旧数据/测试夹具可能暂缺，调用侧按 0 兜底。
   */
  revision?: number;
}

export interface WorkspaceTaskLink {
  projectId: string;
  taskId: string;
  title: string;
  status: string;
  priority: number;
  dueAt: string | null;
  createdAt: string;
}

export interface WorkspaceProjectProgress {
  projectId: string;
  itemsTotal: number;
  itemsTodo: number;
  itemsDoing: number;
  itemsBlocked: number;
  itemsDone: number;
  itemsArchived: number;
  itemsPercent: number | null;
  linkedTasksTotal: number;
  linkedTasksCompleted: number;
  linkedTasksPercent: number | null;
}

export type WorkspaceResourceKind = "note" | "agent_session" | "artifact";

export interface WorkspaceResourceLink {
  id: string;
  projectId: string;
  kind: WorkspaceResourceKind;
  target: string;
  label: string;
  note: string;
  targetExists: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceResourcePage {
  links: WorkspaceResourceLink[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface NovelVolume {
  id: string;
  projectId: string;
  title: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface NovelChapterSummary {
  id: string;
  projectId: string;
  volumeId: string | null;
  title: string;
  wordCount: number;
  /** 本章写作目标；旧快照未携带时按未设置处理。 */
  targetWords?: number | null;
  /** 目标独立于正文的并发版本；旧快照默认为 0。 */
  goalRevision?: number;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /**
   * 正文 SHA-256（小写十六进制）。`novel_chapter_get` 必定返回；列表/摘要对
   * v116 之前的旧行可能为 null（后端在下次正文保存时回填）。
   */
  contentSha256?: string | null;
}

export interface NovelChapter extends NovelChapterSummary {
  content: string;
}

/** 章卷删除影响快照。字段可能跨组重叠，各组分别展示。 */
export interface NovelDeleteImpact {
  targetKind: "chapter" | "volume";
  chapterCount: number;
  wordCount: number;
  cascade: {
    revisions: number;
    revisionWordCount: number;
    scenes: number;
    sceneLinks: number;
    presentations: number;
    entityRefs: number;
    entityRefsCharacter: number;
    entityRefsWorldview: number;
  };
  nulled: {
    reviewIssues: number;
    reviewRounds: number;
    arcNodes: number;
    relationStages: number;
    outlineNodes: number;
    threadStatusHistory: number;
    continuityFindingScopes: number;
  };
  weakInvalid: {
    storyThreadLinks: number;
    storyThreadLinkChapters: number;
    storyThreadLinkScenes: number;
    continuityFindingTargets: number;
    continuityEvidence: number;
    continuityRuns: number;
    chapterResearch?: number;
    objectResearchPreserved?: number;
    pendingBetaFeedback?: number;
  };
  preserved: {
    timelineEvents: number;
    timelineEventLinks: number;
  };
}
