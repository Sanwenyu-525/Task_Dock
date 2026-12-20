//! 自 AgentPanel.tsx 原样拆出的子组件：HistorySearchResults。

import { useMemo } from "react";
import { type AgentHistorySession, type AgentInstance, type AgentSource } from "../../../lib/bridge";
import { type AgentHistoryPageState } from "../../../hooks/useAgentHistory";
import { toTreeSession } from "./shared";
import { SessionNode } from "./SessionNode";

export function HistorySearchResults({
  state,
  sources,
  instances,
  expanded,
  setExpanded,
  onPendingToTasks,
  showToast,
  focusSessionId,
  focusRunId,
}: {
  state: AgentHistoryPageState<AgentHistorySession> & { query: string };
  sources: AgentSource[];
  instances: AgentInstance[];
  expanded: Record<string, boolean>;
  setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  onPendingToTasks: (items: string[]) => Promise<void>;
  showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void;
  focusSessionId: string | null;
  focusRunId: string | null;
}) {
  const sourceNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sources) map.set(s.id, s.display_name);
    return map;
  }, [sources]);
  const instanceNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of instances) map.set(i.id, i.display_name || i.instance_key || i.id);
    return map;
  }, [instances]);

  // 防抖尚未完成/空搜索词时不显示空结果，避免「输入中」闪成无命中。
  const active = state.query.length > 0;
  return (
    <div className="tree-agent history-search-results" role="region" aria-label="历史搜索结果">
      <div className="tree-row unassigned-head">
        <span className="tree-inst-key">历史搜索结果</span>
        <span className="tree-meta">
          {!active
            ? "输入中…"
            : state.loading
              ? "搜索中…"
              : state.error
                ? "搜索失败"
                : `共 ${state.total} 条`}
        </span>
      </div>
      {active && state.error && (
        <div className="empty-hint error-text" role="alert">
          历史搜索失败：{state.error}
          <button className="btn sm" onClick={state.reload}>
            重试
          </button>
        </div>
      )}
      {active && state.liveError && (
        <div className="empty-hint" role="status">
          {state.liveError}
          <button className="btn sm" onClick={state.reload}>刷新历史</button>
        </div>
      )}
      {active && !state.error && !state.loading && state.items.length === 0 && (
        <div className="empty-hint">没有匹配的历史会话</div>
      )}
      {active &&
        state.items.map((item) => {
          const agentName = sourceNames.get(item.source_id) ?? item.source_id;
          const instanceName = item.instance_id
            ? (instanceNames.get(item.instance_id) ?? "未知实例")
            : "未关联实例";
          return (
            <SessionNode
              key={item.id}
              agentId={item.source_id}
              agentName={agentName}
              session={toTreeSession(item)}
              expanded={expanded}
              setExpanded={setExpanded}
              displayStatus={item.status}
              runCount={item.run_count}
              contextLabel={`${agentName} · ${instanceName}`}
              focusRunId={focusSessionId === item.id ? focusRunId : null}
              onPendingToTasks={onPendingToTasks}
              showToast={showToast}
              canResume={false}
              resumeNote=""
              canFocus={false}
            />
          );
        })}
      {active && state.hasMore && (
        <button
          type="button"
          className="btn sm tree-history-more"
          onClick={() => void state.loadMore()}
          disabled={state.loadingMore}
        >
          {state.loadingMore ? "加载中…" : "显示更多结果"}
        </button>
      )}
    </div>
  );
}
