import { invokeCommand } from "./errors";
import type { EntityRef, LifecycleRequest } from "./developmentLifecycle";

export interface LifecycleRoadmapRow {
  id: string; kind: "phase" | "milestone" | "feature" | "task"; title: string;
  planningProjectId: string | null; startAt: string | null; dueAt: string | null;
  dependsOn: { id: string; title: string }[];
}
export const queryLifecycleRoadmap = (request: LifecycleRequest) =>
  invokeCommand<{ rows: LifecycleRoadmapRow[]; total: number; truncated: boolean }>("development_lifecycle_roadmap", { request });

export interface LifecycleEvidence {
  kind: string; id: string; title: string; subjectId: string; at: string; detail: string; available: boolean;
}
export interface LifecycleCriterionResult {
  criterion: string; verdict: "pass" | "fail" | "blocked" | "waived"; evidenceKind: string; evidenceId: string; note: string;
  assertionName?: string;
}
export interface ReviewRun {
  buildLinkId: string; runId: string; digest: string;
  repoName: string; devProjectId: string; buildId: string; artifactName: string; artifactSha256: string; bytes: number;
  commit: string; reportSha256: string; sourceName: string; reportFile: string; observedAt: string;
  verdict: "pass" | "fail" | "incomplete";
  assertions: { name: string; status: "passed" | "failed" | "skipped" }[];
  unavailableReason?: string | null;
  verificationPending?: boolean;
}
export interface LifecycleQuality {
  featureId: string; title: string; revision: number; criteria: string; criteriaVersion: string; scopeVersion: string;
  codeSnapshot: string | null; evidence: LifecycleEvidence[]; truncated: boolean; readOnly: boolean; unavailableSources: string[];
  requiresArtifact?: boolean; artifactRuns?: ReviewRun[]; runsTruncated?: boolean;
  history: { id: string; featureRevision: number; criteriaVersion: string; codeSnapshot: string | null;
    artifact?: Omit<ReviewRun, "assertions" | "unavailableReason" | "verificationPending"> | null; staleReason?: string | null;
    results: (LifecycleCriterionResult & { evidenceTitle?: string; assertionStatus?: string | null })[];
    actor: string; at: string; current: boolean }[];
}
export const queryLifecycleQuality = (workspaceProjectId: string, featureId: string) =>
  invokeCommand<LifecycleQuality>("development_lifecycle_quality", { workspaceProjectId, featureId });
export interface LifecycleQualityQueue {
  statistics?: { averageDeliveryHours: number | null; deliverySample: number; reworkCount: number | null; reworkSample: number };
  features: { ref: EntityRef; title: string; nativeStatus: { namespace: string; value: string; label: string };
    revision?: number; reviewedRevision?: number | null; staleReason?: string | null; artifactName?: string | null;
    qualityState: "unrecorded" | "current" | "stale" | "unverified"; lastAt: string | null }[];
  total: number; truncated: boolean;
  /** 开发事项验收（v168）：项目级，不随计划范围变化。 */
  items?: LifecycleItemQueueEntry[]; itemsTotal?: number; itemsTruncated?: boolean;
}
export interface LifecycleItemCriterionResult {
  criterion: string; verdict: "pass" | "fail" | "blocked" | "waived"; note: string;
}
export interface LifecycleItemReview {
  id: string; itemRevision: string; criteriaVersion: string; codeSnapshot: string;
  results: LifecycleItemCriterionResult[]; actor: string; at: string;
  current: boolean; staleReason: string | null;
}
export interface LifecycleItemQuality {
  itemId: string; title: string; stage: string; status: string; statusLabel: string;
  revision: string; scopeVersion: string; codeSnapshot: string | null;
  history: LifecycleItemReview[]; truncated: boolean; readOnly: boolean;
}
export interface LifecycleItemQueueEntry {
  ref: EntityRef; title: string; nativeStatus: { namespace: string; value: string; label: string };
  qualityState: "unrecorded" | "current" | "stale"; lastAt: string | null;
  revision: string; reviewedRevision: string | null; staleReason?: string | null;
}
export const queryLifecycleItemQuality = (workspaceProjectId: string, itemId: string) =>
  invokeCommand<LifecycleItemQuality>("development_lifecycle_item_quality", { workspaceProjectId, itemId });
export const acceptLifecycleItem = (workspaceProjectId: string, itemId: string, input: {
  operationId: string; expectedRevision: string; expectedScopeVersion: string;
  codeSnapshot: string; results: LifecycleItemCriterionResult[];
}) => invokeCommand<string>("development_lifecycle_accept_item", { workspaceProjectId, itemId, input });
export const queryLifecycleQualityQueue = (request: LifecycleRequest) =>
  invokeCommand<LifecycleQualityQueue>("development_lifecycle_quality_queue", { request });
/**
 * 构建 → 功能验收的反向索引（只读）。
 *
 * 描述的是**已保存的验收记录**：功能版本与验收标准哈希是否仍与当前一致由后端
 * 标记，证据与范围不复核。是否仍为当前结论要到「质量与验收」逐项核对。
 */
export interface BuildFeatureReviewRef {
  ref: EntityRef; title: string; featureRevision: number; currentRevision: number;
  reviewId: string; reviewedAt: string; actor: string; verdict: string;
  artifactName: string; runId: string; buildLinkId: string; reviewCount: number;
  revisionMatches: boolean; criteriaMatches: boolean;
}
export interface BuildFeatureReviews {
  reviews: BuildFeatureReviewRef[]; truncated: boolean; unreadable: boolean;
}
export const queryLifecycleBuildReviews = (workspaceProjectId: string, devProjectId: string, buildId: string) =>
  invokeCommand<BuildFeatureReviews>("development_lifecycle_build_reviews", { workspaceProjectId, devProjectId, buildId });
export const acceptLifecycleFeature = (workspaceProjectId: string, featureId: string, input: {
  operationId: string; expectedRevision: number; criteriaVersion: string; scopeVersion: string;
  codeSnapshot: string; results: LifecycleCriterionResult[];
  artifact?: Pick<ReviewRun, "buildLinkId" | "runId" | "digest">;
}) => invokeCommand<string>("development_lifecycle_accept", { workspaceProjectId, featureId, input });

export type LifecycleReleaseKind = "feature" | "bug" | "deliverable" | "build" | "item";
export interface ReleaseReview {
  reviewId: string; featureRevision: number; reviewedAt: string; reviewer: string; criteriaVersion: string;
  artifact: NonNullable<LifecycleQuality["history"][number]["artifact"]>;
  criteria: { criterion: string; assertionName: string; note: string }[];
}
export interface ReleaseApproval {
  confirmed: true;
  files: { name: string; bytes: number; sha256: string }[];
}
export interface LifecycleReleaseItem { kind: LifecycleReleaseKind; id: string; title: string; detail: string;
  requiresArtifact?: boolean; review?: ReleaseReview;
  trace: { kind: string; id: string; title: string; detail: string }[] }
export interface LifecycleRelease {
  id: string; version: string; targetDate: string | null; notes: string; knownIssues: string; revision: number;
  status: "draft" | "published" | "withdrawn"; items: LifecycleReleaseItem[];
  events: { kind: string; target: string; method: string; evidence: string; actor: string; at: string }[];
  retros: { problem: string; cause: string; action: string; issueId: string | null; planningProjectId: string | null; at: string }[];
}
export interface LifecycleReleases {
  releases: LifecycleRelease[]; deliverables: { id: string; title: string; detail: string }[];
  builds: { id: string; title: string; detail: string }[]; truncated: boolean; readOnly: boolean; nextBeforeId: string | null;
}
export type LifecycleReleaseAction =
  | { kind: "create"; operationId: string; version: string; targetDate: string | null; notes: string; knownIssues: string;
      items: { kind: LifecycleReleaseKind; id: string; reviewId?: string }[] }
  | { kind: "edit"; operationId: string; releaseId: string; expectedRevision: number; version: string;
      targetDate: string | null; notes: string; knownIssues: string; items: { kind: LifecycleReleaseKind; id: string; reviewId?: string }[] }
  | { kind: "publish" | "withdraw"; operationId: string; releaseId: string; expectedRevision: number;
      target: string; method: string; evidence: string; approval?: ReleaseApproval }
  | { kind: "feedback"; operationId: string; releaseId: string; expectedRevision: number; planningProjectId: string;
      problem: string; cause: string; action: string; issueKind: "bug" | "improvement" };
export const queryLifecycleReleases = (workspaceProjectId: string, options: { releaseId?: string; beforeId?: string } = {}) =>
  invokeCommand<LifecycleReleases>("development_lifecycle_releases", { workspaceProjectId, ...options });
export const writeLifecycleRelease = (workspaceProjectId: string, action: LifecycleReleaseAction) =>
  invokeCommand<string>("development_lifecycle_write_release", { workspaceProjectId, action });

/** 能力需求 → 研发需求反查（FLOW-03 扩展）：关系行自带需求标题/状态/计划与 revision。 */
export interface LifecycleCapabilityIssueLink {
  linkId: string; requirementId: string; capabilityName: string; requirementStatus: string; requirementRevision: number;
  issueId: string; issueKind: string; planningProjectId: string; title: string; status: string;
  issueRevision: number; relation: string; createdAt: string;
}
export const queryLifecycleCapabilityLinks = (workspaceProjectId: string, capabilityRequirementId: string, limit = 50) =>
  invokeCommand<{ links: LifecycleCapabilityIssueLink[]; truncated: boolean }>("development_lifecycle_capability_links", {
    request: { workspaceProjectId, capabilityRequirementId, limit },
  });

/** 能力缺口只读提示（FLOW-03 方案 D）：只列「必需且未就绪」，不生成工作项、不改能力状态。 */
export interface LifecycleCapabilityGap {
  requirementId: string; capabilityName: string; category: string; targetLevel: string; impact: string;
}
export const queryLifecycleCapabilityGaps = (workspaceProjectId: string, limit = 5) =>
  invokeCommand<{ gaps: LifecycleCapabilityGap[]; total: number; truncated: boolean }>(
    "development_lifecycle_capability_gaps",
    { request: { workspaceProjectId, limit } },
  );
