//! 小说 Phase 4 前端领域模型：正文版本快照 + 修订审校。
//!
//! 这里只放纯类型、标签、表单草稿与校验；IPC 在 `ipc.ts`，UI 在
//! `RevisionPanel.tsx` / `ReviewPanel.tsx`。所有写操作都明确区分「当前正文」与
//! 「历史快照」：快照只读，恢复必须先留当前正文并携带哈希防并发覆盖。

export const REVISION_SOURCES = ["manual", "milestone"] as const;
export type RevisionSource = (typeof REVISION_SOURCES)[number];

export const REVISION_SOURCE_LABELS: Record<string, string> = {
  manual: "手动快照",
  milestone: "里程碑快照",
  pre_restore: "恢复前自动快照",
  export: "导出快照",
};

export const REVIEW_ROUND_SCOPES = ["book", "volume", "chapter", "scene"] as const;
export type ReviewRoundScope = (typeof REVIEW_ROUND_SCOPES)[number];

export const REVIEW_ROUND_SCOPE_LABELS: Record<ReviewRoundScope, string> = {
  book: "全书",
  volume: "按卷",
  chapter: "按章",
  scene: "按场景",
};

export const REVIEW_ROUND_STATUSES = ["planned", "active", "completed", "cancelled"] as const;
export type ReviewRoundStatus = (typeof REVIEW_ROUND_STATUSES)[number];

export const REVIEW_ROUND_STATUS_LABELS: Record<ReviewRoundStatus, string> = {
  planned: "待开始",
  active: "进行中",
  completed: "已完成",
  cancelled: "已取消",
};

export const REVIEW_ISSUE_TYPES = [
  "structure",
  "character",
  "timeline",
  "setting",
  "language",
  "proofread",
  "continuity",
  "other",
] as const;
export type ReviewIssueType = (typeof REVIEW_ISSUE_TYPES)[number];

export const REVIEW_ISSUE_TYPE_LABELS: Record<ReviewIssueType, string> = {
  structure: "结构",
  character: "人物",
  timeline: "时间线",
  setting: "设定",
  language: "语言",
  proofread: "校对",
  continuity: "连续性",
  other: "其他",
};

export const REVIEW_ISSUE_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type ReviewIssueSeverity = (typeof REVIEW_ISSUE_SEVERITIES)[number];

export const REVIEW_ISSUE_SEVERITY_LABELS: Record<ReviewIssueSeverity, string> = {
  low: "低",
  medium: "中",
  high: "高",
  critical: "严重",
};

export const REVIEW_ISSUE_STATUSES = [
  "open",
  "accepted",
  "in_progress",
  "fixed",
  "wont_fix",
  "false_positive",
] as const;
export type ReviewIssueStatus = (typeof REVIEW_ISSUE_STATUSES)[number];

export const REVIEW_ISSUE_STATUS_LABELS: Record<ReviewIssueStatus, string> = {
  open: "待确认",
  accepted: "已确认",
  in_progress: "修改中",
  fixed: "已修复",
  wont_fix: "不修改",
  false_positive: "误报",
};

export const REVIEW_ISSUE_SOURCES = ["human", "ai_suggestion", "rule"] as const;
export type ReviewIssueSource = (typeof REVIEW_ISSUE_SOURCES)[number];

export const REVIEW_ISSUE_SOURCE_LABELS: Record<ReviewIssueSource, string> = {
  human: "人工记录",
  ai_suggestion: "AI 建议",
  rule: "规则检查",
};

export const REVIEW_ISSUE_LOCATION_LABELS: Record<string, string> = {
  none: "未绑定章节",
  chapter: "仅定位到章节",
  current: "与绑定快照一致",
  stale: "正文已变化，定位失效",
};

export interface NovelManuscriptRevision {
  id: string;
  projectId: string;
  chapterId: string;
  revisionNo: number;
  wordCount: number;
  charCount: number;
  contentSha256: string;
  source: string;
  note: string;
  createdBy: string;
  createdAt: string;
  matchesCurrent: boolean;
}

export interface NovelRevisionChapterInfo {
  id: string;
  title: string;
  wordCount: number;
  charCount: number;
  contentSha256: string;
  updatedAt: string;
  revisionCount: number;
}

export interface NovelManuscriptRevisionList {
  chapter: NovelRevisionChapterInfo;
  revisions: NovelManuscriptRevision[];
}

export interface NovelManuscriptRevisionDetail extends NovelManuscriptRevision {
  content: string;
}

export interface NovelManuscriptRevisionDraft {
  source: RevisionSource;
  note: string;
}

export interface NovelRevisionDiffEndpoint {
  revisionId: string | null;
  revisionNo: number | null;
  label: string;
  wordCount: number;
  charCount: number;
  contentSha256: string;
}

export interface NovelRevisionDiffStats {
  equal: number;
  added: number;
  removed: number;
  changed: number;
}

export type RevisionDiffLineKind = "equal" | "added" | "removed" | "changed";

export interface NovelRevisionDiffLine {
  kind: RevisionDiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  oldText: string;
  newText: string;
}

export interface NovelRevisionDiff {
  from: NovelRevisionDiffEndpoint;
  to: NovelRevisionDiffEndpoint;
  stats: NovelRevisionDiffStats;
  lines: NovelRevisionDiffLine[];
}

export interface NovelRevisionRestoreResult {
  preRestoreRevisionId: string;
  restoredFromRevisionId: string;
  restoredFromRevisionNo: number;
  chapter: {
    id: string;
    title: string;
    wordCount: number;
    [key: string]: unknown;
  };
}

export interface NovelReviewRound {
  id: string;
  projectId: string;
  roundNo: number;
  name: string;
  goal: string;
  scopeKind: ReviewRoundScope;
  scopeVolumeId: string | null;
  scopeChapterId: string | null;
  scopeSceneId: string | null;
  scopeVolumeTitle: string;
  scopeChapterTitle: string;
  scopeSceneTitle: string;
  scopeValid: boolean;
  dimensions: string[];
  status: ReviewRoundStatus;
  startedAt: string;
  endedAt: string;
  issueCount: number;
  unresolvedCount: number;
  fixedCount: number;
  highCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface NovelReviewRoundDraft {
  name: string;
  goal: string;
  scopeKind: ReviewRoundScope;
  scopeVolumeId: string | null;
  scopeChapterId: string | null;
  scopeSceneId: string | null;
  dimensions: string[];
  status: ReviewRoundStatus;
}

export interface NovelReviewIssue {
  id: string;
  projectId: string;
  roundId: string;
  roundName: string;
  issueType: ReviewIssueType;
  severity: ReviewIssueSeverity;
  title: string;
  description: string;
  status: ReviewIssueStatus;
  chapterId: string | null;
  chapterTitle: string;
  sceneId: string | null;
  sceneTitle: string;
  revisionId: string | null;
  revisionNo: number | null;
  locationState: "none" | "chapter" | "current" | "stale";
  evidence: string;
  suggestedAction: string;
  source: ReviewIssueSource;
  sourceDetail: string;
  createdAt: string;
  updatedAt: string;
}

export interface NovelReviewIssueDraft {
  roundId: string;
  issueType: ReviewIssueType;
  severity: ReviewIssueSeverity;
  title: string;
  description: string;
  status: ReviewIssueStatus;
  chapterId: string | null;
  sceneId: string | null;
  revisionId: string | null;
  evidence: string;
  suggestedAction: string;
  source: ReviewIssueSource;
  sourceDetail: string;
  statusReason: string;
}

export interface NovelReviewHistoryEntry {
  id: string;
  projectId: string;
  issueId: string;
  fromStatus: string;
  toStatus: string;
  reason: string;
  changedAt: string;
}

export interface NovelReviewSummary {
  rounds: number;
  activeRounds: number;
  issues: number;
  unresolved: number;
  fixed: number;
  high: number;
  stale: number;
}

export interface NovelReviewSnapshot {
  rounds: NovelReviewRound[];
  issues: NovelReviewIssue[];
  history: NovelReviewHistoryEntry[];
  summary: NovelReviewSummary;
}

export type RoundFieldErrors = Partial<
  Record<"name" | "scope" | "dimensions" | "status", string>
>;

export type IssueFieldErrors = Partial<
  Record<"title" | "round" | "location" | "statusReason" | "sourceDetail", string>
>;

export function emptyRoundDraft(): NovelReviewRoundDraft {
  return {
    name: "",
    goal: "",
    scopeKind: "book",
    scopeVolumeId: null,
    scopeChapterId: null,
    scopeSceneId: null,
    dimensions: ["结构", "语言"],
    status: "planned",
  };
}

export function roundDraftFrom(round: NovelReviewRound): NovelReviewRoundDraft {
  return {
    name: round.name,
    goal: round.goal,
    scopeKind: round.scopeKind,
    scopeVolumeId: round.scopeVolumeId,
    scopeChapterId: round.scopeChapterId,
    scopeSceneId: round.scopeSceneId,
    dimensions: [...round.dimensions],
    status: round.status,
  };
}

export function emptyIssueDraft(roundId: string): NovelReviewIssueDraft {
  return {
    roundId,
    issueType: "continuity",
    severity: "medium",
    title: "",
    description: "",
    status: "open",
    chapterId: null,
    sceneId: null,
    revisionId: null,
    evidence: "",
    suggestedAction: "",
    source: "human",
    sourceDetail: "",
    statusReason: "",
  };
}

export function issueDraftFrom(issue: NovelReviewIssue): NovelReviewIssueDraft {
  return {
    roundId: issue.roundId,
    issueType: issue.issueType,
    severity: issue.severity,
    title: issue.title,
    description: issue.description,
    status: issue.status,
    chapterId: issue.chapterId,
    sceneId: issue.sceneId,
    revisionId: issue.revisionId,
    evidence: issue.evidence,
    suggestedAction: issue.suggestedAction,
    source: issue.source,
    sourceDetail: issue.sourceDetail,
    statusReason: "",
  };
}

/** 轮次范围的可读描述；范围对象已被删除时明确标记失效，而不是猜测标题。 */
export function roundScopeText(round: NovelReviewRound): string {
  if (!round.scopeValid) return "范围对象已删除";
  switch (round.scopeKind) {
    case "book":
      return "全书";
    case "volume":
      return round.scopeVolumeTitle ? `卷：${round.scopeVolumeTitle}` : "按卷";
    case "chapter":
      return round.scopeChapterTitle ? `章：${round.scopeChapterTitle}` : "按章";
    case "scene": {
      const chapter = round.scopeChapterTitle || "未归章";
      const scene = round.scopeSceneTitle || "场景";
      return `${chapter} / ${scene}`;
    }
    default:
      return "范围未知";
  }
}

export function revisionSourceLabel(source: string): string {
  return REVISION_SOURCE_LABELS[source] ?? source;
}

export function revisionLabel(revision: NovelManuscriptRevision): string {
  return `第 ${revision.revisionNo} 版 · ${revisionSourceLabel(revision.source)}`;
}

export function issueLocationLabel(issue: NovelReviewIssue): string {
  return REVIEW_ISSUE_LOCATION_LABELS[issue.locationState] ?? "定位未知";
}

export function issueIsOpen(issue: NovelReviewIssue): boolean {
  return issue.status !== "fixed" && issue.status !== "wont_fix" && issue.status !== "false_positive";
}

export function issueStatusTransitions(status: ReviewIssueStatus): ReviewIssueStatus[] {
  switch (status) {
    case "open":
      return ["accepted", "wont_fix", "false_positive"];
    case "accepted":
      return ["in_progress", "fixed", "wont_fix", "false_positive"];
    case "in_progress":
      return ["fixed", "open", "wont_fix", "false_positive"];
    case "fixed":
    case "wont_fix":
    case "false_positive":
      return ["open"];
    default:
      return [];
  }
}

export function roundStatusTransitions(status: ReviewRoundStatus): ReviewRoundStatus[] {
  switch (status) {
    case "planned":
      return ["active", "cancelled"];
    case "active":
      return ["completed", "cancelled"];
    default:
      return [];
  }
}

export function canCreateIssue(round: NovelReviewRound | null): boolean {
  return Boolean(round && round.status !== "completed" && round.status !== "cancelled");
}

/** 维度输入：中文/英文逗号、分号、换行分隔；去重并限制 8 个。 */
export function parseDimensions(text: string): string[] {
  const values = text
    .split(/[,，;；\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  return Array.from(new Set(values)).slice(0, 8);
}

export function validateRoundDraft(draft: NovelReviewRoundDraft): RoundFieldErrors {
  const errors: RoundFieldErrors = {};
  if (!draft.name.trim()) errors.name = "轮次名称不能为空";
  else if (draft.name.trim().length > 160) errors.name = "轮次名称不能超过 160 个字符";
  if (draft.dimensions.length === 0) errors.dimensions = "至少保留一个检查维度";
  else if (draft.dimensions.length > 8) errors.dimensions = "检查维度最多 8 个";
  if (draft.scopeKind === "volume" && !draft.scopeVolumeId) errors.scope = "请选择审校卷";
  if (draft.scopeKind === "chapter" && !draft.scopeChapterId) errors.scope = "请选择审校章节";
  if (draft.scopeKind === "scene" && (!draft.scopeChapterId || !draft.scopeSceneId)) {
    errors.scope = "场景范围必须选择章节和场景";
  }
  return errors;
}

export function validateIssueDraft(
  draft: NovelReviewIssueDraft,
  options: { statusChanged: boolean },
): IssueFieldErrors {
  const errors: IssueFieldErrors = {};
  if (!draft.title.trim()) errors.title = "问题标题不能为空";
  else if (draft.title.trim().length > 200) errors.title = "问题标题不能超过 200 个字符";
  if (!draft.roundId) errors.round = "必须先选择审校轮次";
  if (draft.sceneId && !draft.chapterId) errors.location = "选择场景前必须先选择章节";
  if (draft.revisionId && !draft.chapterId) errors.location = "绑定正文版本前必须先选择章节";
  if (options.statusChanged && !draft.statusReason.trim()) {
    errors.statusReason = "状态变化必须填写原因";
  }
  if (draft.source !== "human" && !draft.sourceDetail.trim()) {
    errors.sourceDetail = "非人工问题必须填写来源说明";
  }
  return errors;
}

export function hasErrors(errors: Record<string, string | undefined>): boolean {
  return Object.values(errors).some(Boolean);
}

/** diff 统计文案：0 行变化时明确写「内容一致」，不假装有修改。 */
export function diffStatsText(stats: NovelRevisionDiffStats): string {
  if (stats.added + stats.removed + stats.changed === 0) return "内容一致";
  const parts = [
    `新增 ${stats.added}`,
    `删除 ${stats.removed}`,
    `修改 ${stats.changed}`,
  ];
  return parts.join(" · ");
}

/** 审校摘要中优先展示的风险项；数量为 0 时不生成空提示。 */
export function reviewRiskNotes(summary: NovelReviewSummary): string[] {
  const notes: string[] = [];
  if (summary.high > 0) notes.push(`高/严重问题 ${summary.high} 条`);
  if (summary.stale > 0) notes.push(`定位失效 ${summary.stale} 条`);
  if (summary.unresolved > 0) notes.push(`未关闭 ${summary.unresolved} 条`);
  return notes;
}
