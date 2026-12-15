import { useState } from "react";
import { AlertTriangle, ArrowUpRight, MessagesSquare } from "lucide-react";
import type { DevAgentRunCandidate } from "./types";
import { Select } from "../../../components/ui";
import { D1Card, D1Chip, D1Note, formatDateTime } from "./ui";

export interface AgentConsoleCandidateRow {
  candidate: DevAgentRunCandidate;
  taskId: string;
  taskTitle: string;
}

interface AgentConsoleSession {
  key: string;
  latest: DevAgentRunCandidate;
  tasks: { id: string; title: string }[];
}

export interface AgentConsoleSessionsProps {
  rows: readonly AgentConsoleCandidateRow[];
  loading: boolean;
  partial: boolean;
  statusFilter?: string;
  onStatusFilterChange?: (status: string) => void;
  onPickTask: (id: string) => void;
  onOpenSession?: (sourceId: string, sessionExternalId: string) => void;
}

const ALL_STATUSES = "all";
type StatusTone = "neutral" | "info" | "success" | "warning" | "danger";

function knownTime(value: string | null): number | null {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function candidateTime(candidate: DevAgentRunCandidate): number {
  return knownTime(candidate.updatedAt) ?? knownTime(candidate.endedAt) ?? -Infinity;
}

function newestCandidateFirst(a: DevAgentRunCandidate, b: DevAgentRunCandidate): number {
  const aTime = candidateTime(a);
  const bTime = candidateTime(b);
  if (aTime !== bTime) return aTime > bTime ? -1 : 1;
  const aEnded = knownTime(a.endedAt) ?? -Infinity;
  const bEnded = knownTime(b.endedAt) ?? -Infinity;
  if (aEnded !== bEnded) return aEnded > bEnded ? -1 : 1;
  return a.runExternalId.localeCompare(b.runExternalId);
}

/** One row per source/session; task associations retain even older contributing rounds. */
export function groupAgentConsoleSessions(rows: readonly AgentConsoleCandidateRow[]): AgentConsoleSession[] {
  const bySession = new Map<string, { latest: DevAgentRunCandidate; tasks: Map<string, string> }>();
  for (const { candidate, taskId, taskTitle } of rows) {
    if (!candidate.sourceId || !candidate.sessionExternalId) continue;
    const key = JSON.stringify([candidate.sourceId, candidate.sessionExternalId]);
    const known = bySession.get(key);
    if (!known) {
      bySession.set(key, { latest: candidate, tasks: new Map([[taskId, taskTitle]]) });
      continue;
    }
    if (!known.tasks.has(taskId)) known.tasks.set(taskId, taskTitle);
    if (newestCandidateFirst(candidate, known.latest) < 0) known.latest = candidate;
  }
  return Array.from(bySession, ([key, { latest, tasks }]) => ({
    key,
    latest,
    tasks: Array.from(tasks, ([id, title]) => ({ id, title })),
  })).sort((a, b) => newestCandidateFirst(a.latest, b.latest) || a.key.localeCompare(b.key));
}

export function agentConsoleStatus(value: string): { label: string; tone: StatusTone } {
  switch (value) {
    case "running": return { label: "进行中", tone: "info" };
    case "idle": return { label: "空闲", tone: "neutral" };
    case "waiting": return { label: "等待中", tone: "warning" };
    case "queued": return { label: "排队中", tone: "warning" };
    case "completed": return { label: "已完成", tone: "success" };
    case "failed": return { label: "失败", tone: "danger" };
    case "cancelled": return { label: "已取消", tone: "neutral" };
    default: return { label: value || "未知", tone: "neutral" };
  }
}

export default function AgentConsoleSessions({
  rows, loading, partial, statusFilter, onStatusFilterChange, onPickTask, onOpenSession,
}: AgentConsoleSessionsProps) {
  const [localStatus, setLocalStatus] = useState(ALL_STATUSES);
  const sessions = groupAgentConsoleSessions(rows);
  const statuses = [...new Set(sessions.map(({ latest }) => latest.sessionStatus))];
  const requestedStatus = statusFilter ?? localStatus;
  const filter = statuses.includes(requestedStatus) ? requestedStatus : ALL_STATUSES;
  const visible = filter === ALL_STATUSES
    ? sessions : sessions.filter(({ latest }) => latest.sessionStatus === filter);

  return (
    <D1Card
      title="可核对会话"
      icon={MessagesSquare}
      ariaLabel="可核对会话"
      className="d1-agent-console-sessions"
      actions={<>
        {sessions.length > 0 || !loading ? (
          <D1Chip tone="neutral" plain size="sm">已读取 {sessions.length} 个会话</D1Chip>
        ) : null}
        {sessions.length > 0 ? (
          <div className="d1-agent-console-status-filter">
            <span>会话状态</span>
            <Select
              size="sm"
              ariaLabel="会话状态"
              value={requestedStatus}
              options={[
                { value: ALL_STATUSES, label: "全部状态" },
                ...statuses
                  .filter((status) => status !== ALL_STATUSES)
                  .map((status) => ({ value: status, label: agentConsoleStatus(status).label })),
              ]}
              onChange={(status) => {
                setLocalStatus(status);
                onStatusFilterChange?.(status);
              }}
            />
          </div>
        ) : null}
      </>}
    >
      <p className="d1-muted">来自当前项目已关联任务的 Agent 轮次候选，不是全量运行队列。</p>
      {partial && (
        <D1Note tone="warning" icon={AlertTriangle}>只读取了部分关联任务，会话与状态可能不完整。</D1Note>
      )}
      {loading && <p className="d1-muted" role="status">正在读取项目关联会话…</p>}
      {visible.length > 0 ? (
        <ul className="d1-agent-console-scroll d1-agent-console-session-list" aria-label="当前项目的已读取会话">
          {visible.map(({ key, latest, tasks }) => {
            const sessionStatus = agentConsoleStatus(latest.sessionStatus);
            const title = latest.sessionTitle.trim() || latest.sessionExternalId;
            const stamp = knownTime(latest.updatedAt) !== null ? latest.updatedAt : latest.endedAt;
            return (
              <li className="d1-agent-console-session-row" key={key}>
                <div className="d1-agent-console-session-heading">
                  <h4>{title}</h4>
                  <D1Chip tone={sessionStatus.tone} size="sm">{sessionStatus.label}</D1Chip>
                  {onOpenSession && (
                    <button type="button" className="d1-btn" data-size="sm" aria-label={"打开会话：" + title}
                      onClick={() => onOpenSession(latest.sourceId, latest.sessionExternalId)}>
                      <ArrowUpRight size={13} aria-hidden="true" /> 打开会话
                    </button>
                  )}
                </div>
                <p className="d1-muted">
                  最近轮次：{latest.runTaskTitle?.trim() || latest.runExternalId}
                  {knownTime(stamp) !== null && <> · <time dateTime={stamp ?? undefined}>{formatDateTime(stamp)}</time></>}
                </p>
                <div className="d1-agent-console-session-tasks" role="group" aria-label={title + "的关联任务"}>
                  {tasks.map(({ id, title: taskTitle }) => (
                    <button type="button" className="d1-btn" data-size="sm" key={id}
                      onClick={() => onPickTask(id)}>
                      {taskTitle || id}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      ) : !loading ? (
        <div className="d1-agent-compact-empty">
          <span className="d1-agent-compact-empty-icon" aria-hidden="true"><MessagesSquare size={18} /></span>
          <div className="d1-agent-compact-empty-text">
            <strong>{partial ? "已读取范围内暂无可核对会话" : "当前项目暂无可核对会话"}</strong>
            <span>关联任务产生的 Agent 轮次候选将在这里展示</span>
          </div>
        </div>
      ) : null}
    </D1Card>
  );
}
