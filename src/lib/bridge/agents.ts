//! agents 域的 IPC 封装：Agent 运行时、历史、来源/适配器。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { AgentOperation, AgentOperationChangeEvent, AgentOperationCursor, AgentOperationSync, AgentSnapshot, AgentHistorySession, AgentHistorySessionsPage, AgentHistoryRunsPage, AgentHistoryGroups, AgentHistorySessionsQuery, DiscoveredAgent, AgentEventPage, RetentionReport, AgentChangedEvent, PlanningProjectStatus, PlanningFeatureStatus, AgentAccessData } from "../contracts/models";
// ── Agent ──
export const agentSnapshot = () => invoke<AgentSnapshot>("agent_snapshot");

/**
 * 历史会话分页（P1-02）：独立 COUNT + keyset 游标，不受实时快照上限影响。
 * 展开历史分区、加载更多、搜索历史时调用；实时刷新仍走 `agentSnapshot`。
 */
export const agentHistorySessions = (query: AgentHistorySessionsQuery = {}) =>
  invoke<AgentHistorySessionsPage>("agent_history_sessions", { query });

/** 会话轮次按需分页：展开会话后再加载，避免一次拉全部历史轮次。 */
export const agentHistoryRuns = (
  sessionId: string,
  cursor?: string | null,
  limit = 10,
  includeLive = false,
  liveOnly = false,
) =>
  invoke<AgentHistoryRunsPage>("agent_history_runs", {
    sessionId,
    cursor: cursor ?? undefined,
    limit,
    includeLive: includeLive || undefined,
    liveOnly: liveOnly || undefined,
  });

/** 按会话行 ID 精确定位（通知跳转/深链）。 */
export const agentHistorySession = (sessionId: string) =>
  invoke<AgentHistorySession | null>("agent_history_session", { sessionId });

/** 历史入口分组：一次聚合查询某来源下每个真实实例/未关联实例的历史数量。 */
export const agentHistoryGroups = (query: { sourceId?: string; includeLive?: boolean } = {}) =>
  invoke<AgentHistoryGroups>("agent_history_groups", { query });

// 动态来源注册
export const createSource = (id: string, displayName: string, adapter?: string, homepage?: string, note?: string, icon?: string) =>
  invoke<void>("create_source", { id, displayName, adapter, homepage, note, icon });

export const updateSource = (id: string, patch: { displayName?: string; homepage?: string; note?: string; icon?: string; hidden?: boolean }) =>
  invoke<void>("update_source", { id, ...patch });

export const deleteSource = (id: string, alsoDeleteData = false) =>
  invoke<void>("delete_source", { id, alsoDeleteData });

// 自动发现 + 接入向导
export const discoveryScan = () => invoke<DiscoveredAgent[]>("discovery_scan");

export const adapterList = () =>
  invoke<{ id: string; display_name: string; transport_kind: string; docs_url: string }[]>("adapter_list");

export const adapterPreview = (adapterId: string) =>
  invoke<Record<string, unknown>>("adapter_preview", { adapterId });

export const adapterInstall = (adapterId: string) =>
  invoke<Record<string, unknown>>("adapter_install", { adapterId });

export const adapterVerify = (adapterId: string) =>
  invoke<Record<string, unknown>>("adapter_verify", { adapterId });

export const adapterUninstall = (adapterId: string) =>
  invoke<Record<string, unknown>>("adapter_uninstall", { adapterId });

export const adapterStatus = (adapterId: string) =>
  invoke<Record<string, unknown>>("adapter_status", { adapterId });

export const codexHooksStatus = () =>
  invoke<{ installed: boolean; hooks_path: string; script_path: string; codex_home: string }>(
    "codex_hooks_status",
  );

export const codexHooksInstall = () => invoke<Record<string, unknown>>("codex_hooks_install");

export const codexHooksUninstall = () => invoke<Record<string, unknown>>("codex_hooks_uninstall");

export const listAgentEvents = (
  limit = 100,
  opts: { sourceId?: string; since?: string; before?: string } = {},
) =>
  invoke<AgentEventPage>("list_agent_events", {
    limit,
    sourceId: opts.sourceId,
    since: opts.since,
    before: opts.before,
  });

export const getAgentInboxDir = () => invoke<string>("get_agent_inbox_dir");

export const agentRetentionStatus = () => invoke<Record<string, unknown>>("agent_retention_status");

export const agentRetentionRun = () => invoke<RetentionReport>("agent_retention_run");

export const agentArchiveList = () =>
  invoke<{ name: string; path: string; size: number; modified?: string }[]>("agent_archive_list");

export const agentInboxRetry = () => invoke<number>("agent_inbox_retry");

/**
 * 归一化 agent-changed 载荷（运行时校验，不依赖 TS 断言）。
 * - 非对象 / null / 数组 / `sources` 或 `source_id` 类型非法 → 返回 null（调用方应忽略，
 *   不抛 TypeError、不刷新）。
 * - 缺少可选字段（`states`、`batch`、`changed` 等）→ 补默认值，仍视为合法事件。
 * - 缺少 `sources` 但有 `source_id` → `sources=[source_id]`。
 * - 仅有 `stale_cleanup` 的旧载荷 → 规范为全局事件（`sources=[]`、`changed=true`），
 *   由所有历史分区与实时摘要刷新消费，不误报为任务成功/失败。
 */
export function normalizeAgentChangedPayload(
  payload: unknown,
): AgentChangedEvent | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const raw = payload as Record<string, unknown>;
  const hasSignal =
    "changed" in raw ||
    "stale_cleanup" in raw ||
    "states" in raw ||
    "sources" in raw ||
    "source_id" in raw ||
    "session_id" in raw;
  if (!hasSignal) return null;
  if (
    "sources" in raw &&
    raw.sources !== undefined &&
    !Array.isArray(raw.sources)
  ) {
    return null;
  }
  if (
    "source_id" in raw &&
    raw.source_id !== undefined &&
    typeof raw.source_id !== "string"
  ) {
    return null;
  }
  if (
    "session_id" in raw &&
    raw.session_id !== undefined &&
    typeof raw.session_id !== "string"
  ) {
    return null;
  }
  if (
    "states" in raw &&
    raw.states !== undefined &&
    (typeof raw.states !== "object" || raw.states === null || Array.isArray(raw.states))
  ) {
    return null;
  }
  if (
    "stale_cleanup" in raw &&
    raw.stale_cleanup !== undefined &&
    typeof raw.stale_cleanup !== "number"
  ) {
    return null;
  }
  const sources: string[] = Array.isArray(raw.sources)
    ? (raw.sources as unknown[]).filter(
        (s): s is string => typeof s === "string",
      )
    : typeof raw.source_id === "string" && raw.source_id
      ? [raw.source_id]
      : [];
  const sourceId =
    typeof raw.source_id === "string" && raw.source_id
      ? raw.source_id
      : (sources[0] ?? "");
  const states: Record<string, number> = {};
  if (raw.states && typeof raw.states === "object" && !Array.isArray(raw.states)) {
    for (const [k, v] of Object.entries(raw.states as Record<string, unknown>)) {
      if (typeof v === "number") states[k] = v;
    }
  }
  const staleCleanup =
    typeof raw.stale_cleanup === "number" ? raw.stale_cleanup : undefined;
  const batch =
    typeof raw.batch === "number"
      ? raw.batch
      : (staleCleanup ?? sources.length);
  return {
    source_id: sourceId,
    sources,
    session_id: typeof raw.session_id === "string" ? raw.session_id : "",
    run_id:
      typeof raw.run_id === "string" || raw.run_id === null
        ? (raw.run_id as string | null)
        : null,
    state: typeof raw.state === "string" ? raw.state : null,
    states,
    batch,
    changed: raw.changed === false ? false : true,
    deduplicated: raw.deduplicated === true,
    late: raw.late === true,
    ...(staleCleanup !== undefined ? { stale_cleanup: staleCleanup } : {}),
  };
}

export const onAgentChanged = (cb: (payload: AgentChangedEvent) => void): Promise<UnlistenFn> =>
  listen<unknown>("agent-changed", (e) => {
    const normalized = normalizeAgentChangedPayload(e.payload);
    if (normalized) cb(normalized);
  });

export const onAgentRetention = (cb: (payload: RetentionReport) => void): Promise<UnlistenFn> =>
  listen<RetentionReport>("agent-retention", (e) => cb(e.payload));

/** 规划中心展示辅助：功能状态 → 中文标签（与 featureCatalog 状态语义相互独立）。 */
export const PLANNING_FEATURE_STATUS_LABELS: Record<PlanningFeatureStatus, string> = {
  planned: "待开发",
  in_progress: "开发中",
  review: "待验收",
  completed: "已完成",
  blocked: "受阻",
  paused: "已暂停",
};

export const PLANNING_PROJECT_STATUS_LABELS: Record<PlanningProjectStatus, string> = {
  planning: "规划中",
  in_progress: "进行中",
  paused: "已暂停",
  completed: "已完成",
};

export const agentAccessStatus = () => invoke<AgentAccessData>("agent_access_status", {});

export const agentAccessInit = (path?: string, name?: string) =>
  invoke<AgentAccessData>("agent_access_init", { path, name });

export const agentAccessManifest = () => invoke<AgentAccessData>("agent_access_manifest", {});

export const agentAccessExport = () => invoke<AgentAccessData>("agent_access_export", {});

export const agentAccessScan = () => invoke<AgentAccessData>("agent_access_scan", {});

export const agentAccessSyncStatus = () => invoke<AgentAccessData>("agent_access_sync_status", {});

export const agentAccessConflicts = () => invoke<AgentAccessData>("agent_access_conflicts", {});

export const agentAccessConflictDetail = (conflictId: string) =>
  invoke<AgentAccessData>("agent_access_conflict_detail", { conflictId });

/**
 * 冲突解决方式。与 Rust `sync::resolve_conflict` 的枚举严格一致：
 * db = 保留 TaskDock 数据，file = 接受外部文件，dismiss = 暂时忽略。
 */
export type ConflictResolution = "db" | "file" | "dismiss";

export const agentAccessResolveConflict = (
  conflictId: string,
  resolution: ConflictResolution,
) => invoke<AgentAccessData>("agent_access_resolve_conflict", { conflictId, resolution });

export const agentAccessImportRequests = (params?: { status?: string }) =>
  invoke<AgentAccessData>("agent_access_import_requests", params ?? {});

export const agentAccessImportApprove = (requestId: string, note?: string) =>
  invoke<AgentAccessData>("agent_access_import_approve", { requestId, note });

export const agentAccessImportReject = (requestId: string, reason?: string) =>
  invoke<AgentAccessData>("agent_access_import_reject", { requestId, reason });

export const agentAccessImportPolicies = () =>
  invoke<AgentAccessData>("agent_access_import_policies", {});

export const agentAccessImportPolicySet = (params: {
  relDir: string;
  mode: "off" | "review" | "trusted";
  agentRowId?: string;
  capabilities?: string[];
  projectId?: string;
}) => invoke<AgentAccessData>("agent_access_import_policy_set", params);

export const agentAccessImportPolicyRemove = (authorizationId: string) =>
  invoke<AgentAccessData>("agent_access_import_policy_remove", { authorizationId });

export const agentAccessActivity = (params: {
  agentId?: string;
  interface?: string;
  since?: string;
  limit?: number;
  offset?: number;
}) => invoke<AgentAccessData>("agent_access_activity", params);

export const agentAccessHandoffs = (params: {
  status?: string;
  projectId?: string;
  limit?: number;
  offset?: number;
}) => invoke<AgentAccessData>("agent_access_handoffs", params);

export const agentAccessHandoffDetail = (handoffId: string) =>
  invoke<AgentAccessData>("agent_access_handoff_detail", { handoffId });

export const agentAccessHandoffTransition = (
  handoffId: string,
  action: "accept" | "reject" | "complete" | "cancel",
  baseRevision: number,
  reason?: string,
) =>
  invoke<AgentAccessData>("agent_access_handoff_transition", {
    handoffId,
    action,
    baseRevision,
    reason,
  });

export const agentAccessReports = (params: {
  agentId?: string;
  handoffId?: string;
  limit?: number;
  offset?: number;
}) => invoke<AgentAccessData>("agent_access_reports", params);

export const agentAccessAgents = () => invoke<AgentAccessData>("agent_access_agents", {});

export const agentAccessPermissions = (agentRowId: string) =>
  invoke<AgentAccessData>("agent_access_permissions", { agentRowId });

export const agentAccessGrant = (agentRowId: string, capability: string, resourceId = "") =>
  invoke<AgentAccessData>("agent_access_grant", { agentRowId, capability, resourceId });

export const agentAccessRevoke = (agentRowId: string, capability: string, resourceId = "") =>
  invoke<AgentAccessData>("agent_access_revoke", { agentRowId, capability, resourceId });

export const agentAccessContext = (params: {
  projectId?: string;
  task?: string;
  taskId?: string;
  budgetTokens?: number;
  format?: "markdown" | "json";
}) => invoke<AgentAccessData>("agent_access_context", params);

export const agentAccessConfigInfo = () => invoke<AgentAccessData>("agent_access_config_info", {});

export const agentMcpAuditPrune = (metadataDays?: number, payloadDays?: number) =>
  invoke<{
    deletedRows: number;
    clearedPayloads: number;
    replayableRows: number;
    metadataCutoff: string;
    payloadCutoff: string;
  }>("mcp_audit_prune", { metadataDays, payloadDays });

export const AGENT_OPERATION_CHANGED_EVENT = "agent-operation-changed";

export const onAgentOperationChanged = (
  cb: (payload: AgentOperationChangeEvent) => void,
): Promise<UnlistenFn> =>
  listen<AgentOperationChangeEvent>(AGENT_OPERATION_CHANGED_EVENT, (e) => cb(e.payload));

export const onAgentOperationsDirty = (wake: () => void): Promise<UnlistenFn> =>
  listen<null>("agent-operations-dirty", wake);

/** 游标增量同步：只读取游标之后的变更，不重复全量拉取。 */
export const agentOperationsSync = (cursor: AgentOperationCursor | null, limit = 50) =>
  invoke<AgentOperationSync>("agent_operations_sync", { cursor, limit });

export const agentOperationsActive = (params?: {
  projectId?: string;
  resourceKind?: string;
  resourceId?: string;
  limit?: number;
}) => invoke<{ items: AgentOperation[]; count: number }>("agent_operations_active", params ?? {});

export const agentOperationsList = (params?: {
  agentId?: string;
  resourceKind?: string;
  status?: string;
  since?: string;
  until?: string;
  limit?: number;
  offset?: number;
}) =>
  invoke<{
    items: AgentOperation[];
    page: { limit: number; offset: number; total: number; has_more?: boolean; hasMore?: boolean };
  }>("agent_operations_list", params ?? {});
