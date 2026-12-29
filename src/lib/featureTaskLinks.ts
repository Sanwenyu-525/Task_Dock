//! v124 wire DTOs: Tauri input names are camelCase; Rust results are plain serde snake_case.
import { invokeCommand } from "./errors";

export const featureTaskRelations = [
  { value: "implements", label: "实现任务" },
  { value: "tests", label: "测试任务" },
  { value: "supports", label: "支持任务" },
] as const;

export type FeatureTaskRelation = (typeof featureTaskRelations)[number]["value"];

interface FeatureTaskLinkIdentity {
  id: string;
  workspace_project_id: string;
  feature_id: string;
  task_id: string;
  relation: FeatureTaskRelation;
  created_by: string;
  created_at: string;
}

export interface FeatureTaskLink extends FeatureTaskLinkIdentity {
  task_title: string;
  task_status: string;
  task_priority: number;
  task_due_at: string | null;
}

export interface TaskFeatureLink extends FeatureTaskLinkIdentity {
  feature_title: string;
  feature_status: string;
  feature_priority: string;
  feature_target_date: string | null;
  /** Planning plan identity, NOT the workspace root. */
  project_id: string;
  project_name: string;
}

export interface FeatureTaskWrite {
  workspaceProjectId: string;
  featureId: string;
  taskId: string;
  relation: FeatureTaskRelation;
}

export interface CreateFeatureTaskRequest extends Omit<FeatureTaskWrite, "taskId"> {
  planningProjectId: string;
  expectedFeatureRevision: number;
  operationId: string;
  title: string;
  description: string;
  priority: number;
}

export interface CreatedFeatureTask {
  taskId: string;
  linkId: string;
  replayed: boolean;
}

export const createFeatureTask = (request: CreateFeatureTaskRequest) =>
  invokeCommand<CreatedFeatureTask>("development_lifecycle_create_feature_task", { request });
export type FeatureTaskCreationReceipt = { state: "notObserved" }
  | { state: "committed"; historicalReceipt: { taskId: string; linkId: string } };
export const queryFeatureTaskCreationReceipt = (original: Readonly<CreateFeatureTaskRequest>) =>
  invokeCommand<FeatureTaskCreationReceipt>("development_lifecycle_create_feature_task_receipt", { original });


export const addFeatureTaskLink = (input: FeatureTaskWrite & { createdBy?: string }) =>
  invokeCommand<FeatureTaskLink>("planning_add_feature_task_link", { ...input });

export const removeFeatureTaskLink = (input: FeatureTaskWrite) =>
  invokeCommand<void>("planning_remove_feature_task_link", { ...input });

export const listFeatureTaskLinks = (workspaceProjectId: string, featureId: string) =>
  invokeCommand<FeatureTaskLink[]>("planning_list_feature_task_links", { workspaceProjectId, featureId });

export const listTaskFeatureLinks = (workspaceProjectId: string, taskId: string) =>
  invokeCommand<TaskFeatureLink[]>("planning_list_task_feature_links", { workspaceProjectId, taskId });

export function relationLabel(relation: FeatureTaskRelation): string {
  return featureTaskRelations.find((entry) => entry.value === relation)?.label ?? relation;
}

