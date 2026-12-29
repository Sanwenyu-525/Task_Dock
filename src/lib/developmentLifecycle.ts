import { invokeCommand } from "./errors";
import type { Task, TaskContext } from "./bridge";
import type { Issue, IssueCreateResult, IssueInput, Plan, TaskDraft } from "./collab";

export type LifecyclePlanScope = "project" | "current" | "history";
export type LifecycleTypeFilter = "requirement" | "bug" | "feature" | "task" | "collab_plan";

export interface EntityRef {
  workspaceProjectId: string;
  /**
   * `item` = 开发事项（workspace_items）：只作跟进容器，不属于任何计划，`planningProjectId` 恒为 null。
   * `capability` = 能力需求（project_capability_requirements）：只作研发需求来源，不属于任何计划。
   */
  kind: "issue" | "feature" | "task" | "collab_plan" | "visual" | "trace_artifact" | "item" | "capability";
  id: string;
  planningProjectId: string | null;
}

export interface LifecyclePlan {
  id: string;
  title: string;
  archived: boolean;
  active: boolean;
}

export interface WorkItem {
  ref: EntityRef;
  displayKind: string;
  title: string;
  nativeStatus: { namespace: string; value: string; label: string };
  priority: { namespace: string; raw: string | number; label: string } | null;
  nativeRevision: number | string | null;
  dueAt: string | null;
  archived: boolean;
  actions: { id: string; enabled: boolean; reasonCode?: string }[];
  source: { domain: string; observedAt: string };
  assignee: string | null;
  updatedAt: string;
  planningProjectTitle: string | null;
  requirementTrace?: RequirementTrace | null;
}

export interface RequirementTraceTarget {
  ref: EntityRef;
  title: string;
  status: string;
}

export interface RequirementTrace {
  features: (RequirementTraceTarget & { bugs: RequirementTraceTarget[] })[];
  truncated: boolean;
}

export interface LifecycleRequest {
  workspaceProjectId: string;
  planScope?: LifecyclePlanScope;
  planningProjectId?: string;
  query?: string;
  typeFilter?: LifecycleTypeFilter | "triage";
  statusFilter?: string;
  priorityFilter?: string;
  limit?: number;
  cursor?: string;
}

export interface LifecyclePage {
  workspaceProjectId: string;
  plans: LifecyclePlan[];
  items: WorkItem[];
  coverage: {
    state: "complete" | "partial" | "error";
    loaded: number;
    total: number | null;
    truncated: boolean;
    observedAt: string;
    errorCode?: string;
  };
  counts: { kind: string; total: number | null }[];
  nextCursor: string | null;
  readOnly: boolean;
  unavailableSources?: { kind: string; domain: string; errorCode: string; message: string }[];
}

export type LifecycleItemFields =
  | { kind: "feature"; acceptanceCriteria: string; milestoneId: string | null; milestones: { id: string; title: string; kind: string }[] }
  | { kind: "task"; task: Task; writableSource: boolean; projectAgentCount?: number };

export type LifecycleItemWrite =
  | { kind: "feature"; patch: { title?: string; description?: string; acceptance_criteria?: string; priority?: string;
      target_date?: string | null; milestone_id?: string | null; status?: string } }
  | { kind: "task"; patch: { title?: string; description?: string; priority?: number; due_at?: string | null } }
  | { kind: "taskStatus"; status: "pending" | "completed" };

export const writeLifecycleItem = (target: EntityRef, expectedRevision: number | string, action: LifecycleItemWrite) =>
  invokeCommand<void>("development_lifecycle_write_item", { target, expectedRevision, action });

export interface LifecycleDetail {
  fields?: LifecycleItemFields;
  item: WorkItem;
  description: string;
  relations: { ref: EntityRef; title: string; relation: string }[];
  relationsTruncated: boolean;
  relationsUnavailable?: boolean;
  triageContext?: { impact: string; acceptance: string };
  triageHistory?: {
    state: "ready" | "unavailable";
    entries: {
      id: string;
      action: "triage" | "reject" | "duplicate" | "reopen";
      reason: string;
      actor: string;
      createdAt: string;
      priority?: string;
      impact?: string;
    }[];
    truncated: boolean;
  };
  origin?: { kind: "import"; source: string; line: number; originalText: string }
    | { kind: "release"; releaseId: string; version: string; problem: string; cause: string; action: string } | null;
}

export function lifecycleRefKey(ref: EntityRef): string {
  return JSON.stringify([ref.workspaceProjectId, ref.kind, ref.id]);
}

export const queryLifecycleItems = (request: LifecycleRequest) =>
  invokeCommand<LifecyclePage>("development_lifecycle_items", { request });

export const queryLifecycleObject = (ref: EntityRef) =>
  invokeCommand<LifecycleDetail>("development_lifecycle_object", { request: { ref } });

export interface LifecycleTaskSource {
  scope: EntityRef;
  task: Task;
  agents: Pick<TaskContext["agents"][number], "source_id" | "source_name" | "session_external_id" | "title" | "last_seen_at">[];
}

export const queryLifecycleTaskSource = (target: EntityRef) =>
  invokeCommand<LifecycleTaskSource>("task_context", { taskId: target.id, lifecycleRef: target });

export type LifecycleIssueInput = IssueInput & { clientRequestId: string };

export interface LifecycleIssuePreview {
  workspaceProjectId: string;
  planningProjectId: string;
  inputDigest: string;
  candidateDigest: string;
  previewToken: string;
  previewedAt: string;
  expiresAt: string;
  candidates: {
    id: string; revision: number; title: string; kind: string; status: string;
    priority: string; score: number; reason: string;
  }[];
  scope: {
    samePlanningProject: true; kind: string; includeArchived: false;
    total: number; scanned: number; scanLimit: number; candidateLimit: number; truncated: boolean;
  };
}

export const previewLifecycleIssue = (workspaceProjectId: string, planningProjectId: string, input: LifecycleIssueInput) =>
  invokeCommand<LifecycleIssuePreview>("development_lifecycle_preview_issue", { workspaceProjectId, planningProjectId, input });

export const createLifecycleIssue = (workspaceProjectId: string, planningProjectId: string, input: LifecycleIssueInput,
  confirmation: { previewToken: string; confirmed: true }) =>
  invokeCommand<IssueCreateResult>("development_lifecycle_create_issue", { workspaceProjectId, planningProjectId, input, confirmation });

/** 能力需求 → 研发需求（FLOW-03）：预览查重与创建均绑定能力需求来源；创建在事务内同时写入来源关联。 */
export const previewCapabilityIssue = (workspaceProjectId: string, requirementId: string, planningProjectId: string, input: LifecycleIssueInput) =>
  invokeCommand<LifecycleIssuePreview>("development_lifecycle_capability_issue_preview", { workspaceProjectId, requirementId, planningProjectId, input });

export const createCapabilityIssue = (workspaceProjectId: string, requirementId: string, planningProjectId: string, input: LifecycleIssueInput,
  confirmation: { previewToken: string; confirmed: true }) =>
  invokeCommand<IssueCreateResult>("development_lifecycle_capability_issue_create", { workspaceProjectId, requirementId, planningProjectId, input, confirmation });

export interface RequirementCloseReport {
  issueId: string; revision: number; version: string; blocked: boolean;
  features: { id: string; title: string; completed: boolean; pendingBugs: number; reviewId: string | null; problems: string[] }[];
}
export const checkRequirementClose = (ref: EntityRef, expectedRevision: number) =>
  invokeCommand<RequirementCloseReport>("development_requirement_close_check", {
    workspaceProjectId: ref.workspaceProjectId, planId: ref.planningProjectId, issueId: ref.id, expectedRevision,
  });

export type LifecycleIssueAction =
  | { kind: "edit"; patch: Partial<Omit<IssueInput, "kind" | "clientRequestId">> & { changeReason?: string } }
  | { kind: "triage" | "start" }
  | { kind: "recordTriage"; priority: "P0" | "P1" | "P2" | "P3"; impact: string; reason: string }
  | { kind: "resolve"; resolution: string }
  | { kind: "close" | "reject" | "reopen"; reason: string }
  | { kind: "closeException"; reason: string; confirmed: true; gateVersion: string }
  | { kind: "duplicate"; target: EntityRef; expectedTargetRevision: number; reason: string }
  | { kind: "attachEvidence"; title: string; evidenceText: string }
  | { kind: "verify"; evidenceId: string };

export const writeLifecycleIssue = (ref: EntityRef, expectedRevision: number, action: LifecycleIssueAction) =>
  invokeCommand<Issue>("development_lifecycle_write_issue", { target: ref, expectedRevision, action });

export type LifecyclePlanAction =
  | { kind: "edit"; patch: { title?: string; summary?: string; solutionMd?: string; breakdown?: TaskDraft[] } }
  | { kind: "submit" | "createTasks" }
  | { kind: "review"; decision: "approve" | "request_changes"; note: string };

export const writeLifecyclePlan = (ref: EntityRef, expectedRevision: number, action: LifecyclePlanAction) =>
  invokeCommand<Plan>("development_lifecycle_write_plan", { target: ref, expectedRevision, action });
export const createLifecyclePlan = (target: EntityRef, expectedRevision: number) =>
  invokeCommand<Plan>("development_lifecycle_create_plan", { target, expectedRevision });
