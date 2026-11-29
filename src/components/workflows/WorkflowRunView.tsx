//! 工作流运行详情（主内容区页内视图，不再使用 Dialog）。
//!
//! 进度来自 store（面板订阅 `workflow-run-progress` 事件推送后写入）；本视图不重复订阅。
//! 返回列表只离开视图、不取消后台执行；同一工作流/任一同刻运行由 store 与后端双重约束。

import { useState } from "react";
import { ArrowLeft, Loader2, Pause, Play, Square } from "lucide-react";
import {
  WORKFLOW_STEP_STATUS_LABELS,
  WORKFLOW_STEP_TYPE_LABELS,
  deriveRunDisplay,
  stepParamsSummary,
} from "./display";
import {
  parseSceneReceipt,
  sceneItemStatusLabel,
  sceneItemStatusKind,
} from "./receipt";
import type { WorkflowDetail, WorkflowRunStep, WorkflowRunStepStatus } from "../../lib/bridge";
import { useWorkflowsStore, errText } from "../../store/useWorkflowsStore";

const STEP_STATUS_KIND: Record<WorkflowRunStepStatus, string> = {
  pending: "muted",
  running: "running",
  succeeded: "success",
  skipped: "muted",
  failed: "danger",
  cancelled: "muted",
};

/** enter_scene 步骤的逐项回执清单；无 items（旧记录/未执行）返回 null 退回 detail 文案。 */
export function SceneReceiptList({ step }: { step: WorkflowRunStep }) {
  const receipt = parseSceneReceipt(step.result);
  if (!receipt || receipt.items.length === 0) return null;
  return (
    <ul className="wf-scene-items" aria-label="场景条目逐项结果">
      {receipt.items.map((item) => {
        const kind = sceneItemStatusKind(item.status);
        return (
          <li key={`${item.index}-${item.kind}`} className={`wf-scene-item kind-${kind}`}>
            <span className="wf-scene-item-head">
              <span className="wf-scene-item-label">{item.label}</span>
              <span className={`wf-scene-item-status kind-${kind}`}>
                {sceneItemStatusLabel(item.status)}
              </span>
            </span>
            {item.detail ? <span className="wf-scene-item-detail">{item.detail}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

export default function WorkflowRunView({
  workflow,
  runId,
  onStarted,
  onBack,
}: {
  workflow: WorkflowDetail;
  /** 已跟踪的运行 ID；null = 尚未启动 */
  runId: string | null;
  onStarted: (runId: string) => void;
  onBack: () => void;
}) {
  const activeRun = useWorkflowsStore((s) => s.activeRun);
  const activeRunDetail = useWorkflowsStore((s) => s.activeRunDetail);
  const runWorkflow = useWorkflowsStore((s) => s.runWorkflow);
  const pauseWorkflow = useWorkflowsStore((s) => s.pauseWorkflow);
  const resumeWorkflow = useWorkflowsStore((s) => s.resumeWorkflow);
  const cancelWorkflow = useWorkflowsStore((s) => s.cancelWorkflow);

  const [startError, setStartError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);

  const detail =
    activeRunDetail &&
    activeRunDetail.workflow_id === workflow.id &&
    (activeRunDetail.id === runId || activeRun?.run_id === runId)
      ? activeRunDetail
      : null;
  const running = Boolean(detail && detail.finished_at === null);
  const paused = Boolean(activeRun?.run_id === runId && activeRun?.paused);
  const finished = Boolean(detail && detail.finished_at !== null);
  const conflict = Boolean(activeRun && activeRun.run_id !== runId);

  const enabledSteps = workflow.steps.filter((s) => s.enabled);
  const total = detail?.total_steps ?? enabledSteps.length;
  // 展示一律从回执派生（暂停请求中 / 继续请求中 / 取消中 / 完成含失败步骤），不用冗余计数。
  const display = detail
    ? deriveRunDisplay(detail, activeRun?.run_id === runId ? activeRun : null)
    : null;
  const completed = display?.completed ?? 0;

  const start = async () => {
    if (busy || running || conflict) return;
    setBusy(true);
    setStartError(null);
    setControlError(null);
    try {
      const started = await runWorkflow(workflow.id);
      onStarted(started.id);
    } catch (e) {
      setStartError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const guard = (fn: () => Promise<void>) => () => {
    setControlError(null);
    fn().catch((e) => setControlError(errText(e)));
  };

  return (
    <div className="wf-subpage" role="region" aria-label={`运行：${workflow.name}`}>
      <header className="wf-subpage-head">
        <button type="button" className="btn sm" onClick={onBack} aria-label="返回工作流列表">
          <ArrowLeft size={13} aria-hidden="true" /> 返回列表
        </button>
        <h2 className="wf-subpage-title">运行：{workflow.name}</h2>
        {running ? <span className="wf-subpage-note">返回列表后仍在后台执行</span> : null}
      </header>

      {!detail ? (
        <div className="wf-run-confirm">
          <p className="wf-run-note">
            将按顺序执行 {enabledSteps.length} 个启用步骤。运行中的单个步骤不可中断；
            已启动的应用与已创建的任务不会因取消或失败而自动撤销。
          </p>
          {conflict ? (
            <p className="wf-error-text" role="alert">
              已有其他工作流正在执行，同一时刻只能运行一个工作流。
            </p>
          ) : null}
          {startError ? (
            <p className="wf-error-text" role="alert">
              {startError}
            </p>
          ) : null}
          <div className="wf-run-output">
            <ol className="wf-steps" aria-label="将要执行的步骤">
              {workflow.steps.map((s, i) => (
                <li key={s.id} className={`wf-step ${s.enabled ? "" : "is-disabled"}`}>
                  <div className="wf-step-row">
                    <span className="wf-step-index">{i + 1}</span>
                    <span className="wf-step-main">
                      <span className="wf-step-type">{WORKFLOW_STEP_TYPE_LABELS[s.step_type]}</span>
                      <span className="wf-step-summary">{stepParamsSummary(s)}</span>
                    </span>
                    {!s.enabled ? <span className="wf-step-status kind-muted">已停用</span> : null}
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <div className="wf-run-actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => void start()}
              disabled={busy || conflict || enabledSteps.length === 0}
              data-autofocus
            >
              {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : null}
              <Play size={13} aria-hidden="true" /> 运行
            </button>
          </div>
        </div>
      ) : (
        <div className="wf-run-progress" aria-live="polite">
          <div className="wf-run-meta">
            <span className={`wf-run-state kind-${display?.kind ?? detail.status}`}>
              {display?.kind === "running" ? <Loader2 size={13} className="spin" aria-hidden="true" /> : null}
              {display?.label ?? detail.status}
            </span>
            <span className="wf-run-count">
              {completed}/{total} 步
            </span>
          </div>
          {detail.error ? (
            <p className="wf-error-text" role="alert">
              {detail.error}
            </p>
          ) : null}
          {controlError ? (
            <p className="wf-error-text" role="alert">
              {controlError}
            </p>
          ) : null}
          <div className="wf-run-output">
            <ol className="wf-steps" aria-label="执行结果">
              {detail.steps.map((rs, i) => (
                <li key={rs.id} className={`wf-step kind-${STEP_STATUS_KIND[rs.status]}`}>
                  <div className="wf-step-row">
                    <span className="wf-step-index">{i + 1}</span>
                    <span className="wf-step-main">
                      <span className="wf-step-type">{WORKFLOW_STEP_TYPE_LABELS[rs.step_type]}</span>
                      <span className="wf-step-summary">
                        {rs.detail ||
                          (rs.status === "running" ? "执行中…" : rs.status === "pending" ? "待执行" : "")}
                      </span>
                    </span>
                    <span className={`wf-step-status kind-${STEP_STATUS_KIND[rs.status]}`}>
                      {WORKFLOW_STEP_STATUS_LABELS[rs.status]}
                    </span>
                  </div>
                  {rs.step_type === "enter_scene" ? <SceneReceiptList step={rs} /> : null}
                </li>
              ))}
            </ol>
          </div>
          <div className="wf-run-actions">
            {running ? (
              <>
                {paused ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={guard(() => resumeWorkflow(workflow.id))}
                  >
                    <Play size={13} aria-hidden="true" /> 继续
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    onClick={guard(() => pauseWorkflow(workflow.id))}
                    data-tip="当前步骤完成后暂停（运行中的步骤不可中断）"
                  >
                    <Pause size={13} aria-hidden="true" /> 暂停
                  </button>
                )}
                <button
                  type="button"
                  className="btn danger"
                  onClick={guard(() => cancelWorkflow(workflow.id))}
                  data-tip="不再开始后续步骤；已启动的动作不会撤销"
                >
                  <Square size={12} aria-hidden="true" /> 取消运行
                </button>
              </>
            ) : finished ? (
              <button
                type="button"
                className="btn"
                onClick={onBack}
                data-autofocus
              >
                返回列表
              </button>
            ) : null}
          </div>
          {finished ? <p className="wf-hint-text">运行已结束；详情保留在「历史」中。</p> : null}
        </div>
      )}
    </div>
  );
}
