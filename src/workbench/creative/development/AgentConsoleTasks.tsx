import { useState, type ReactNode } from "react";
import { ArrowRight, Bot } from "lucide-react";
import { Select } from "../../../components/ui";
import type { DwsTaskHandoff, DwsTaskRef } from "./types";
import { groupAgentConsoleSessions } from "./AgentConsoleSessions";
import { D1Card, D1Chip } from "./ui";

type TaskRead = { loading: boolean; error: string | null; handoff: DwsTaskHandoff | null };
const taskFilters = [
  {value: "all", label: "全部任务"},
  {value: "running", label: "候选会话进行中"},
  {value: "acceptance", label: "待人工验收"},
  {value: "completed", label: "已完成任务"},
];
const taskStatusLabels: Record<string, string> = {
  pending: "待办", in_progress: "进行中", completed: "已完成",
  archived: "已归档", cancelled: "已取消",
};
const taskOriginLabels: Record<string, string> = {
  plan: "计划阶段", workspace_link: "工作空间关联", manual: "开发手工关联",
};

function needsAcceptance(result: TaskRead | undefined) {
  const handoff = result?.handoff;
  return Boolean(handoff && !handoff.latestAcceptanceVerdict &&
    (handoff.packs.length || handoff.agentCandidates.length));
}

/** Filter only tasks already admitted by the current project summary. */
export function AgentConsoleTasks({
  tasks, handoffs, selectedTaskId, onSelectTask, onManage, searchSlot, headingLabel,
}: {
  tasks: readonly DwsTaskRef[];
  handoffs: Record<string, TaskRead>;
  selectedTaskId: string | null;
  onSelectTask: (id: string) => void;
  onManage: () => void;
  searchSlot?: ReactNode;
  headingLabel?: string;
}) {
  const [filter, setFilter] = useState("all");
  const runningTaskIds = new Set(groupAgentConsoleSessions(tasks.flatMap(task =>
    (handoffs[task.taskId]?.handoff?.agentCandidates ?? []).map(candidate => ({
      candidate, taskId: task.taskId, taskTitle: task.title,
    })),
  )).filter(session => session.latest.sessionStatus === "running")
    .flatMap(session => session.tasks.map(task => task.id)));
  const visible = tasks.filter(task => {
    switch (filter) {
      case "running": return runningTaskIds.has(task.taskId);
      case "acceptance": return needsAcceptance(handoffs[task.taskId]);
      case "completed": return task.status === "completed";
      default: return true;
    }
  });
  const incompleteFilter = (filter === "running" || filter === "acceptance") &&
    tasks.some(({taskId}) => !handoffs[taskId]?.handoff);

  return <D1Card title={headingLabel ?? "协作任务"} ariaLabel="关联任务清单" icon={Bot} pad="tight" className="d1-agent-task-list"
    headExtra={<D1Chip tone="neutral" size="sm" plain>{tasks.length} 项</D1Chip>}
    actions={<div className="d1-toolbar">
      <Select ariaLabel="协作任务筛选" size="sm" value={filter} options={taskFilters} onChange={setFilter} />
      <button type="button" className="d1-btn" data-size="sm" onClick={onManage}>管理任务关联 <ArrowRight size={14} aria-hidden="true" /></button>
    </div>}>
    {searchSlot}
    {filter !== "all" && visible.length > 0 &&
      <p className="d1-card-sub d1-agent-task-list-filter-count" role="status">当前筛选显示 {visible.length} 项</p>}
    {!visible.length ? <div className="d1-agent-compact-empty" role="status">
      <span className="d1-agent-compact-empty-icon"><Bot size={16} aria-hidden="true" /></span>
      <div className="d1-agent-compact-empty-text">
        <strong>{tasks.length === 0
          ? "没有匹配的任务。"
          : incompleteFilter ? "已读取的任务没有匹配记录。" : "没有符合当前筛选的任务。"}</strong>
        {incompleteFilter && <p>部分任务的接续数据尚未读取。</p>}
      </div>
    </div> : (
      <div className="d1-agent-console-scroll d1-agent-task-list-scroll" role="region" tabIndex={0} aria-label="关联任务滚动区">
        <ul className="d1-agent-console-events" aria-label="协作任务项">
          {visible.map(task => {
            const result = handoffs[task.taskId];
            const origin = task.linkOrigins?.[0] ?? task.linkOrigin;
            const sourceLabel = taskOriginLabels[origin] ?? origin;
            const handoffData = result?.handoff;
            const metaText = handoffData
              ? `${sourceLabel} · 交接包 ${handoffData.packs.length} · 轮次 ${handoffData.agentCandidates.length} · 验收 ${handoffData.acceptanceRecords.length}`
              : `${sourceLabel} · ${result?.loading ? "读取中" : result?.error ? "读取失败" : "尚未读取"}`;
            const statusLabel = taskStatusLabels[task.status] ?? (task.status || "未知");
            return <li key={task.taskId} className="d1-agent-task-list-row">
              <button type="button" className="d1-agent-task-item"
                aria-label={task.title}
                data-tone={task.status === "completed" ? "success" : task.status === "in_progress" ? "info" : "neutral"}
                aria-pressed={selectedTaskId === task.taskId} onClick={() => onSelectTask(task.taskId)}
              >
                <span className="d1-agent-task-item-top">
                  <span className="d1-agent-task-item-title">{task.title}</span>
                  <D1Chip tone={task.status === "completed" ? "success" : task.status === "in_progress" ? "info" : "neutral"} size="sm" plain>
                    {statusLabel}
                  </D1Chip>
                </span>
                <span className="d1-agent-task-item-meta">
                  <span className="d1-agent-task-dot" data-pending={needsAcceptance(result) ? "true" : undefined} aria-hidden="true" />
                  <span className="d1-agent-task-item-meta-text">{metaText}</span>
                  {needsAcceptance(result) && <D1Chip tone="warning" size="sm" plain>待人工验收</D1Chip>}
                </span>
              </button>
            </li>;
          })}
        </ul>
      </div>
    )}
  </D1Card>;
}
