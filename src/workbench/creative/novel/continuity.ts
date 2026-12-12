//! 小说 Phase 5 前端领域模型：连续性检查运行、Finding、证据与状态流转。
//!
//! 边界：规则与 AI 只产生「带证据的建议」，本文件不提供任何修改正文/时间线/
//! 设定/线索的写入口。状态流转必须作者填写原因，再次检出不会自动重开。

import { toLocalInputValue } from "../../../lib/format";

export const CONTINUITY_SCOPES = ["book", "chapter", "scene"] as const;
export type ContinuityScope = (typeof CONTINUITY_SCOPES)[number];

export const CONTINUITY_SCOPE_LABELS: Record<ContinuityScope, string> = {
  book: "全书",
  chapter: "章节",
  scene: "场景",
};

export const CONTINUITY_STATUSES = ["new", "accepted", "dismissed", "fixed", "stale"] as const;
export type ContinuityStatus = (typeof CONTINUITY_STATUSES)[number];

export const CONTINUITY_STATUS_LABELS: Record<ContinuityStatus, string> = {
  new: "待处理",
  accepted: "已接受",
  dismissed: "已驳回",
  fixed: "已修复",
  stale: "需复核",
};

export const CONTINUITY_STATUS_TONES: Record<ContinuityStatus, string> = {
  new: "is-warn",
  accepted: "is-accent",
  dismissed: "is-muted",
  fixed: "is-ok",
  stale: "is-danger",
};

export const CONTINUITY_SOURCES = ["deterministic", "heuristic", "ai_suggestion"] as const;
export type ContinuitySource = (typeof CONTINUITY_SOURCES)[number];

export const CONTINUITY_SOURCE_LABELS: Record<ContinuitySource, string> = {
  deterministic: "确定性",
  heuristic: "启发式",
  ai_suggestion: "AI 建议",
};

export const CONTINUITY_SEVERITIES = ["high", "medium", "low"] as const;
export type ContinuitySeverity = (typeof CONTINUITY_SEVERITIES)[number];

export const CONTINUITY_SEVERITY_LABELS: Record<ContinuitySeverity, string> = {
  high: "高",
  medium: "中",
  low: "低",
};

export const CONTINUITY_EVIDENCE_TYPE_LABELS: Record<string, string> = {
  thread: "线索",
  thread_link: "线索关联",
  chapter: "章节",
  scene: "场景",
  timeline_event: "时间事件",
  timeline_relation: "时间关系",
  presentation: "叙事呈现",
  worldview: "世界观",
};

export interface NovelContinuityRule {
  id: string;
  version: number;
  title: string;
  source: ContinuitySource;
  severity: ContinuitySeverity;
  confidence: number;
  description: string;
}

export interface NovelContinuityEvidence {
  id: string;
  projectId: string;
  findingId: string;
  refType: string;
  refId: string;
  role: string;
  label: string;
  excerpt: string;
  createdAt: string;
}

export interface NovelContinuityHistoryEntry {
  id: string;
  projectId: string;
  findingId: string;
  fromStatus: string;
  toStatus: string;
  reason: string;
  changedAt: string;
}

export interface NovelContinuityFinding {
  revision?: number;
  id: string;
  projectId: string;
  ruleId: string;
  ruleVersion: number;
  ruleTitle: string;
  source: ContinuitySource;
  severity: ContinuitySeverity;
  confidence: number;
  title: string;
  explanation: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  scopeChapterId: string | null;
  scopeSceneId: string | null;
  scopeChapterTitle: string;
  scopeSceneTitle: string;
  scopeValid?: boolean;
  status: ContinuityStatus;
  fingerprint: string;
  firstSeenAt: string;
  lastSeenAt: string;
  statusReason: string;
  createdAt: string;
  updatedAt: string;
  evidence: NovelContinuityEvidence[];
  history: NovelContinuityHistoryEntry[];
  latestObservation?: NovelContinuityObservationSummary | null;
}

export interface NovelContinuityObservationSummary {
  id: string;
  runId: string;
  sequence: number;
  outcome: "matched" | "not_matched";
  coverage: "structured_rules" | "ai_suggestion";
  repeatedAfterResolution: boolean;
  createdAt: string;
}

export interface NovelContinuityObservationBaseline {
  version: number;
  scopeKind: ContinuityScope;
  scopeId: string | null;
  coverage: NovelContinuityObservationSummary["coverage"];
  rules: Array<{ id: string; version: number }>;
  structureSha256: string;
  chapters: Array<{ chapterId: string; available: boolean; contentSha256: string | null; revision: number | null }>;
}

export interface NovelContinuityObservation extends Omit<NovelContinuityObservationSummary, "coverage"> {
  projectId: string;
  findingId: string;
  findingRevision: number;
  baselineId: string;
  findingAvailable: boolean;
  runAvailable: boolean;
  runScopeName?: string | null;
  snapshot: Pick<NovelContinuityFinding, "id" | "ruleId" | "ruleVersion" | "ruleTitle" | "source" | "severity" |
    "confidence" | "title" | "explanation" | "targetType" | "targetId" | "targetLabel" | "scopeChapterId" |
    "scopeSceneId" | "status" | "statusReason" | "fingerprint" | "evidence">;
  baseline: NovelContinuityObservationBaseline;
  createdBy: string;
}

export interface NovelContinuityObservationPage {
  items: NovelContinuityObservation[];
  limit: number;
  offset: number;
  total: number;
  hasMore: boolean;
}

export interface NovelContinuityRun {
  id: string;
  projectId: string;
  scopeKind: ContinuityScope;
  scopeId: string | null;
  scopeName: string;
  ruleIds: string[];
  source: "deterministic" | "heuristic" | "mixed" | "ai_suggestion";
  status: "completed" | "cancelled" | "failed";
  findingsTotal: number;
  newCount: number;
  staleCount: number;
  error: string;
  startedAt: string;
  endedAt: string;
  createdAt: string;
}

export interface NovelContinuitySummary {
  total: number;
  newCount: number;
  accepted: number;
  dismissed: number;
  fixed: number;
  stale: number;
  high: number;
  medium: number;
  low: number;
  lastRunAt: string;
  lastRunScope: string;
}

export interface NovelContinuitySnapshot {
  revision?: number;
  findings: NovelContinuityFinding[];
  runs: NovelContinuityRun[];
  summary: NovelContinuitySummary;
  rules: NovelContinuityRule[];
}

export interface NovelContinuityRunResult {
  run: NovelContinuityRun;
  createdCount: number;
  refreshedCount: number;
  staleCount: number;
}

export type ContinuityFilter = "open" | "all" | "repeated" | ContinuityStatus;

export const CONTINUITY_FILTERS: ReadonlyArray<{
  id: ContinuityFilter;
  label: string;
}> = [
  { id: "open", label: "待处理" },
  { id: "accepted", label: "已接受" },
  { id: "stale", label: "需复核" },
  { id: "dismissed", label: "已驳回" },
  { id: "fixed", label: "已修复" },
  { id: "repeated", label: "再次检出" },
  { id: "all", label: "全部" },
];

export function visibleContinuityFilters(findings: NovelContinuityFinding[], selected: ContinuityFilter) {
  return CONTINUITY_FILTERS.filter(item => item.id !== "repeated" || selected === "repeated" ||
    findings.some(finding => finding.latestObservation?.repeatedAfterResolution));
}

export interface ContinuityAction {
  to: ContinuityStatus;
  label: string;
}

/** 与后端 `validate_status_transition` 同源；前端只用于渲染入口，不替代后端校验。 */
const TRANSITIONS: Record<ContinuityStatus, ContinuityAction[]> = {
  new: [
    { to: "accepted", label: "接受" },
    { to: "dismissed", label: "驳回" },
  ],
  accepted: [
    { to: "fixed", label: "标记已修复" },
    { to: "dismissed", label: "驳回" },
  ],
  stale: [
    { to: "new", label: "重新打开" },
    { to: "accepted", label: "接受" },
    { to: "dismissed", label: "驳回" },
  ],
  dismissed: [{ to: "new", label: "重新打开" }],
  fixed: [{ to: "new", label: "重新打开" }],
};

export function continuityActions(status: ContinuityStatus): ContinuityAction[] {
  return TRANSITIONS[status] ?? [];
}

export function canTransition(from: string, to: string): boolean {
  return (TRANSITIONS[from as ContinuityStatus] ?? []).some((action) => action.to === to);
}

export function continuityStatusLabel(status: string): string {
  return CONTINUITY_STATUS_LABELS[status as ContinuityStatus] ?? status;
}

export function continuitySourceLabel(source: string): string {
  return CONTINUITY_SOURCE_LABELS[source as ContinuitySource] ?? source;
}

export function continuitySeverityLabel(severity: string): string {
  return CONTINUITY_SEVERITY_LABELS[severity as ContinuitySeverity] ?? severity;
}

export function evidenceTypeLabel(refType: string): string {
  return CONTINUITY_EVIDENCE_TYPE_LABELS[refType] ?? refType;
}

export function filterFindings(
  findings: NovelContinuityFinding[],
  filter: ContinuityFilter,
): NovelContinuityFinding[] {
  if (filter === "all") return findings;
  if (filter === "repeated") return findings.filter(finding => finding.latestObservation?.repeatedAfterResolution);
  if (filter === "open") {
    return findings.filter((finding) =>
      ["new", "accepted", "stale"].includes(finding.status),
    );
  }
  return findings.filter((finding) => finding.status === filter);
}

const SEVERITY_ORDER: Record<ContinuitySeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/** 结果分组顺序：待处理 → 需复核 → 已接受 → 已驳回 → 已修复。 */
const STATUS_GROUP_ORDER: ContinuityStatus[] = ["new", "stale", "accepted", "dismissed", "fixed"];

/** 按状态分组；组内先按严重度、再按最近检出排序，避免建议与严重问题混排。 */
export function groupFindings(findings: NovelContinuityFinding[]) {
  const buckets = new Map<ContinuityStatus, NovelContinuityFinding[]>();
  for (const finding of findings) {
    const bucket = buckets.get(finding.status);
    if (bucket) bucket.push(finding);
    else buckets.set(finding.status, [finding]);
  }
  return STATUS_GROUP_ORDER.filter((status) => buckets.has(status)).map((status) => ({
    status,
    items: [...(buckets.get(status) ?? [])].sort((a, b) => {
      const severityDelta = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
      if (severityDelta !== 0) return severityDelta;
      return b.lastSeenAt.localeCompare(a.lastSeenAt);
    }),
  }));
}

export function locationLabel(finding: NovelContinuityFinding): string {
  if (finding.scopeValid === false) return "历史范围已失效，请重新检查";
  if (finding.scopeSceneTitle) return `场景 · ${finding.scopeSceneTitle}`;
  if (finding.scopeChapterTitle) return `章节 · ${finding.scopeChapterTitle}`;
  return "全书";
}

export function confidenceText(confidence: number): string {
  return `${Math.round(confidence * 100)}%`;
}

export function stampText(iso: string): string {
  return toLocalInputValue(iso).replace("T", " ") || iso || "—";
}
