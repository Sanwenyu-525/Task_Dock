//! 自 AgentPanel.tsx 原样拆出的子组件：AgentNode。

import { useEffect, useMemo, useState } from "react";
import { ExternalLink, PlugZap, ChevronRight, ChevronDown, CircleSlash, MonitorUp } from "lucide-react";
import { Tooltip } from "../../ui";
import { type AgentHistorySession, type DiscoveredAgent } from "../../../lib/bridge";
import { navAgentAction, navAgentCapabilities, type AgentNavCapabilities } from "../../../lib/navigation";
import { errorMessage } from "../../../lib/errors";
import { AGENT_STATE_LABELS } from "../../../lib/format";
import { type TreeAgent } from "../../../lib/agentTree";
import { useAgentHistoryGroups } from "../../../hooks/useAgentHistory";
import { toastNavResult } from "./shared";
import { SessionList } from "./SessionList";

export function AgentNode({
  agent,
  expanded,
  setExpanded,
  onPendingToTasks,
  showToast,
  focusSessionId,
  focusRunId,
  focusPin,
  onRequestSearchFocus,
  discovery,
  onConnect,
  onSelectAgent,
  selected,
}: {
  agent: TreeAgent;
  expanded: Record<string, boolean>;
  setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  onPendingToTasks: (items: string[]) => Promise<void>;
  showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void;
  focusSessionId: string | null;
  focusRunId: string | null;
  /** 快照外会话的后端定位结果（仅命中对应真实分组时注入） */
  focusPin?: { item: AgentHistorySession; agentId: string; instanceId: string | null } | null;
  /** 分组截断时的可操作出口：聚焦面板顶部搜索框（搜索可访问全部历史） */
  onRequestSearchFocus: () => void;
  discovery?: DiscoveredAgent;
  onConnect?: () => void;
  onSelectAgent?: (agentId: string) => void;
  selected?: boolean;
}) {
  const open = !!expanded[agent.id];
  /** 快照外历史定位：即使快照已把该来源挤出窗口，也要能展开它真实的历史分区。 */
  const hasFocusPin = !!focusPin && focusPin.agentId === agent.id;
  const pinnedUnassigned = hasFocusPin && focusPin?.instanceId === null;
  const [caps, setCaps] = useState<AgentNavCapabilities | null>(null);

  // 历史入口分组：一次聚合查询补齐快照里没有近期会话的实例/未关联实例。
  // 实时状态变化（运行→完成/失联）时刷新；150ms 去抖，不轮询。
  const historyGroups = useAgentHistoryGroups(
    agent.id,
    open,
    `${agent.liveState}:${agent.activeCount}:${agent.sessionCount}`,
  );
  const historyByInstance = useMemo(() => {
    const map = new Map<string, number>();
    let unassigned = 0;
    for (const group of historyGroups.items) {
      if (group.instance_id) {
        map.set(group.instance_id, (map.get(group.instance_id) ?? 0) + group.count);
      } else {
        unassigned += group.count;
      }
    }
    return { map, unassigned };
  }, [historyGroups.items]);
  // 快照里没有、但历史里有的真实实例（instance_id 来自 agent_instances，不伪造）。
  const historyOnlyInstances = useMemo(
    () =>
      historyGroups.items
        .filter(
          (group) =>
            group.instance_id &&
            !agent.instances.some((inst) => inst.id === group.instance_id),
        )
        .map((group) => ({
          id: group.instance_id!,
          key: group.instance_key || group.instance_id!,
          displayName: group.display_name || group.instance_key || group.instance_id!,
          sessions: [],
          historyCount: group.count,
        })),
    [agent.instances, historyGroups.items],
  );
  const hasHistory =
    historyGroups.items.length > 0 || historyGroups.loading || !!historyGroups.error;

  // 三个正交维度：软件是否安装/运行（discovery）、监控是否接入（connected/health）、
  // 当前是否在执行（liveState）。进程存在绝不推导为「正在执行」。
  const softwareStatus = useMemo(() => {
    const running = discovery?.running_instances?.length ?? 0;
    // 历史证据与「当前接入」分开：历史可查不代表当前在线。
    if (hasHistory && !agent.connected) return "历史记录可查 · 当前无实时证据";
    if (!discovery) return agent.connected ? null : "未发现安装信息";
    if (running > 0 && !agent.connected) return "运行中 · 监控未连接";
    if (!discovery.installed) return "未安装";
    if (running === 0 && !agent.connected) return "已安装 · 未运行";
    if (!agent.connected) return "未接入监控";
    if (discovery.health_state === "stale") return "已接入 · 事件过期";
    if (discovery.health_state === "disabled") return "接入已停用";
    // self-test-only 必然 real_event_seen=false：必须先判断，否则永远落到「待真实事件」而丢失自测语义
    if (discovery.health_state === "self-test-only") return "仅自测通过 · 待真实事件";
    if (!discovery.real_event_seen) return "已配置 · 待真实事件";
    return null;
  }, [agent.connected, discovery, hasHistory]);

  // 已写入配置但尚未收到真实事件时，把第一条阻塞限制直接显示在默认行下方。
  // Trae 的「需在 Trae 内开启全局 Hooks」属于用户必须手动完成的步骤，不能只藏在详情里。
  const healthHint = useMemo(() => {
    if (!discovery || agent.connected) return null;
    const state = discovery.health_state;
    if (
      state === "awaiting-first-event" ||
      state === "transport-verified" ||
      state === "self-test-only"
    ) {
      return discovery.limitations[0] ?? null;
    }
    return null;
  }, [agent.connected, discovery]);

  // 展开时才探测跳转能力（证据化：探测结果随本机安装状态变化）
  useEffect(() => {
    if (open && !caps) {
      navAgentCapabilities(agent.id).then(setCaps).catch(() => setCaps(null));
    }
  }, [open, agent.id, caps]);

  // 展示用实例集合 = 快照实例（附历史数量）+ 历史里存在但快照没有的真实实例。
  const displayInstances = [
    ...agent.instances.map((inst) => ({
      inst,
      historyCount: historyByInstance.map.get(inst.id),
    })),
    ...historyOnlyInstances.map((inst) => ({
      inst: {
        id: inst.id,
        key: inst.key,
        displayName: inst.displayName,
        sessions: [],
      },
      historyCount: inst.historyCount,
    })),
  ];
  const unassignedLive = agent.unassignedSessions.filter(
    (session) => session.liveState !== "idle",
  ).length;
  const unassignedHistoryCount = historyByInstance.unassigned;
  const showUnassigned =
    agent.unassignedSessions.length > 0 || pinnedUnassigned || unassignedHistoryCount > 0;

  return (
    <div className={`tree-agent attention-${agent.liveState}${selected ? " is-selected" : ""}`}>
      {/* 行容器为 div：展开按钮与导航操作按钮是兄弟节点（修复 button 嵌套） */}
      <div className="tree-row tree-agent-row">
        <button
          className="tree-row-main"
          onClick={() => {
            onSelectAgent?.(agent.id);
            setExpanded((e) => ({ ...e, [agent.id]: !e[agent.id] }));
          }}
          aria-expanded={open}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span className={`agent-dot state-${agent.liveState}`} />
          <strong>{agent.name}</strong>
          <span className="tree-meta">
            {agent.activeCount > 0
              ? `${agent.activeCount} 活跃会话`
              : softwareStatus ?? AGENT_STATE_LABELS[agent.liveState] ?? "空闲"}
          </span>
        </button>
        <button
          className="icon-btn sm"
          data-tip={caps?.can_launch.supported ? `打开 ${agent.name}` : caps ? caps.can_launch.note : "探测跳转能力…"}
          aria-label={`打开 ${agent.name} 应用`}
          disabled={!caps?.can_launch.supported}
          onClick={async () => {
            try {
              const r = await navAgentAction(agent.id, "open_app");
              toastNavResult(showToast, r, agent.name);
            } catch (e) {
              showToast(`打开 Agent 失败：${errorMessage(e)}`, { kind: "error" });
            }
          }}
        >
          <ExternalLink size={12} />
        </button>
      </div>
      {healthHint && (
        <div className="empty-hint agent-health-hint" role="status">
          {healthHint}
        </div>
      )}
      {open && !agent.connected && (
        <div className="tree-children">
          <div className="tree-row">
            <span className="tree-inst-key">
              {softwareStatus ?? "暂无接入证据"}
              {discovery?.health_state === "self-test-only" ? "（历史自测事件不计为真实接入）" : ""}
            </span>
            <span className="flex-spacer" />
            {onConnect && (
              <button className="btn sm" onClick={onConnect} data-tip="到接入管理配置 Hook">
                <PlugZap size={12} /> 接入
              </button>
            )}
          </div>
          {discovery?.limitations?.length ? (
            <div className="empty-hint">{discovery.limitations[0]}</div>
          ) : null}
        </div>
      )}
      {open && (agent.connected || hasFocusPin || hasHistory) && (
        <div className="tree-children">
          {displayInstances.map(({ inst, historyCount }) => {
            const liveCount = inst.sessions.filter(
              (session) => session.liveState !== "idle",
            ).length;
            const totalCount =
              historyCount === undefined
                ? inst.sessions.length
                : liveCount + historyCount;
            return (
            <div key={inst.id} className="tree-instance">
              <div className="tree-row">
                <button
                  className="tree-row-main"
                  onClick={() => setExpanded((e) => ({ ...e, [`${agent.id}/${inst.id}`]: !e[`${agent.id}/${inst.id}`] }))}
                  aria-expanded={!!expanded[`${agent.id}/${inst.id}`]}
                >
                  {expanded[`${agent.id}/${inst.id}`] ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  <span className="tree-inst-key" title={inst.key}>{inst.key}</span>
                  <span className="tree-meta">{totalCount} 会话</span>
                </button>
                <Tooltip content={caps?.can_focus_window.supported ? `唤醒 ${agent.name} 实例窗口` : (caps?.can_focus_window.note || "当前来源不支持唤醒实例窗口")}>
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label={`唤醒 ${agent.name} 实例窗口`}
                  aria-disabled={!caps?.can_focus_window.supported}
                  onClick={async () => {
                    if (!caps?.can_focus_window.supported) return;
                    try {
                      const r = await navAgentAction(agent.id, "focus_window");
                      toastNavResult(showToast, r, `${agent.name} 实例`);
                    } catch (e) {
                      showToast(`聚焦 Agent 窗口失败：${errorMessage(e)}`, { kind: "error" });
                    }
                  }}
                >
                  <MonitorUp size={12} />
                </button>
                </Tooltip>
              </div>
              {expanded[`${agent.id}/${inst.id}`] && (
                <div className="tree-children">
                  <SessionList
                    ownerKey={`${agent.id}/${inst.id}`}
                    sourceId={agent.id}
                    instanceId={inst.id}
                    agentId={agent.id}
                    agentName={agent.name}
                    sessions={inst.sessions}
                    historyCount={historyCount}
                    expanded={expanded}
                    setExpanded={setExpanded}
                    focusSessionId={focusSessionId}
                    focusRunId={focusRunId}
                    pinnedSession={
                      focusPin && focusPin.agentId === agent.id && focusPin.instanceId === inst.id
                        ? focusPin.item
                        : null
                    }
                    onPendingToTasks={onPendingToTasks}
                    showToast={showToast}
                    canResume={caps?.can_resume_session.supported ?? false}
                    resumeNote={caps?.can_resume_session.note ?? ""}
                    canFocus={caps?.can_focus_window.supported ?? false}
                  />
                </div>
              )}
            </div>
            );
          })}
          {showUnassigned && (
            <div className="tree-instance">
              <div className="tree-row unassigned-head" title="事件未携带实例信息，保持真实关系">
                <CircleSlash size={11} />
                <span className="tree-inst-key">未关联实例</span>
                <span className="tree-meta">
                  {Math.max(
                    agent.unassignedSessions.length,
                    pinnedUnassigned ? 1 : 0,
                    unassignedLive + unassignedHistoryCount,
                  )}{" "}
                  会话
                </span>
              </div>
              <SessionList
                ownerKey={`${agent.id}/unassigned`}
                sourceId={agent.id}
                instanceId={null}
                agentId={agent.id}
                agentName={agent.name}
                sessions={agent.unassignedSessions}
                historyCount={unassignedHistoryCount}
                expanded={expanded}
                setExpanded={setExpanded}
                focusSessionId={focusSessionId}
                focusRunId={focusRunId}
                pinnedSession={
                  focusPin && focusPin.agentId === agent.id && focusPin.instanceId === null
                    ? focusPin.item
                    : null
                }
                onPendingToTasks={onPendingToTasks}
                showToast={showToast}
                canResume={caps?.can_resume_session.supported ?? false}
                resumeNote={caps?.can_resume_session.note ?? ""}
                canFocus={caps?.can_focus_window.supported ?? false}
              />
            </div>
          )}
          {historyGroups.error && (
            <div className="empty-hint error-text" role="status">
              历史入口读取失败：{historyGroups.error}
              <button className="btn sm" onClick={historyGroups.reload}>
                重试
              </button>
            </div>
          )}
          {historyGroups.truncated && (
            // P2-02：截断不只提示，还给出可操作出口——搜索不依赖分组，可访问全部历史。
            <div className="empty-hint">
              历史实例过多，列表仅显示部分实例（前 {historyGroups.items.length} 个分组），
              可用搜索访问全部历史
              <button
                type="button"
                className="btn sm"
                aria-label="搜索历史记录"
                onClick={onRequestSearchFocus}
              >
                搜索历史记录
              </button>
            </div>
          )}
          {historyGroups.loading && !agent.connected && displayInstances.length === 0 && (
            <div className="empty-hint">正在读取历史入口…</div>
          )}
        </div>
      )}
    </div>
  );
}
