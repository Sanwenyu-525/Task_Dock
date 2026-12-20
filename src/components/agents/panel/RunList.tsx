//! 自 AgentPanel.tsx 原样拆出的子组件：RunList。

import { useEffect, useRef, useState } from "react";
import { ChevronRight, ChevronDown } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { type TreeRun } from "../../../lib/agentTree";
import { useAgentRunHistory } from "../../../hooks/useAgentHistory";
import { HISTORY_PAGE, isLiveTreeRun, toTreeRun } from "./shared";
import { AgentRunCard } from "./AgentRunCard";
import { LiveRunsPager } from "./LiveRunsPager";

export function RunList({
  sessionId,
  runs,
  liveRunCount,
  focusRunId,
  onPendingToTasks,
}: {
  sessionId: string;
  runs: TreeRun[];
  liveRunCount?: number;
  focusRunId: string | null;
  onPendingToTasks: (items: string[]) => Promise<void>;
}) {
  const history = useAgentRunHistory(sessionId, true, HISTORY_PAGE);
  const [open, setOpen] = useState(false);
  const [browseLive, setBrowseLive] = useState(false);
  const live = runs.filter(isLiveTreeRun);
  const hasLiveOverflow = (liveRunCount ?? live.length) > live.length;
  const snapshotHistory = runs.filter((run) => !isLiveTreeRun(run));
  // 后端历史轮次查询默认排除实时轮次，COUNT 与列表同口径；这里不再前端过滤，
  // 否则会出现「列表少了但 total 仍含实时轮次」的数量不一致。
  const backendHistory = history.items.map(toTreeRun);
  // 首屏加载中/失败时先用快照内的历史轮次兜底，避免面板空白；
  // 成功后以分页结果为准，避免把快照上限当成完整历史。
  const backendReady = !history.loading && !history.error;
  const historyRuns = backendReady ? backendHistory : snapshotHistory;
  const total = backendReady ? history.total : snapshotHistory.length;

  // 通知定位：目标可能不在第一页；有上限地按游标加载（最多 10 页）。
  const focusLoads = useRef(0);
  useEffect(() => {
    focusLoads.current = 0;
  }, [focusRunId]);
  useEffect(() => {
    if (!focusRunId) return;
    if (historyRuns.some((r) => r.id === focusRunId)) {
      setOpen(true);
      return;
    }
    if (!backendReady || history.loadingMore || !history.hasMore) return;
    if (focusLoads.current >= 10) return;
    focusLoads.current += 1;
    void history.loadMore();
  }, [focusRunId, historyRuns, backendReady, history.loadingMore, history.hasMore, history]);

  return (
    <>
      {!browseLive && live.map((run) => (
        <AgentRunCard key={run.id} run={run} onPendingToTasks={onPendingToTasks} />
      ))}
      {hasLiveOverflow && (
        <button
          type="button"
          className="btn sm tree-history-more"
          aria-expanded={browseLive}
          onClick={() => setBrowseLive((value) => !value)}
        >
          {browseLive
            ? "返回快照中的实时轮次"
            : `分页查看全部实时轮次（共 ${liveRunCount} 条）`}
        </button>
      )}
      {browseLive && (
        <LiveRunsPager sessionId={sessionId} enabled onPendingToTasks={onPendingToTasks} />
      )}
      <button
        type="button"
        className="tree-history-toggle tree-history-toggle--runs"
        aria-label="历史轮次分区"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        历史轮次
        {!history.loading && !history.error && (
          <span className="tree-meta"> {total}</span>
        )}
        {history.loading && (
          <span className="tree-meta">
            {" "}
            <Spinner size="xs" tone="inherit" /> 加载中…
          </span>
        )}
      </button>
      {open && history.error && (
        <div className="empty-hint error-text" role="alert">
          历史轮次加载失败：{history.error}
          <button className="btn sm" onClick={history.reload}>
            重试
          </button>
        </div>
      )}
      {open && !history.error && !history.loading && historyRuns.length === 0 && (
        <div className="empty-hint">暂无历史轮次</div>
      )}
      {open && historyRuns.map((run) => (
        <AgentRunCard key={run.id} run={run} onPendingToTasks={onPendingToTasks} />
      ))}
      {open && backendReady && history.hasMore && (
        <button
          type="button"
          className="btn sm tree-history-more"
          onClick={() => void history.loadMore()}
          disabled={history.loadingMore}
        >
          {history.loadingMore ? "加载中…" : "显示更多轮次"}
        </button>
      )}
    </>
  );
}
