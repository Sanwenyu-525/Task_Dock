import { invokeCommand } from "./errors";

interface TaskScope {
  workspaceProjectId: string;
  taskId: string;
}

export interface TaskExecutionQuery extends TaskScope {
  offset?: number;
  handoffId?: string;
  reportOffset?: number;
}

export interface ExecutionTarget {
  rowId: string;
  agentId: string;
  displayName: string;
}

// Handoff and report contents use the existing Agent Access wire format.
export interface TaskHandoff {
  id: string;
  task_id: string;
  project_id: string;
  revision: number;
  from_agent_id: string;
  to_agent_id: string;
  status: "pending" | "accepted" | "rejected" | "cancelled" | "completed";
  summary: string;
  next_steps: string[];
  pending_items: string[];
  completed_items: string[];
  risks: string[];
  files_changed: string[];
  created_at: string;
  updated_at: string;
  accepted_at: string | null;
  rejection_reason: string;
  claimActor: "local" | "agent" | null;
  targetAvailable: boolean;
}

export type ExecutionResult = "partial" | "blocked" | "failed" | "completed";

export interface TaskWorkReport {
  id: string;
  gitReviewCount?: number | null;
  authorKind: "local" | "agent" | null;
  project_id: string;
  handoff_id: string;
  task_id: string | null;
  agent_id: string;
  summary: string;
  result: ExecutionResult;
  completed_items: string[];
  pending_items: string[];
  files_changed: string[];
  risks: string[];
  evidence: unknown[];
  source: string;
  created_at: string;
}

export interface TaskExecutionPage extends TaskScope {
  taskTitle: string;
  gitReviewCount?: number | null;
  taskStatus: string;
  taskRevision: string;
  readOnly: boolean;
  canAssign: boolean;
  agents: ExecutionTarget[];
  activeCount: number;
  claimedHandoffId: string | null;
  handoffs: TaskHandoff[];
  total: number;
  offset: number;
  selectedHandoffId: string | null;
  reports: TaskWorkReport[];
  reportTotal: number;
  reportOffset: number;
}

type HandoffVersion = { handoffId: string; baseRevision: number };
export type TaskExecutionAction =
  | { kind: "assign"; agentRowId: string; summary: string; nextSteps: string[] }
  | (HandoffVersion & { kind: "accept" | "cancel" | "complete" })
  | (HandoffVersion & { kind: "report"; result: ExecutionResult; summary: string; pendingItems: string[];
      completedItems: string[]; risks: string[]; filesChanged: string[] });

export interface TaskExecutionWrite extends TaskScope {
  expectedTaskRevision: string;
  operationId: string;
  action: TaskExecutionAction;
}

export interface TaskExecutionReceipt extends TaskScope {
  handoffId: string;
  reportId: string | null;
  replayed: boolean;
}

export const queryTaskExecution = (request: TaskExecutionQuery) =>
  invokeCommand<TaskExecutionPage>("development_lifecycle_task_execution", { request });

export const writeTaskExecution = (request: TaskExecutionWrite) =>
  invokeCommand<TaskExecutionReceipt>("development_lifecycle_write_task_execution", { request });

/** Historical local UI receipt only. NotObserved never proves non-commit. */
export interface HistoricalTaskExecutionReceipt extends TaskScope {
  operationId: string;
  handoffId: string;
  reportId: string | null;
}
export type TaskExecutionReceiptObservation = { state: "notObserved" }
  | { state: "committed"; historicalReceipt: HistoricalTaskExecutionReceipt };
export const readTaskExecutionReceipt = (original: TaskExecutionWrite) =>
  invokeCommand<TaskExecutionReceiptObservation>("development_lifecycle_task_execution_receipt", { original });
