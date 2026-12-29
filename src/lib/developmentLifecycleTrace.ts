import { invokeCommand } from "./errors";
import type { EntityRef, LifecycleRequest, WorkItem } from "./developmentLifecycle";
import type { DuplicateCandidate, IssueInput } from "./collab";

export type LifecycleRelation = "implemented_by" | "affects" | "fixed_by" | "handled_by" | "tracked_by" | "sourced_from";
export interface LifecycleLink {
  id: string; workspaceProjectId: string; issue: EntityRef; target: EntityRef;
  relation: LifecycleRelation; createdBy: string; createdAt: string;
}

export function matchesScopedLifecycleRef(actual: EntityRef | null | undefined, expected: EntityRef): boolean {
  return actual?.workspaceProjectId === expected.workspaceProjectId
    && actual.kind === expected.kind && actual.id === expected.id
    && actual.planningProjectId === expected.planningProjectId;
}

/** Only navigate from a planning receipt when both endpoints match the confirmed request. */
export function checkedFeaturePlanningLink(link: LifecycleLink, source: EntityRef, expectedFeature: EntityRef): LifecycleLink {
  if (!link?.id || link.relation !== "implemented_by" || link.workspaceProjectId !== source.workspaceProjectId
    || source.kind !== "issue" || !source.id || !source.planningProjectId
    || expectedFeature.kind !== "feature" || !expectedFeature.id || !expectedFeature.planningProjectId
    || expectedFeature.workspaceProjectId !== source.workspaceProjectId
    || !matchesScopedLifecycleRef(link.issue, source) || !matchesScopedLifecycleRef(link.target, expectedFeature)) {
    throw new Error("无法核对保存回执中的来源需求和目标功能。请重试找回本次结果，或返回来源需求核对。");
  }
  return link;
}
export interface LifecycleTraceEdge {
  id: string; from: EntityRef; to: EntityRef; relation: string;
  origin: "persisted" | "derived_path" | "record_origin"; sourceRef: { domain: string; relationId: string } | null;
  via: EntityRef[]; writable: boolean;
}
export interface LifecycleGraphArtifact {
  kind: "review" | "release" | "collab" | "retro" | "build" | "acceptance" | "agent_operation";
  id: string; title: string; observedAt: string; sourceDomain: string; sourceContext: string;
}
export interface LifecycleGraph {
  artifacts?: LifecycleGraphArtifact[];
  workspaceProjectId: string; center: EntityRef; nodes: WorkItem[]; edges: LifecycleTraceEdge[];
  coverage: { state: string; loaded: number; total: number | null; truncated: boolean; observedAt: string };
}
export const queryLifecycleGraph = (request: LifecycleRequest & {
  center: EntityRef; depth?: number; maxNodes?: number; maxEdges?: number; includeDerived?: boolean; includeArtifacts?: boolean;
}) => invokeCommand<LifecycleGraph>("development_lifecycle_graph", { request });
export const queryLifecycleLinks = (ref: EntityRef, limit = 100) =>
  invokeCommand<{ links: LifecycleLink[]; truncated: boolean }>("development_lifecycle_links", { request: { ref, limit } });
export const linkLifecycleObjects = (request: {
  workspaceProjectId: string; issueId: string; targetKind: "feature" | "task" | "item" | "capability"; targetId: string;
  relation: LifecycleRelation; expectedIssueRevision: number; expectedTargetRevision: number | string; operationId: string;
}) => invokeCommand<{ link: LifecycleLink; replayed: boolean; changed: boolean }>("development_lifecycle_link", { request });
export const unlinkLifecycleObjects = (request: {
  workspaceProjectId: string; linkId: string; expectedIssueRevision: number; operationId: string;
}) => invokeCommand<{ link: LifecycleLink; replayed: boolean; changed: boolean }>("development_lifecycle_unlink", { request });

/** 事项侧反查：关系行自带需求标题/状态/revision，避免前端二次拼装。 */
export interface ItemIssueLink {
  linkId: string; issueId: string; issueKind: string; title: string; status: string;
  issueRevision: number; relation: LifecycleRelation; createdAt: string;
}
export const queryItemIssueLinks = (workspaceProjectId: string, itemId: string, limit = 50) =>
  invokeCommand<{ links: ItemIssueLink[]; truncated: boolean }>("development_lifecycle_item_links", {
    request: { workspaceProjectId, itemId, limit },
  });
export interface CreateFeatureRequest {
  workspaceProjectId: string; issueId: string; planningProjectId: string; expectedIssueRevision: number; operationId: string;
  title: string; description?: string; acceptanceCriteria?: string; priority: "P0" | "P1" | "P2";
}
export interface HistoricalCreateFeatureReceipt { featureId: string; linkId: string; }
export type CreateFeatureReceipt = { state: "notObserved" }
  | { state: "committed"; historicalReceipt: HistoricalCreateFeatureReceipt };
export const createLifecycleFeature = (request: CreateFeatureRequest) =>
  invokeCommand<{ featureId: string; link: LifecycleLink; replayed: boolean }>("development_lifecycle_create_feature", { request });
/** Read only the exact original operation, including archived roots. Absence is not a failed write. */
export const queryLifecycleFeatureCreationReceipt = (original: Readonly<CreateFeatureRequest>) =>
  invokeCommand<CreateFeatureReceipt>("development_lifecycle_create_feature_receipt", { original });
export const writeLifecycleFeatureTask = (request: {
  workspaceProjectId: string; featureId: string; taskId: string; relation: "implements" | "tests" | "supports";
  expectedFeatureRevision: number; expectedTaskRevision: string; operationId: string; removeLinkId?: string | null;
}) => invokeCommand<string>("development_lifecycle_feature_task", { request });

export const LIFECYCLE_RELATION_LABELS: Record<string, string> = {
  trace_record: "来源记录", implemented_by: "由功能实现", affects: "影响功能", fixed_by: "由任务修复", handled_by: "由任务处理",
  implements: "实现任务", tests: "测试任务", supports: "支持任务", issue_plan: "研发方案",
  plan_issue: "来源需求", plan_task: "拆解任务", task_plan: "来源方案", feature_task: "关联任务",
  task_feature: "关联功能", related: "相关", duplicate: "重复", blocks: "阻塞", caused_by: "由此引起",
  tracked_by: "跟进需求/Bug", "reverse:tracked_by": "跟进事项",
  "reverse:duplicate": "重复来源", "reverse:related": "相关", "reverse:blocks": "受其阻塞", "reverse:caused_by": "由此引起的工作项",
  sourced_from: "源自能力需求",
  "reverse:implemented_by": "来源需求", "reverse:affects": "受影响 Bug", "reverse:fixed_by": "修复的 Bug", "reverse:handled_by": "处理的需求",
};

export interface LifecycleImportPreview {
  workspaceProjectId: string; planningProjectId: string; source: string; previewHash: string; truncated: false;
  candidates: { index: number; originalText: string; input: IssueInput; duplicates: DuplicateCandidate[]; warnings: string[] }[];
}
export interface LifecycleImportResult {
  results: { index: number; status: "created" | "replayed" | "failed"; issueId: string | null;
    errorCode: string | null; message: string | null }[];
  created: number; replayed: number; failed: number;
}
export const previewLifecycleImport = (request: {
  workspaceProjectId: string; planningProjectId: string; source: string; text: string;
}) => invokeCommand<LifecycleImportPreview>("development_lifecycle_import_preview", { request });
export const commitLifecycleImport = (request: {
  workspaceProjectId: string; planningProjectId: string; source: string; text: string; previewHash: string;
  selectedIndexes: number[]; confirmed: true; operationId: string;
}) => invokeCommand<LifecycleImportResult>("development_lifecycle_import_commit", { request });
