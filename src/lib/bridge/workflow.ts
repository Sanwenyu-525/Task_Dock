//! workflow 域的 IPC 封装：工作流定义与运行。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { WorkflowStepType, WorkflowRunStepStatus, WorkflowRunStatus, Workflow, WorkflowStepInput, WorkflowInput, WorkflowPatch, WorkflowDetail, WorkflowRunDetail, WorkflowRunPage, WorkflowActiveRun, WorkflowLastRunSummary } from "../contracts/models";
export const workflowList = () => invoke<Workflow[]>("workflow_list");

export const workflowGet = (id: string) => invoke<WorkflowDetail>("workflow_get", { id });

export const workflowCreate = (input: WorkflowInput) =>
  invoke<WorkflowDetail>("workflow_create", { input });

export const workflowUpdate = (id: string, patch: WorkflowPatch) =>
  invoke<WorkflowDetail>("workflow_update", { id, patch });

export const workflowDelete = (id: string) => invoke<void>("workflow_delete", { id });

export const workflowDuplicate = (id: string) =>
  invoke<WorkflowDetail>("workflow_duplicate", { id });

export const workflowReorder = (orderedIds: string[]) =>
  invoke<void>("workflow_reorder", { orderedIds });

/** 整表替换步骤编排（原子事务；增删改排序共用）。 */
export const workflowReplaceSteps = (id: string, steps: WorkflowStepInput[]) =>
  invoke<WorkflowDetail>("workflow_replace_steps", { id, steps });

/** 编辑保存：名称 / 描述 / 步骤在单事务内写入，避免半保存。 */
export const workflowSave = (
  id: string,
  name: string,
  description: string,
  steps: WorkflowStepInput[],
) => invoke<WorkflowDetail>("workflow_save", { id, name, description, steps });

export const workflowRun = (id: string) => invoke<WorkflowRunDetail>("workflow_run", { id });

export const workflowPause = (id: string) => invoke<WorkflowRunDetail>("workflow_pause", { id });

export const workflowResume = (id: string) => invoke<WorkflowRunDetail>("workflow_resume", { id });

export const workflowCancel = (id: string) => invoke<WorkflowRunDetail>("workflow_cancel", { id });

export const workflowActive = () => invoke<WorkflowActiveRun | null>("workflow_active");

export const workflowRunDetail = (runId: string) =>
  invoke<WorkflowRunDetail>("workflow_run_detail", { runId });

export const workflowLastRun = (id: string) =>
  invoke<WorkflowRunDetail | null>("workflow_last_run", { id });

export const workflowLastRunSummary = (id: string) =>
  invoke<WorkflowLastRunSummary | null>("workflow_last_run_summary", { id });

export const workflowListRuns = (id: string, limit?: number, offset?: number) =>
  invoke<WorkflowRunPage>("workflow_list_runs", { id, limit: limit ?? 20, offset: offset ?? 0 });

/** 运行进度推送：payload 为完整运行详情（运行头 + 全部步骤回执）。 */
export const onWorkflowRunProgress = (cb: (payload: WorkflowRunDetail) => void): Promise<UnlistenFn> =>
  listen<WorkflowRunDetail>("workflow-run-progress", (e) => cb(e.payload));

/** 步骤类型的中文标签（与后端 StepType::label 对齐）。 */
export const WORKFLOW_STEP_TYPE_LABELS: Record<WorkflowStepType, string> = {
  open_app: "打开应用 / 激活窗口",
  open_url: "打开网页",
  open_path: "打开文件或目录",
  create_task: "创建任务",
  enter_scene: "进入场景",
  restore_workspace: "恢复工作现场",
};

/** 运行状态的中文标签。 */
export const WORKFLOW_RUN_STATUS_LABELS: Record<WorkflowRunStatus, string> = {
  running: "执行中",
  paused: "已暂停",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "已中断",
};

/** 步骤回执状态的中文标签。 */
export const WORKFLOW_STEP_STATUS_LABELS: Record<WorkflowRunStepStatus, string> = {
  pending: "待执行",
  running: "执行中",
  succeeded: "成功",
  skipped: "已跳过",
  failed: "失败",
  cancelled: "已取消",
};
