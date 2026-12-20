//! 自 AgentPanel.tsx 原样拆出的子组件：AgentRunCard。

import { ListChecks } from "lucide-react";
import { AGENT_STATE_LABELS, formatBetween, formatRelative } from "../../../lib/format";
import { type TreeRun } from "../../../lib/agentTree";

export function AgentRunCard({ run, onPendingToTasks }: {
  run: TreeRun;
  onPendingToTasks: (items: string[]) => Promise<void>;
}) {
  return (
    <div key={run.id} className={`task-card run-item state-${run.status}`} data-agent-run-id={run.id}>
      <span className={`agent-dot state-${run.status}`} />
      <div className="run-main">
        <div className="run-title">
          <span className="run-source">{run.externalRunId?.slice(0, 10) ?? "自动轮次"}</span>
          {run.taskTitle || "（无标题）"}
        </div>
        <div className="run-meta">
          {AGENT_STATE_LABELS[run.status] ?? "未知"} · {formatBetween(run.startedAt, run.endedAt)} · 活动 {formatRelative(run.updatedAt)}
        </div>
        {run.pending.length > 0 && (
          <div className="run-pending">
            <ListChecks size={11} /> {run.pending.length} 个待处理事项
            <button className="btn sm" onClick={() => void onPendingToTasks(run.pending)}>
              转为任务
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
