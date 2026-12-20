//! 自 AgentPanel.tsx 原样拆出的子组件：AgentLiveOverflow。

import { useEffect, useMemo, useRef, useState } from "react";
import { agentHistorySessions, type AgentHistorySessionsPage, type AgentLiveSummary, type AgentSource } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { LIVE_SESSION_PAGE } from "./shared";
import { AgentLiveOverflowItem } from "./AgentLiveOverflowItem";

export function AgentLiveOverflow({
  summary,
  snapshotSessionCount,
  sources,
  onPendingToTasks,
  showToast,
}: {
  summary: AgentLiveSummary;
  snapshotSessionCount: number;
  sources: AgentSource[];
  onPendingToTasks: (items: string[]) => Promise<void>;
  showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void;
}) {
  const [page, setPage] = useState<AgentHistorySessionsPage | null>(null);
  const [cursor, setCursor] = useState(summary.next_cursor);
  const [loadedCount, setLoadedCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const sourceNames = useMemo(
    () => new Map(sources.map((source) => [source.id, source.display_name])),
    [sources],
  );

  useEffect(() => () => { requestSeq.current += 1; }, []);

  const loadNextPage = async () => {
    if (!cursor || loading) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await agentHistorySessions({ liveOnly: true, cursor, limit: LIVE_SESSION_PAGE });
      if (seq !== requestSeq.current) return;
      setPage(result);
      setCursor(result.next_cursor);
      setLoadedCount((count) => count + result.items.length);
      setExpandedId(null);
    } catch (e) {
      if (seq === requestSeq.current) setError(errorMessage(e));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  };

  const reset = () => {
    requestSeq.current += 1;
    setPage(null);
    setCursor(summary.next_cursor);
    setLoadedCount(0);
    setExpandedId(null);
    setError(null);
  };

  if (!summary.sessions_truncated) return null;
  return (
    <section className="tree-children" aria-label="实时会话继续列表">
      <div className="empty-hint" role="status">
        实时会话共 {summary.session_total} 条，首屏展示 {snapshotSessionCount} 条；其余会话可按页查看。
      </div>
      <div className="tree-live-overflow-actions">
        <button type="button" className="btn sm" onClick={() => void loadNextPage()} disabled={loading || !cursor}>
          {loading ? "加载中…" : page ? "显示下一批实时会话" : "查看更多实时会话"}
        </button>
        {page && (
          <>
            <span className="tree-meta">本轮已翻页 {loadedCount} 条 · 查询总数 {page.total}</span>
            <button type="button" className="btn sm" onClick={reset}>回到首屏</button>
          </>
        )}
      </div>
      {error && (
        <div className="empty-hint error-text" role="alert">
          实时会话分页失败：{error}
          <button className="btn sm" onClick={() => void loadNextPage()}>重试</button>
        </div>
      )}
      {page?.items.map((item) => (
        <AgentLiveOverflowItem
          key={item.id}
          item={item}
          sourceName={sourceNames.get(item.source_id) ?? item.source_id}
          expanded={expandedId === item.id}
          onToggle={() => setExpandedId((current) => current === item.id ? null : item.id)}
          onPendingToTasks={onPendingToTasks}
          showToast={showToast}
        />
      ))}
    </section>
  );
}
