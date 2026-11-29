//! 工作流展示辅助：步骤参数摘要、状态样式 kind（纯函数，便于测试）。

import {
  WORKFLOW_RUN_STATUS_LABELS,
  type WorkflowActiveRun,
  type WorkflowRunDetail,
  type WorkflowRunStatus,
  type WorkflowStep,
  type WorkflowStepType,
} from "../../lib/bridge";

export { WORKFLOW_STEP_TYPE_LABELS, WORKFLOW_RUN_STATUS_LABELS, WORKFLOW_STEP_STATUS_LABELS } from "../../lib/bridge";

/** 步骤参数一行摘要（无目标详情时给出可读兜底文案）。 */
export function stepParamsSummary(
  step: Pick<WorkflowStep, "step_type" | "params">,
  targetName?: (id: string) => string | undefined,
): string {
  const p = step.params;
  switch (step.step_type) {
    case "open_app":
    case "open_url":
    case "open_path": {
      if (!p.target_id) return "（待选择目标）";
      const name = targetName?.(p.target_id);
      return name ?? `目标 ${p.target_id}`;
    }
    case "create_task": {
      const title = p.title?.trim() || "（未命名任务）";
      return p.remind_at ? `${title} · 提醒已设置` : title;
    }
    case "restore_workspace": {
      if (!p.snapshot_id) return "（待选择快照）";
      return `快照 ${p.snapshot_id}`;
    }
    case "enter_scene":
      // 运行视图未加载场景列表，直接展示 id；运行回执的 summary 带场景名。
      return p.scene_id ? `场景 ${p.scene_id}` : "（待选择场景）";
  }
}

/** 运行状态 → CSS kind（语义 Token 类名，颜色全部走 var(--status-*)）。 */
export function runStatusKind(status: WorkflowRunStatus): string {
  switch (status) {
    case "running":
      return "running";
    case "paused":
      return "waiting";
    case "completed":
      return "success";
    case "failed":
    case "interrupted":
      return "danger";
    case "cancelled":
      return "muted";
  }
}

/** 步骤类型是否依赖场景工作区。 */
export function isSceneDependent(t: WorkflowStepType): boolean {
  return t === "enter_scene";
}

/** 已处理步数：一律从运行详情回执派生（非 pending/running），不依赖 completed_steps 冗余字段。 */
export function derivedCompletedSteps(detail: Pick<WorkflowRunDetail, "steps">): number {
  return detail.steps.filter((s) => s.status !== "pending" && s.status !== "running").length;
}

export interface RunDisplayState {
  label: string;
  kind: string;
  failedSteps: number;
  completed: number;
}

/**
 * 运行展示态派生（2026-11-29，不改 DB 枚举）：
 * 暂停请求中 / 已暂停 / 继续请求中 / 取消中 / 完成但含失败步骤 全部由
 * activeRun 标志位与运行详情回执推导；事件到达后自然收敛到稳定态。
 */
export function deriveRunDisplay(
  detail: Pick<WorkflowRunDetail, "status" | "finished_at" | "steps">,
  active?: Pick<WorkflowActiveRun, "paused" | "cancel_requested"> | null,
): RunDisplayState {
  const failedSteps = detail.steps.filter((s) => s.status === "failed").length;
  const completed = derivedCompletedSteps(detail);
  if (!detail.finished_at) {
    if (active?.cancel_requested) {
      return { label: "取消中", kind: "running", failedSteps, completed };
    }
    if (detail.status === "paused") {
      return active?.paused === false
        ? { label: "继续请求中", kind: "running", failedSteps, completed }
        : { label: "已暂停", kind: "waiting", failedSteps, completed };
    }
    if (active?.paused) {
      return { label: "暂停请求中", kind: "running", failedSteps, completed };
    }
    return { label: "运行中", kind: "running", failedSteps, completed };
  }
  const base = WORKFLOW_RUN_STATUS_LABELS[detail.status];
  return {
    label:
      detail.status === "completed" && failedSteps > 0
        ? `${base}（含 ${failedSteps} 步失败）`
        : base,
    kind: runStatusKind(detail.status),
    failedSteps,
    completed,
  };
}

/** UTC ISO8601 → 本地可读时间（历史列表等前端本地化展示；非法输入原样透出）。 */
export function formatLocalTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
