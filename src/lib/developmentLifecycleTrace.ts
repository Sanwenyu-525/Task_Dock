import { invokeCommand } from "./errors";
import type { EntityRef, LifecycleRequest, WorkItem } from "./developmentLifecycle";
import type { DuplicateCandidate, IssueInput } from "./collab";

export type LifecycleRelation = "implemented_by" | "affects" | "fixed_by" | "handled_by";
export interface LifecycleLink {
  id: string; workspaceProjectId: string; issue: EntityRef; target: EntityRef;
  relation: LifecycleRelation; createdBy: string; createdAt: string;
}
export interface LifecycleTraceEdge {
  id: string; from: EntityRef; to: EntityRef; relation: string;
  origin: "persisted" | "derived_path"; sourceRef: { domain: string; relationId: string } | null;
  via: EntityRef[]; writable: boolean;
}
export interface LifecycleGraph {
  workspaceProjectId: string; center: EntityRef; nodes: WorkItem[]; edges: LifecycleTraceEdge[];
  coverage: { state: string; loaded: number; total: number | null; truncated: boolean; observedAt: string };
}
export const queryLifecycleGraph = (request: LifecycleRequest & {
  center: EntityRef; depth?: number; maxNodes?: number; maxEdges?: number; includeDerived?: boolean;
}) => invokeCommand<LifecycleGraph>("development_lifecycle_graph", { request });
export const queryLifecycleLinks = (ref: EntityRef, limit = 100) =>
  invokeCommand<{ links: LifecycleLink[]; truncated: boolean }>("development_lifecycle_links", { request: { ref, limit } });
export const linkLifecycleObjects = (request: {
  workspaceProjectId: string; issueId: string; targetKind: "feature" | "task"; targetId: string;
  relation: LifecycleRelation; expectedIssueRevision: number; expectedTargetRevision: number | string; operationId: string;
}) => invokeCommand<{ link: LifecycleLink; replayed: boolean; changed: boolean }>("development_lifecycle_link", { request });
export const unlinkLifecycleObjects = (request: {
  workspaceProjectId: string; linkId: string; expectedIssueRevision: number; operationId: string;
}) => invokeCommand<{ link: LifecycleLink; replayed: boolean; changed: boolean }>("development_lifecycle_unlink", { request });
export const createLifecycleFeature = (request: {
  workspaceProjectId: string; issueId: string; planningProjectId: string; expectedIssueRevision: number; operationId: string;
  title: string; description?: string; acceptanceCriteria?: string; priority: "P0" | "P1" | "P2";
}) => invokeCommand<{ featureId: string; link: LifecycleLink; replayed: boolean }>("development_lifecycle_create_feature", { request });
export const writeLifecycleFeatureTask = (request: {
  workspaceProjectId: string; featureId: string; taskId: string; relation: "implements" | "tests" | "supports";
  expectedFeatureRevision: number; expectedTaskRevision: string; operationId: string; removeLinkId?: string | null;
}) => invokeCommand<string>("development_lifecycle_feature_task", { request });

export const LIFECYCLE_RELATION_LABELS: Record<string, string> = {
  implemented_by: "由功能实现", affects: "影响功能", fixed_by: "由任务修复", handled_by: "由任务处理",
  implements: "实现任务", tests: "测试任务", supports: "支持任务", issue_plan: "研发方案",
  plan_issue: "来源需求", plan_task: "拆解任务", task_plan: "来源方案", feature_task: "关联任务",
  task_feature: "关联功能", related: "相关", duplicate: "重复", blocks: "阻塞", caused_by: "由此引起",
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
