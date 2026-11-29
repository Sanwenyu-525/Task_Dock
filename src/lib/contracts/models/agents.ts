//! 从 `models.ts` 拆出的Agent 实例、会话与通知契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface AgentSource {
  id: string;
  display_name: string;
  kind: string;
  enabled: boolean;
  verified: boolean;
  homepage: string;
  note: string;
  config: unknown;
}

export interface AgentInstance {
  id: string;
  source_id: string;
  instance_key: string;
  display_name: string;
  exe_path: string;
  first_seen_at: string;
  last_seen_at: string;
}

export interface AgentSession {
  id: string;
  source_id: string;
  external_id: string;
  title: string;
  status: string;
  first_seen_at: string;
  last_seen_at: string;
  last_run_id: string | null;
  /** 关联的 agent_instances 行 ID；未知为 null（UI 不得伪造实例） */
  instance_id?: string | null;
  /** 当前有效的真实轮次数；超出实时快照轮次上限时仍保留准确计数。 */
  live_run_count?: number;
}

export interface AgentRun {
  id: string;
  session_id: string;
  source_id: string;
  external_run_id: string | null;
  task_title: string;
  status: string;
  started_at: string;
  updated_at: string;
  ended_at: string | null;
  pending_items: string[];
  /** 关联的 agent_instances 行 ID；未知为 null */
  instance_id?: string | null;
}

export interface AgentSnapshot {
  sources: AgentSource[];
  instances: AgentInstance[];
  sessions: AgentSession[];
  runs: AgentRun[];
  /** 后端全量计数；明细仍有界，超限可经 keyset 分页继续查看。 */
  live_summary?: AgentLiveSummary;
}

export interface AgentLiveCounts {
  active_session_total: number;
  session_total: number;
  run_total: number;
  running: number;
  waiting: number;
  failed: number;
  disconnected: number;
}

export interface AgentLiveSummary extends AgentLiveCounts {
  by_source?: Record<string, AgentLiveCounts>;
  sessions_truncated: boolean;
  runs_truncated: boolean;
  next_cursor: string | null;
}

/**
 * 历史会话条目（P1-02 后端分页）。
 * 与 `AgentSession` 字段一致，额外给出该会话的真实轮次数 `run_count`；
 * 数据来自独立分页查询，不受实时快照 200 条上限影响。
 */
export interface AgentHistorySession extends AgentSession {
  run_count: number;
  /** 当前有效真实轮次的最差状态；历史会话为 null。 */
  live_state?: string | null;
  live_run_count?: number;
}

export interface AgentHistorySessionsPage {
  items: AgentHistorySession[];
  /** 当前筛选条件下的全库总数（与游标无关） */
  total: number;
  /** 下一页游标；null 表示没有更多 */
  next_cursor: string | null;
}

export interface AgentHistoryRunsPage {
  items: AgentRun[];
  total: number;
  next_cursor: string | null;
}

/** 历史入口分组：按真实 source/instance 聚合历史数量（不含实时会话）。 */
export interface AgentHistoryGroup {
  source_id: string;
  /** null = 未关联实例或实例行已失效 */
  instance_id: string | null;
  instance_key: string | null;
  display_name: string | null;
  count: number;
}

export interface AgentHistoryGroups {
  items: AgentHistoryGroup[];
  truncated: boolean;
}

/** 历史会话查询条件；未提供的字段表示不筛选。 */
export interface AgentHistorySessionsQuery {
  sourceId?: string;
  instanceId?: string;
  /** 只查未关联到任何已知实例的会话；与 instanceId 同时提供时以 instanceId 为准 */
  unassigned?: boolean;
  /** 会话状态（running/waiting/completed/failed/disconnected/idle） */
  status?: string;
  /** 会话标题 / external_id / 关联轮次任务标题 */
  keyword?: string;
  /** 按会话行 ID 精确查找（通知定位）；命中时忽略游标 */
  sessionId?: string;
  /**
   * 是否包含实时会话。默认 false：历史列表/COUNT 与实时树互斥；
   * 精确按会话 ID 定位由后端固定包含实时。
   */
  includeLive?: boolean;
  /** 仅查实时会话，用于从快照容量边界继续按 keyset 访问。 */
  liveOnly?: boolean;
  cursor?: string;
  /** 1..100，默认 20 */
  limit?: number;
}

export interface DiscoveredAgent {
  source_id: string;
  display_name: string;
  transport_kind: string;
  installed: boolean;
  version: string | null;
  install_paths: string[];
  config_homes: string[];
  install_method: string;
  running_instances: { pid: number; name: string; exe: string | null }[];
  capabilities: string[];
  supported_events: string[];
  docs_url: string;
  limitations: string[];
  registered: boolean;
  enabled: boolean;
  configured: boolean;
  verified: boolean;
  /** 传输通道自测通过（不代表第三方 Agent 真实接入） */
  transport_verified: boolean;
  /** 是否收到过真实（非自测）事件 */
  real_event_seen: boolean;
  last_event_at: string | null;
  /** 宿主真实触发（origin='real'）的最近事件；自测/手动上报不计入 */
  last_real_event_at: string | null;
  health_state: string;
  /** disabled | recent-event | channel-verified | unknown */
  connection_state: string;
}

export interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  ref_type: string | null;
  ref_id: string | null;
  occurrence: string | null;
  is_read: boolean;
  created_at: string;
}

export interface AgentEventRow {
  id: string;
  source_id: string;
  session_external_id: string;
  run_external_id: string | null;
  event_type: string;
  state: string;
  message: string | null;
  received_at: string;
  occurred_at?: string | null;
  transport?: string | null;
  evidence_type?: string | null;
}
