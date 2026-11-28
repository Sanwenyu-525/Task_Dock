//! 逐项粘贴面板的恢复/冲突提示区：
//! - 其他分组正在运行的任务警告（可代为取消）；
//! - 同范围内存在多个可恢复历史任务时的用户选择列表。
//! 从 PastePanel.tsx 拆出，只展示并回传选择/取消意图；任务载入、范围判定由主面板编排。

import { Play, TriangleAlert } from "lucide-react";
import type { PasteJob } from "../../lib/bridge";
import { clipboardTime } from "../../lib/clipboardUi";
import type { BusyKind, JobState } from "./PastePanel.helpers";

export interface PastePanelRecoveryBarProps {
  /** 属于其他分组/多选范围的在跑任务；只做警告，不进入本面板主卡片 */
  otherJob: JobState | null;
  /** 同范围内可恢复的历史任务；多于一个时必须由用户明确选择 */
  resumableJobs: PasteJob[];
  /** 当前主面板是否已载入任务：存在任务时不再展示多任务选择列表 */
  hasJob: boolean;
  busy: BusyKind;
  groupId?: string;
  groupName?: string;
  /** 取消其他分组的在跑任务 */
  onCancelOther: (job: JobState) => void;
  /** 用户明确选择某个可恢复任务后载入 */
  onPick: (job: PasteJob) => void;
}

export default function PastePanelRecoveryBar({
  otherJob,
  resumableJobs,
  hasJob,
  busy,
  groupId,
  groupName,
  onCancelOther,
  onPick,
}: PastePanelRecoveryBarProps) {
  return (
    <>
      {otherJob && otherJob.status === "running" && (
        <div className="clip-warn">
          <TriangleAlert size={12} />
          <span>
            另一个分组正在粘贴到「{otherJob.targetTitle || "其他窗口"}」（{otherJob.sent}/
            {otherJob.total}）。
            同一时间只允许一个粘贴任务。
          </span>
          <button className="btn sm" onClick={() => onCancelOther(otherJob)} disabled={busy === "cancel"}>
            取消它
          </button>
        </div>
      )}

      {resumableJobs.length > 1 && !hasJob && (
        <div className="clip-paste-job" role="group" aria-label="可恢复的粘贴任务">
          <div className="clip-paste-job-head">
            <span>可恢复的粘贴任务（{resumableJobs.length}）</span>
          </div>
          <div className="clip-hint">
            以下任务此前未完成，请选择要继续查看的一个；不同分组的任务各自独立，不会串条目。
          </div>
          {resumableJobs.map((j) => {
            const groupLabel =
              j.group_id === ""
                ? "所选条目"
                : groupName && j.group_id === groupId
                  ? groupName
                  : "其他分组";
            return (
              <div key={j.id} className="clip-paste-uncertain-row">
                <span className="clip-target-text">
                  <span className="clip-target-title">{j.target_title || "（无标题窗口）"}</span>
                  <span className="clip-target-meta">
                    {groupLabel} · 剩余 {j.remaining_items.length} 项 · 不确定{" "}
                    {j.uncertain_items.length} 项
                    {j.started_at ? ` · ${clipboardTime(j.started_at)}` : ""}
                  </span>
                </span>
                <button
                  className="btn sm"
                  onClick={() => void onPick(j)}
                  disabled={busy === "refresh"}
                >
                  <Play size={11} /> 继续 / 查看
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
