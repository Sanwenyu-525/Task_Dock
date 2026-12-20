//! 自 AgentPanel.tsx 原样拆出的子组件：AgentLiveOverflowItem。

import { ExternalLink, ChevronRight, ChevronDown } from "lucide-react";
import { openAgentSession, type AgentHistorySession } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { AGENT_STATE_LABELS } from "../../../lib/format";
import { startTracedOperation } from "../../../lib/diagnostics";
import { LiveRunsPager } from "./LiveRunsPager";

export function AgentLiveOverflowItem({
  item,
  sourceName,
  expanded,
  onToggle,
  onPendingToTasks,
  showToast,
}: {
  item: AgentHistorySession;
  sourceName: string;
  expanded: boolean;
  onToggle: () => void;
  onPendingToTasks: (items: string[]) => Promise<void>;
  showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void;
}) {
  const state = item.live_state ?? "idle";
  const title = item.title || item.external_id;
  return (
    <div className={`tree-session attention-${state}`} data-agent-session-id={item.id}>
      <div className="tree-row">
        <button className="tree-row-main" onClick={onToggle} aria-expanded={expanded}>
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span className={`session-state state-${state}`}>{AGENT_STATE_LABELS[state] ?? "未知"}</span>
          <span className="tree-title">{title}</span>
          <span className="run-source" data-tip={sourceName}>{sourceName}</span>
          <span className="tree-meta">{item.live_run_count ?? 0} 个实时轮次</span>
        </button>
        <button
          className="icon-btn sm"
          aria-label={`打开会话 ${title}`}
          data-tip="尝试打开此 Agent 会话"
          onClick={async () => {
            const { operation: op, traceId } = startTracedOperation("agent", "open_session");
            try {
              await openAgentSession(item.source_id, item.external_id, traceId);
              op.success();
              showToast("已按来源能力尝试打开会话", { kind: "success" });
            } catch (e) {
              op.fail(e);
              showToast(`打开 Agent 会话失败：${errorMessage(e)}`, { kind: "error" });
            }
          }}
        >
          <ExternalLink size={12} />
        </button>
      </div>
      <LiveRunsPager sessionId={item.id} enabled={expanded} onPendingToTasks={onPendingToTasks} />
    </div>
  );
}
