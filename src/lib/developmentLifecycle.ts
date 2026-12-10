import { invokeCommand } from "./errors";
import type { DuplicateCandidate, Issue, IssueCreateResult, IssueInput, Plan, TaskDraft } from "./collab";

export type LifecyclePlanScope = "project" | "current" | "history";
export type LifecycleTypeFilter = "requirement" | "bug" | "feature" | "task" | "collab_plan";

export interface EntityRef {
  workspaceProjectId: string;
  kind: "issue" | "feature" | "task" | "collab_plan" | "visual";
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
  typeFilter?: LifecycleTypeFilter;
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

export interface LifecycleDetail {
  item: WorkItem;
  description: string;
  relations: { ref: EntityRef; title: string; relation: string }[];
  relationsTruncated: boolean;
  relationsUnavailable?: boolean;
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

export interface LifecycleIssuePreview {
  previewId: string;
  inputSummary: { kind: string; title: string; priority?: string | null };
  workspaceProjectId: string;
  planningProjectId: string;
  duplicateCandidates: Array<DuplicateCandidate & { revision: number; priority: string }>;
  previewedAt: string;
  truncated: boolean;
}

export const previewLifecycleIssue = (workspaceProjectId: string, planningProjectId: string, input: IssueInput) =>
  invokeCommand<LifecycleIssuePreview>("development_lifecycle_preview_issue", { workspaceProjectId, planningProjectId, input });

export const createLifecycleIssue = (
  workspaceProjectId: string,
  planningProjectId: string,
  input: IssueInput,
  confirmation: { clientRequestId: string; previewId: string; confirmed: true },
) => invokeCommand<IssueCreateResult>("development_lifecycle_create_issue", {
  workspaceProjectId, planningProjectId, input, ...confirmation,
});

export type LifecycleIssueAction =
  | { kind: "edit"; patch: Partial<Omit<IssueInput, "kind" | "clientRequestId">> }
  | { kind: "triage" | "start" }
  | { kind: "resolve"; resolution: string }
  | { kind: "close" | "reject" | "reopen"; reason: string }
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
