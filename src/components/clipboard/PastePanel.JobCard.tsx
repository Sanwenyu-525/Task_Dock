//! 逐项粘贴面板的任务状态卡片：进度条、暂停/不确定/持久化失败提示、逐项状态 chip、
//! 不确定项处置、取消与继续入口。
//! 从 PastePanel.tsx 拆出，只展示任务快照并回传操作意图；事件归属判定、写入编排、
//! 状态拉取与回滚由主面板负责，本组件不自行发起 IPC。

import { Check, Play, RefreshCw, StopCircle } from "lucide-react";
import type { JobState } from "./PastePanel.helpers";
import {
  ITEM_CHIP_LABELS,
  ITEM_STATE_LABELS,
  PAUSE_REASONS,
  STATUS_LABELS,
  type BusyKind,
} from "./PastePanel.helpers";

export interface PastePanelJobCardProps {
  /** 当前主任务的展示快照 */
  job: JobState;
  /** 逐项状态 chip 的展示顺序（历史任务按数据库 position 重建） */
  orderIds: string[];
  /** 顺序来源：history = 数据库持久化行；current = 当前页面选择兜底 */
  orderSource: "current" | "history";
  /** 分组逐项顺序读取失败信息：非关键，允许降级但不冒充「没有条目」 */
  orderError: string | null;
  /** 任务是否在跑 */
  running: boolean;
  busy: BusyKind;
  /** 是否已选中目标窗口：继续粘贴必须先有选择 */
  hasSelected: boolean;
  /** 取消任务 */
  onCancel: (job: JobState) => void;
  /** 继续剩余项 */
  onResume: () => void;
  /** 处置结果不确定项：明确选择「已收到」或「没收到，重发」 */
  onResolveUncertain: (
    jobId: string,
    itemId: string,
    action: "received" | "resend",
  ) => void;
}

export default function PastePanelJobCard({
  job,
  orderIds,
  orderSource,
  orderError,
  running,
  busy,
  hasSelected,
  onCancel,
  onResume,
  onResolveUncertain,
}: PastePanelJobCardProps) {
  const progress = job.total > 0 ? Math.round((job.sent / job.total) * 100) : 0;

  return (
    <div className="clip-paste-job">
      <div className="clip-paste-job-head">
        <span className={`clip-paste-status status-${job.status}`}>
          {STATUS_LABELS[job.status] ?? job.status}
        </span>
        <span>
          已发送 {job.sent}/{job.total} 项
          {job.itemState ? ` · 当前：${ITEM_STATE_LABELS[job.itemState] ?? job.itemState}` : ""}
          {job.pending > 0 ? ` · 剩余 ${job.pending} 项` : ""}
        </span>
      </div>
      <div
        className="clip-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={job.total}
        aria-valuenow={job.sent}
      >
        <div style={{ width: `${progress}%` }} />
      </div>
      {(job.pauseReason || job.status === "paused") && (
        <div className="clip-paste-message" role="status">
          {PAUSE_REASONS[job.pauseReason ?? ""] ??
            "粘贴已暂停：目标窗口不在前台，剩余条目已保留"}
          {job.pending > 0 ? `（剩余 ${job.pending} 项，继续时会重新确认目标窗口）` : ""}
        </div>
      )}
      {job.uncertain && job.uncertain > 0 ? (
        <div className="clip-paste-message" role="status">
          {job.uncertain} 项结果不确定（按键可能已发出）。为避免重复粘贴不会自动重发，
          请先确认目标应用里是否已收到，再手动重新选择这些条目。
        </div>
      ) : null}
      {job.status === "finish_persist_failed" && (
        <div className="clip-paste-message" role="status">
          结果尚未可靠保存：收尾状态写入失败，重启后可能被识别为中断。条目与不确定项仍保留，
          请确认目标窗口后继续处置，不要把它当作已完成。
        </div>
      )}
      {job.message && job.status !== "finish_persist_failed" && (
        <div className="clip-paste-message">{job.message}</div>
      )}
      {orderError && (
        <div className="clip-hint">
          逐项顺序读取失败，仍会按后端顺序粘贴，但暂时看不到逐项状态：{orderError}
        </div>
      )}
      {orderSource === "current" && (
        <div className="clip-hint">顺序来自当前所选条目；恢复历史任务后将按数据库原始顺序展示。</div>
      )}
      {/* 秒完成任务可能只拿到聚合状态；没有逐项事件时不展示全“待处理”的误导 chip。 */}
      {orderIds.length > 0 &&
        !(job.status !== "running" && Object.keys(job.itemStates).length === 0) && (
          <div className="clip-paste-items" role="list" aria-label="逐项粘贴状态">
            {orderIds.map((id, i) => {
              const st = job.itemStates[id] ?? "pending";
              return (
                <span key={id} role="listitem" className={`clip-paste-item st-${st}`}>
                  <span className="clip-paste-item-idx">{i + 1}</span>
                  {ITEM_CHIP_LABELS[st] ?? st}
                </span>
              );
            })}
          </div>
        )}
      {orderIds.some((id) => job.itemStates[id] === "uncertain") && (
        <div className="clip-paste-uncertain" role="group" aria-label="结果不确定项处置">
          <div className="clip-hint">
            以下项按键可能已发出、也可能没发出，为避免重复粘贴不会自动重发。请按实际结果处置：
          </div>
          {orderIds
            .filter((id) => job.itemStates[id] === "uncertain")
            .map((id) => (
              <div key={id} className="clip-paste-uncertain-row">
                <span>第 {orderIds.indexOf(id) + 1} 项</span>
                <button
                  className="btn sm"
                  onClick={() => void onResolveUncertain(job.id, id, "received")}
                  disabled={busy === "resume"}
                >
                  <Check size={11} /> 已收到
                </button>
                <button
                  className="btn sm"
                  onClick={() => void onResolveUncertain(job.id, id, "resend")}
                  disabled={busy === "resume"}
                >
                  <RefreshCw size={11} /> 没收到，重发
                </button>
              </div>
            ))}
        </div>
      )}
      {running && (
        <button className="btn sm danger" onClick={() => onCancel(job)} disabled={busy === "cancel"}>
          <StopCircle size={11} /> 取消粘贴
        </button>
      )}
      {!running && job.pending > 0 && (
        <button className="btn sm" onClick={onResume} disabled={busy === "resume" || !hasSelected}>
          <Play size={11} /> 继续剩余 {job.pending} 项到所选窗口
        </button>
      )}
    </div>
  );
}
