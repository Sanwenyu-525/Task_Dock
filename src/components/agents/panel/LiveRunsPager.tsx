//! 自 AgentPanel.tsx 原样拆出的子组件：LiveRunsPager。

import { useAgentRunHistory } from "../../../hooks/useAgentHistory";
import { LIVE_RUN_PAGE, toTreeRun } from "./shared";
import { AgentRunCard } from "./AgentRunCard";

export function LiveRunsPager({
  sessionId,
  enabled,
  onPendingToTasks,
}: {
  sessionId: string;
  enabled: boolean;
  onPendingToTasks: (items: string[]) => Promise<void>;
}) {
  const history = useAgentRunHistory(sessionId, enabled, LIVE_RUN_PAGE, true);
  if (!enabled) return null;
  return (
    <div className="tree-children" aria-label="实时轮次分页">
      {history.error && (
        <div className="empty-hint error-text" role="alert">
          实时轮次读取失败：{history.error}
          <button className="btn sm" onClick={history.reload}>重试</button>
        </div>
      )}
      {history.loading && <div className="empty-hint">正在读取实时轮次…</div>}
      {!history.loading && !history.error && history.items.map((run) => (
        <AgentRunCard key={run.id} run={toTreeRun(run)} onPendingToTasks={onPendingToTasks} />
      ))}
      {!history.loading && !history.error && history.items.length === 0 && (
        <div className="empty-hint">当前没有可继续查看的实时轮次</div>
      )}
      {history.hasMore && (
        <button
          type="button"
          className="btn sm tree-history-more"
          onClick={() => void history.loadMore()}
          disabled={history.loadingMore}
        >
          {history.loadingMore ? "加载中…" : "显示下一页实时轮次"}
        </button>
      )}
    </div>
  );
}
