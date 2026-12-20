//! AgentPanel 共享类型、常量与纯工具（自 AgentPanel.tsx 原样拆出）。

import { type StatusTone } from "../../ui";
import { type AgentHistorySession, type AgentRun, type DiscoveredAgent } from "../../../lib/bridge";
import { type LiveState, type TreeAgent, type TreeRun, type TreeSession } from "../../../lib/agentTree";

export const HEALTH_LABELS: Record<string, string> = {
  live: "实时连接",
  "recent-event": "真实事件已验证",
  "recent-unconfigured": "有事件 · 未配置",
  stale: "已过期",
  "transport-verified": "待真实事件",
  "awaiting-first-event": "待事件",
  // 只有自测/旧版本写入的 verified 位，没有任何 origin=real 事件
  "self-test-only": "仅自测",
  "history-only": "历史记录",
  "no-events": "无事件",
  disabled: "已禁用",
  unregistered: "未注册",
};

export function healthTone(state: string): StatusTone {
  if (state === "live" || state === "recent-event") return "success";
  if (state === "recent-unconfigured" || state === "stale") return "warning";
  if (
    state === "transport-verified" ||
    state === "awaiting-first-event" ||
    state === "self-test-only"
  ) {
    return "info";
  }
  return "neutral";
}

export const NO_EVENT_BADGE_STATES = new Set([
  "transport-verified",
  "awaiting-first-event",
  "self-test-only",
  "no-events",
  "unregistered",
]);

export const HEALTH_DETAILS: Record<string, string> = {
  live: "已连接并在时效窗口内持续收到宿主真实事件",
  "recent-event": "在时效窗口内收到过宿主真实事件",
  "recent-unconfigured": "在时效窗口内收到过真实事件，但当前未写入 Task Dock 配置",
  stale: "曾收到真实事件，但已超出时效窗口，不代表当前仍连接",
  "transport-verified": "自测事件已写入数据库，尚未收到宿主真实事件",
  "awaiting-first-event": "接入配置已写入，但尚未收到任何事件",
  "self-test-only": "仅有自测或旧版验证记录，没有宿主真实事件",
  "history-only": "仅有历史接入记录，当前无可用证据",
  "no-events": "未收到任何事件，接入状态未知",
  disabled: "来源已禁用，不再接收事件",
  unregistered: "尚未注册到 Task Dock",
};

export function matchesSource(query: string, name: string, id: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${name} ${id}`.toLowerCase().includes(q);
}

export function sessionMatchesQuery(session: TreeSession, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  return (
    session.title.toLowerCase().includes(q) ||
    session.externalId.toLowerCase().includes(q) ||
    session.runs.some((run) => run.taskTitle.toLowerCase().includes(q))
  );
}

export const HISTORY_PAGE = 10;

export const LIVE_RUN_PAGE = 50;

export const LIVE_SESSION_PAGE = 20;

export const FAILED_RECENT_MS = 60 * 60 * 1000;

export function isLiveTreeRun(run: TreeRun): boolean {
  if (run.status === "running" || run.status === "waiting") return true;
  if (run.status === "failed" || run.status === "disconnected") {
    const at = new Date(run.updatedAt).getTime();
    return Number.isFinite(at) && Date.now() - at <= FAILED_RECENT_MS;
  }
  return false;
}

export function toTreeRun(run: AgentRun): TreeRun {
  return {
    id: run.id,
    externalRunId: run.external_run_id,
    taskTitle: run.task_title,
    status: run.status,
    startedAt: run.started_at,
    endedAt: run.ended_at,
    updatedAt: run.updated_at,
    pending: run.pending_items,
  };
}

export function toTreeSession(session: AgentHistorySession): TreeSession {
  const liveState = session.live_state;
  return {
    id: session.id,
    externalId: session.external_id,
    title: session.title,
    status: session.status,
    lastSeen: session.last_seen_at,
    runs: [],
    liveState: liveState && ["failed", "waiting", "running", "disconnected"].includes(liveState)
      ? liveState as LiveState
      : "idle",
    liveRunCount: session.live_run_count ?? 0,
  };
}

export const KIND_LABELS: Record<string, string> = {
  transport: "官方 Hooks",
  hooks: "官方 Hooks",
  plugin: "插件桥接",
  discovery: "安装发现",
  manual: "手动",
  mock: "模拟",
  stub: "未验证",
};

export const MONITOR_FILTERS = [
  { id: "attention", labelKey: "agent.ui.filter.attention" },
  { id: "all", labelKey: "agent.ui.all" },
] as const;

export type Section = "monitor" | "stats" | "onboard" | "access";

export type ScanState =
  | { status: "idle" }
  | { status: "scanning"; previous: DiscoveredAgent[] | null }
  | { status: "success"; data: DiscoveredAgent[] }
  | { status: "error"; message: string; previous: DiscoveredAgent[] | null };

export const AGENT_SECTION_DEFAULTS = { discovery: true, bridge: false, custom: false } as const;

export type AgentSectionId = keyof typeof AGENT_SECTION_DEFAULTS;

export const AGENT_SECTIONS_KEY = "taskdock.agent.sections.v1";

export function findSessionInTree(
  tree: TreeAgent[],
  sessionId: string,
): { agentId: string; instanceId: string | null; session: TreeSession } | null {
  for (const agent of tree) {
    for (const inst of agent.instances) {
      const session = inst.sessions.find((s) => s.id === sessionId);
      if (session) return { agentId: agent.id, instanceId: inst.id, session };
    }
    const unassigned = agent.unassignedSessions.find((s) => s.id === sessionId);
    if (unassigned) return { agentId: agent.id, instanceId: null, session: unassigned };
  }
  return null;
}

export function toastNavResult(showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void, r: { success: boolean; reason?: string; fallback_used: boolean; verification_level: string }, name: string) {
  const v = r.verification_level === "window-confirmed" ? "已确认窗口"
    : r.verification_level === "process-spawned" ? "进程已启动"
    : r.verification_level === "launch-requested" ? "已请求启动"
    : r.verification_level === "delegated" ? "已交系统处理"
    : r.verification_level === "requested-unverified" ? "已请求，未核实"
    : "";
  if (!r.success) {
    showToast(`「${name}」${r.reason ?? "操作失败"}`, { kind: "error" });
    return;
  }
  showToast(`「${name}」${v}${r.fallback_used ? `（降级：${r.reason ?? ""}）` : ""}`, { kind: "success" });
}

export const PRESET_SOURCE_IDS = new Set([
  "mock", "codex", "trae", "workbuddy", "qoder",
  "deepseek-harness", "opencode", "zcode", "bridge",
]);
