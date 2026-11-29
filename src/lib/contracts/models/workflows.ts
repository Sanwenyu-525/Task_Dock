//! 从 `models.ts` 拆出的一键工作流契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export type WorkflowStepType =
  | "open_app"
  | "open_url"
  | "open_path"
  | "create_task"
  | "enter_scene"
  | "restore_workspace";

export type WorkflowOnError = "stop" | "continue";

/** 运行步骤回执状态（pending → running → 终态；skipped = 步骤停用）。 */
export type WorkflowRunStepStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "skipped"
  | "failed"
  | "cancelled";

/** 运行稳定态。pausing/cancelling 过渡态只出现在事件流（activeRun 概览），不落库。 */
export type WorkflowRunStatus =
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface WorkflowStepParams {
  target_id?: string;
  title?: string;
  description?: string;
  priority?: number;
  remind_at?: string | null;
  advance_minutes?: number;
  snapshot_id?: string;
  scene_id?: string;
}

export interface WorkflowStep {
  id: string;
  workflow_id: string;
  step_type: WorkflowStepType;
  params: WorkflowStepParams;
  display_order: number;
  enabled: boolean;
  on_error: WorkflowOnError;
  created_at: string;
  updated_at: string;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  sort_order: number;
  step_count: number;
  created_at: string;
  updated_at: string;
  last_run_at: string | null;
}

export interface WorkflowStepInput {
  /** 前端生成的稳定 ID；新建步骤传空串由后端生成。 */
  id: string;
  step_type: WorkflowStepType;
  params: WorkflowStepParams;
  enabled: boolean;
  on_error: WorkflowOnError;
}

export interface WorkflowInput {
  name: string;
  description?: string;
  steps?: WorkflowStepInput[];
}

export interface WorkflowPatch {
  name?: string;
  description?: string;
  enabled?: boolean;
}

export interface WorkflowDetail extends Workflow {
  steps: WorkflowStep[];
}

export interface WorkflowRunStep {
  id: string;
  run_id: string;
  step_id: string;
  step_type: WorkflowStepType;
  display_order: number;
  status: WorkflowRunStepStatus;
  detail: string;
  result: string | null;
  started_at: string | null;
  finished_at: string | null;
  operation_id: string;
}

export interface WorkflowRun {
  id: string;
  workflow_id: string;
  workflow_name: string;
  status: WorkflowRunStatus;
  current_step_index: number;
  total_steps: number;
  completed_steps: number;
  started_at: string;
  finished_at: string | null;
  error: string | null;
}

export interface WorkflowRunDetail extends WorkflowRun {
  steps: WorkflowRunStep[];
}

export interface WorkflowRunPage {
  items: WorkflowRun[];
  total: number;
  limit: number;
  offset: number;
}

/** 当前活动运行概览（全局单槽；UI 据此显示「执行中」并启用暂停 / 取消）。 */
export interface WorkflowActiveRun {
  run_id: string;
  workflow_id: string;
  paused: boolean;
  cancel_requested: boolean;
}

export interface WorkflowLastRunSummary {
  run_id: string;
  status: WorkflowRunStatus;
  total_steps: number;
  completed_steps: number;
  error: string | null;
  started_at: string;
  started_at_local: string;
  finished_at: string | null;
}
