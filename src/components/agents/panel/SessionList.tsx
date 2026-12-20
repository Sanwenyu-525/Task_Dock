//! 自 AgentPanel.tsx 原样拆出的子组件：SessionList。

import { useEffect, useRef } from "react";
import { ChevronRight, ChevronDown } from "lucide-react";
import { LoadingState } from "../../ui";
import { type AgentHistorySession } from "../../../lib/bridge";
import { type TreeSession } from "../../../lib/agentTree";
import { useAgentSessionHistory } from "../../../hooks/useAgentHistory";
import { HISTORY_PAGE, toTreeSession } from "./shared";
import { SessionNode } from "./SessionNode";

export function SessionList({
  ownerKey,
  sourceId,
  instanceId,
  agentId,
  agentName,
  sessions,
  historyCount,
  expanded,
  setExpanded,
  focusSessionId,
  focusRunId,
  pinnedSession,
  onPendingToTasks,
  showToast,
  canResume,
  resumeNote,
  canFocus,
}: {
  ownerKey: string;
  /** 真实来源 ID（历史查询的 sourceId） */
  sourceId: string;
  /** 真实实例行 ID；null 表示「未关联实例」分组 */
  instanceId: string | null;
  agentId: string;
  agentName: string;
  sessions: TreeSession[];
  /** 后端历史分组 COUNT（不含实时会话）；未加载完成时为 undefined */
  historyCount?: number;
  expanded: Record<string, boolean>;
  setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  focusSessionId: string | null;
  focusRunId: string | null;
  /** 后端按 ID 定位到的快照外会话（仅所属真实分组接收） */
  pinnedSession?: AgentHistorySession | null;
  onPendingToTasks: (items: string[]) => Promise<void>;
  showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void;
  canResume: boolean;
  resumeNote: string;
  canFocus: boolean;
}) {
  const live = sessions.filter((s) => s.liveState !== "idle");
  const focusInHistory =
    !!focusSessionId &&
    (pinnedSession?.id === focusSessionId ||
      sessions.some((s) => s.liveState === "idle" && s.id === focusSessionId));
  const historyKey = `${ownerKey}/history`;
  const historyOpen = !!expanded[historyKey] || focusInHistory;
  const history = useAgentSessionHistory({
    sourceId,
    instanceId,
    unassigned: instanceId === null,
    enabled: historyOpen,
    pageSize: HISTORY_PAGE,
  });
  // P3-01「有新的历史记录 · 更新」：刷新前记住本列表中处于展开状态的历史会话；
  // 刷新后掉出已加载页的保留在列表顶部（按 id 去重、复用旧 item 对象），保证
  // 「不突然改变当前展开的会话」。后端 total 仍为准，保留项只是展示补充；
  // 用户折叠该会话或它重新进入已加载页后自动移除。
  const retainedRef = useRef<Map<string, AgentHistorySession>>(new Map());
  // 折叠态数量来自右侧一次聚合查询（AgentNode 层），展开后由分页 total 接管。
  // 后端历史查询与 COUNT 已排除实时会话，这里不再前端过滤，避免「total 未过滤、
  // 列表被过滤」造成数量与首屏不一致。
  const displayTotal = historyOpen
    ? history.loaded && !history.error
      ? history.total
      : historyCount
    : historyCount;
  const liveIds = new Set(live.map((s) => s.id));
  const historyItems = history.items;
  // 保留项：仍在展开状态、且不在当前已加载页中的历史会话（Map 键即 id，天然去重）。
  const retainedItems: AgentHistorySession[] = [];
  for (const [id, item] of retainedRef.current) {
    if (!expanded[id] || historyItems.some((n) => n.id === id)) continue;
    retainedItems.push(item);
  }
  // 快照外定位结果固定在最前；若后端分页/保留项已包含同一条则按 id 去重。
  const pinnedItem =
    pinnedSession &&
    !liveIds.has(pinnedSession.id) &&
    !retainedItems.some((item) => item.id === pinnedSession.id) &&
    !historyItems.some((item) => item.id === pinnedSession.id)
      ? pinnedSession
      : null;
  const shownHistory = [
    ...(pinnedItem ? [{ item: pinnedItem, session: toTreeSession(pinnedItem) }] : []),
    ...retainedItems.map((item) => ({ item, session: toTreeSession(item) })),
    ...historyItems.map((item) => ({ item, session: toTreeSession(item) })),
  ];

  /** 点击「有新的历史记录 · 更新」：立即消除提示并按正常分页重拉；已展开的
   *  历史会话先记入保留集合，刷新后若掉出第一页仍显示在列表顶部。 */
  function onUpdateHistory() {
    retainedRef.current = new Map(
      history.items.filter((item) => !!expanded[item.id]).map((item) => [item.id, item]),
    );
    history.markSeen();
    history.reload();
  }

  // 通知定位：目标可能不在第一页；按游标有上限地加载，最多 10 页（100 条），
  // 不因一次定位请求整段历史。
  const focusLoads = useRef(0);
  useEffect(() => {
    focusLoads.current = 0;
  }, [focusSessionId]);
  useEffect(() => {
    if (!focusSessionId || !historyOpen) return;
    if (history.loading || history.loadingMore || !history.hasMore) return;
    if (history.items.some((s) => s.id === focusSessionId)) return;
    if (focusLoads.current >= 10) return;
    focusLoads.current += 1;
    void history.loadMore();
  }, [focusSessionId, historyOpen, history]);

  const renderSession = (
    session: TreeSession,
    runCount?: number,
    displayStatus?: string,
    contextLabel?: string,
  ) => (
    <SessionNode
      key={session.id}
      agentId={agentId}
      agentName={agentName}
      session={session}
      expanded={expanded}
      setExpanded={setExpanded}
      displayStatus={displayStatus}
      runCount={runCount}
      contextLabel={contextLabel}
      focusRunId={focusSessionId === session.id ? focusRunId : null}
      onPendingToTasks={onPendingToTasks}
      showToast={showToast}
      canResume={canResume}
      resumeNote={resumeNote}
      canFocus={canFocus}
    />
  );

  return (
    <>
      {live.map((session) => renderSession(session))}
      <button
        type="button"
        className="tree-row tree-history-toggle"
        aria-label="历史会话分区"
        aria-expanded={historyOpen}
        onClick={() => setExpanded((e) => ({ ...e, [historyKey]: !historyOpen }))}
      >
        {historyOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <span className="tree-inst-key">
          历史会话
          {displayTotal !== null && <span className="tree-meta"> {displayTotal}</span>}
        </span>
        <span className="tree-meta">
          {historyOpen
            ? history.loading
              ? "加载中…"
              : `已加载 ${shownHistory.length} 条 · 实时 ${live.length} 条单列`
            : historyCount === undefined
              ? "展开加载完整历史"
              : live.length > 0
                ? `实时 ${live.length} · 历史 ${historyCount}`
                : `共 ${historyCount} 条历史`}
        </span>
      </button>
      {historyOpen && history.hasNewer && (
        // 轻量提示按钮：不新增浮层、不抢键盘焦点，点击后手动刷新。
        <button
          type="button"
          className="btn sm tree-history-newer"
          aria-label="有新的历史记录，点击更新历史列表"
          onClick={onUpdateHistory}
        >
          有新的历史记录 · 更新
        </button>
      )}
      {historyOpen && history.liveError && (
        <div className="empty-hint" role="status">
          {history.liveError}
          <button className="btn sm" onClick={history.reload}>刷新历史</button>
        </div>
      )}
      {historyOpen && history.error && (
        <div className="empty-hint error-text" role="alert">
          历史会话加载失败：{history.error}
          <button className="btn sm" onClick={history.reload}>
            重试
          </button>
        </div>
      )}
      {historyOpen && !history.error && history.loading && (
        <LoadingState density="inline" title="正在加载历史会话…" />
      )}
      {historyOpen &&
        !history.error &&
        !history.loading &&
        shownHistory.length === 0 && <div className="empty-hint">暂无历史会话</div>}
      {historyOpen &&
        shownHistory.map(({ item, session }) =>
          renderSession(
            session,
            item.run_count,
            item.status,
            pinnedItem && pinnedItem.id === item.id && item.instance_id && instanceId === null
              ? `${agentName} · 实例 ${item.instance_id.slice(0, 8)}…`
              : undefined,
          ),
        )}
      {historyOpen && history.hasMore && (
        <button
          type="button"
          className="btn sm tree-history-more"
          onClick={() => void history.loadMore()}
          disabled={history.loadingMore}
        >
          {history.loadingMore ? "加载中…" : "显示更多历史"}
        </button>
      )}
    </>
  );
}
