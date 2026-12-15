import { ClipboardList, History, ShieldCheck } from "lucide-react";
import type { DevAcceptanceRecord } from "./types";
import { VERDICT_LABELS } from "./types";
import { D1Card, D1Chip, formatDateTime, verdictTone } from "./ui";

type ActivityBase = { id: string; taskId: string; taskTitle: string; at: string };
export type AgentConsoleEvent = ActivityBase & (
  | { kind: "handoff"; title: string }
  | { kind: "acceptance"; verdict: DevAcceptanceRecord["verdict"] }
);

interface AgentConsoleActivityProps {
  events: readonly AgentConsoleEvent[];
  loading: boolean;
  partial: boolean;
  onSelectTask: (taskId: string) => void;
}

function epoch(value: string): number {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : -Infinity;
}

export function AgentConsoleActivity({ events, loading, partial, onSelectTask }: AgentConsoleActivityProps) {
  const ordered = [...new Map(events.map(event => [`${event.kind}:${event.taskId}:${event.id}`, event])).values()]
    .sort((a, b) => (epoch(b.at) - epoch(a.at)) || a.id.localeCompare(b.id));
  const recent = ordered.slice(0, 12);

  return <D1Card title="最近协作动态" ariaLabel="最近协作动态" icon={History} pad="tight"
    headExtra={<D1Chip tone="neutral" plain size="sm">交接与人工验收</D1Chip>}>
    {recent.length ? <>
      <div className="d1-agent-console-scroll" role="region" aria-label="动态列表滚动区" tabIndex={0}>
        <ol className="d1-agent-console-events" aria-label="动态列表">
          {recent.map(event => <li key={`${event.kind}:${event.taskId}:${event.id}`} className="d1-agent-console-event d1-agent-console-activity-row">
            <time className="d1-agent-console-activity-time" dateTime={event.at}>{formatDateTime(event.at)}</time>
            <D1Chip
              tone={event.kind === "handoff" ? "info" : verdictTone(event.verdict)}
              size="sm"
              icon={event.kind === "handoff" ? ClipboardList : ShieldCheck}
            >{event.kind === "handoff" ? "登记交接" : `人工验收 · ${VERDICT_LABELS[event.verdict]}`}</D1Chip>
            <button type="button" className="d1-btn d1-agent-console-event-task" data-variant="ghost" data-size="sm"
              onClick={() => onSelectTask(event.taskId)}
            >{event.kind === "handoff" && event.title ? `${event.taskTitle} · ${event.title}` : event.taskTitle}</button>
          </li>)}
        </ol>
      </div>
      {(ordered.length > recent.length || partial) &&
        <p className="d1-card-sub">展示已读取任务的最近 {recent.length} 条，不代表完整项目历史。</p>}
    </> : loading ? <p className="d1-card-sub" role="status">正在读取协作动态…</p> :
      <div className="d1-agent-compact-empty">
        <History className="d1-agent-compact-empty-icon" size={16} aria-hidden="true" />
        <p className="d1-agent-compact-empty-text">
          {partial ? "已读取的任务中没有交接或验收记录。" : "暂无交接或人工验收记录"}
        </p>
      </div>}
  </D1Card>;
}
