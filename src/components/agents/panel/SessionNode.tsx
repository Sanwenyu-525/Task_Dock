//! 自 AgentPanel.tsx 原样拆出的子组件：SessionNode。

import { ExternalLink, ChevronRight, ChevronDown } from "lucide-react";
import { openAgentSession } from "../../../lib/bridge";
import { AGENT_STATE_LABELS, formatRelative } from "../../../lib/format";
import { type TreeSession } from "../../../lib/agentTree";
import { startTracedOperation } from "../../../lib/diagnostics";
import AgentPlanningLinks from ".././AgentPlanningLinks";
import { RunList } from "./RunList";

export function SessionNode({
  agentId,
  agentName,
  session,
  expanded,
  setExpanded,
  searchHit = false,
  displayStatus,
  runCount,
  contextLabel,
  focusRunId,
  onPendingToTasks,
  showToast,
  canResume,
  resumeNote,
  canFocus,
}: {
  agentId: string;
  agentName: string;
  session: TreeSession;
  expanded: Record<string, boolean>;
  setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  searchHit?: boolean;
  /** 真实状态（历史条目用）；缺省沿用实时 liveState */
  displayStatus?: string;
  /** 轮次总数（历史条目用后端 run_count）；缺省用快照内轮次数 */
  runCount?: number;
  /** 搜索结果中的真实来源/实例标签 */
  contextLabel?: string;
  focusRunId: string | null;
  onPendingToTasks: (items: string[]) => Promise<void>;
  showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void;
  canResume: boolean;
  resumeNote: string;
  canFocus: boolean;
}) {
  const open = !!expanded[session.id];
  // 能力未知（caps 未加载）时保守显示「跳转」；后端会诚实降级并在 Toast 说明
  const jumpSupported = canResume || canFocus;
  const status = displayStatus ?? session.liveState;
  return (
    <div
      className={`tree-session attention-${session.liveState}${searchHit ? " is-search-hit" : ""}`}
      data-agent-session-id={session.id}
    >
      {/* 行容器 div + 兄弟按钮：展开只负责展开，跳转只负责跳转（修复嵌套 button） */}
      <div className="tree-row">
        <button
          className="tree-row-main"
          onClick={() => setExpanded((e) => ({ ...e, [session.id]: !e[session.id] }))}
          aria-expanded={open}
        >
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span className={`session-state state-${status}`}>
            {AGENT_STATE_LABELS[status] ?? "未知"}
          </span>
          {contextLabel && (
            <span className="run-source" title={contextLabel}>
              {contextLabel}
            </span>
          )}
          <span className="tree-title">{session.title || session.externalId.slice(0, 24)}</span>
          <span className="tree-meta">
            {runCount ?? session.runs.length} 轮 · {formatRelative(session.lastSeen)}
          </span>
        </button>
        <button
          className="icon-btn sm"
          data-tip={canResume ? `恢复会话 — ${resumeNote}` : jumpSupported ? "该 Agent 暂不支持精准恢复会话，将尝试唤醒/启动应用" : "探测跳转能力…"}
          aria-label={canResume ? `恢复会话 ${session.externalId}` : `打开 ${agentName}`}
          onClick={async (e) => {
            e.stopPropagation();
            const { operation: op, traceId } = startTracedOperation("agent", "open_session");
            try {
              await openAgentSession(agentId, session.externalId, traceId);
              op.success();
              showToast(
                canResume ? "已发起会话恢复（在新终端进程中）" : "已按能力降级执行（详见提示）",
                { kind: "success" },
              );
            } catch (err) {
              op.fail(err);
              showToast(String(err), { kind: "info" });
            }
          }}
        >
          <ExternalLink size={12} />
        </button>
      </div>
      {open && (
        <div className="tree-children">
          <RunList
            sessionId={session.id}
            runs={session.runs}
            liveRunCount={session.liveRunCount}
            focusRunId={focusRunId}
            onPendingToTasks={onPendingToTasks}
          />
          <AgentPlanningLinks agentSource={agentId} sessionId={session.externalId} />
        </div>
      )}
    </div>
  );
}
