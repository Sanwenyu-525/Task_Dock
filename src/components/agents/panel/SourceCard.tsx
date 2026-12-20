//! 自 AgentPanel.tsx 原样拆出的子组件：SourceCard。

import { useState } from "react";
import { Power, PowerOff, CheckCircle2, AlertTriangle, ShieldQuestion, PlugZap, Trash2, ChevronRight, ChevronDown, Activity, CircleSlash } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { AgentIcon, StatusBadge } from "../../ui";
import { setSourceEnabled, type DiscoveredAgent } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { formatDue, formatRelative } from "../../../lib/format";
import { HEALTH_LABELS, healthTone, NO_EVENT_BADGE_STATES, HEALTH_DETAILS, KIND_LABELS } from "./shared";

export function SourceCard({
  agent,
  onConnect,
  onVerify,
  onUninstall,
  onChanged,
  showToast,
}: {
  agent: DiscoveredAgent;
  onConnect: () => void;
  onVerify: () => Promise<void>;
  onUninstall: () => Promise<void>;
  onChanged: () => Promise<void>;
  showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void;
}) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [busy, setBusy] = useState<"verify" | "toggle" | "uninstall" | null>(null);
  const detailId = `agent-source-detail-${agent.source_id}`;
  const canInstall = agent.transport_kind !== "manual" && agent.transport_kind !== "discovery";
  const healthLabel = HEALTH_LABELS[agent.health_state] ?? agent.health_state;
  const healthDetail = HEALTH_DETAILS[agent.health_state] ?? "无额外状态说明";
  const eventsText =
    agent.supported_events.length > 0
      ? agent.supported_events.join(" · ")
      : agent.transport_kind === "discovery"
        ? "无自动事件通道（仅进程识别）"
        : "通用 HTTP / 文件投递";
  const badgeIcon =
    agent.health_state === "live" || agent.health_state === "recent-event" ? (
      <CheckCircle2 size={11} />
    ) : agent.health_state === "stale" ? (
      <AlertTriangle size={11} />
    ) : agent.health_state === "disabled" ? (
      <CircleSlash size={11} />
    ) : agent.health_state === "no-events" ||
      agent.health_state === "unregistered" ||
      agent.health_state === "history-only" ? (
      <ShieldQuestion size={11} />
    ) : (
      <Activity size={11} />
    );

  async function toggleEnabled() {
    setBusy("toggle");
    try {
      await setSourceEnabled(agent.source_id, !agent.enabled);
      await onChanged();
    } catch (e) {
      showToast(`更新接入开关失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setBusy(null);
    }
  }
  async function verify() {
    setBusy("verify");
    try {
      await onVerify();
    } finally {
      setBusy(null);
    }
  }
  async function uninstall() {
    setBusy("uninstall");
    try {
      await onUninstall();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={`discovery-card surface-card ${agent.installed ? "" : "not-installed"}`}>
      {/* 名称与徽标都可换行：空间不足时徽标整体换行，不截断名称 */}
      <div className="source-head">
        <span className="source-name" data-tip={agent.display_name}>
          <AgentIcon size={13} /> {agent.display_name}
        </span>
        <StatusBadge
          tone={healthTone(agent.health_state)}
          size="md"
          icon={badgeIcon}
          className="health-badge"
          dataTip={healthDetail}
        >
          {healthLabel}
        </StatusBadge>
      </div>

      {/* 第一层：安装状态 / 运行实例 / 最近真实事件（自然高度，不内部滚动） */}
      <div className="discovery-body">
        <div className="discovery-facts">
          <span>{agent.installed ? "已安装" : "未安装"}</span>
          <span>运行实例 {agent.running_instances.length}</span>
          {/* 有真实事件才在默认层显示时间；徽标已表达「尚无真实事件」时不重复同一句 */}
          {agent.last_real_event_at ? (
            <span className="fact-strong">最近真实事件 {formatRelative(agent.last_real_event_at)}</span>
          ) : NO_EVENT_BADGE_STATES.has(agent.health_state) ? null : (
            <span className="fact-muted">尚无真实事件</span>
          )}
        </div>
      </div>

      {/* 第二层：主操作（接入）· 次要（验证）· 启用禁用 · 详情；两两成组，换行时整组下移 */}
      <div className="source-actions">
        <div className="source-action-group">
          {canInstall && (
            <button
              className="btn sm primary"
              aria-label={`${agent.configured ? "重新接入" : "接入"} ${agent.display_name}`}
              onClick={onConnect}
              disabled={!agent.installed || busy !== null}
            >
              <PlugZap size={12} />
              {agent.configured ? "重新接入" : "接入"}
            </button>
          )}
          {agent.configured && agent.transport_kind !== "manual" && (
            <button
              className="btn sm"
              aria-label={`验证 ${agent.display_name} 的自测链路`}
              onClick={verify}
              disabled={busy !== null}
            >
              {busy === "verify" ? <Spinner size={12} /> : null}
              {busy === "verify" ? "验证中…" : "验证"}
            </button>
          )}
        </div>
        <div className="source-action-group">
          {agent.registered && (
            <button
              className="btn sm source-action-toggle"
              aria-label={`${agent.enabled ? "禁用" : "启用"} ${agent.display_name}`}
              onClick={toggleEnabled}
              disabled={busy !== null}
            >
              {busy === "toggle" ? (
                <Spinner size={12} />
              ) : agent.enabled ? (
                <PowerOff size={12} />
              ) : (
                <Power size={12} />
              )}
              {agent.enabled ? "禁用" : "启用"}
            </button>
          )}
          <button
            className="btn sm source-detail-toggle"
            aria-expanded={detailOpen}
            aria-controls={detailId}
            onClick={() => setDetailOpen((v) => !v)}
          >
            {detailOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />} 详情
          </button>
        </div>
      </div>

      {/* 第三层：展开后的完整证据 */}
      {detailOpen && (
        <div className="discovery-detail" id={detailId}>
          <div className="discovery-detail-row">
            <span className="discovery-detail-label">健康状态</span>
            <span className="discovery-detail-value">{healthDetail}</span>
          </div>
          <div className="discovery-detail-row">
            <span className="discovery-detail-label">版本</span>
            <span className="discovery-detail-value">{agent.version ?? "未识别"}</span>
          </div>
          <div className="discovery-detail-row">
            <span className="discovery-detail-label">接入方式</span>
            <span className="discovery-detail-value">
              {KIND_LABELS[agent.transport_kind] ?? agent.transport_kind}
            </span>
          </div>
          <div className="discovery-detail-row">
            <span className="discovery-detail-label">Hooks 配置</span>
            <span className="discovery-detail-value">
              {agent.configured ? "已写入（Task Dock 管理）" : "未写入"}
              {agent.transport_verified ? " · 自测通道通过" : ""}
            </span>
          </div>
          {agent.config_homes.length > 0 && (
            <div className="discovery-detail-row">
              <span className="discovery-detail-label">配置目录</span>
              <span className="discovery-detail-value"><code>{agent.config_homes[0]}</code></span>
            </div>
          )}
          <div className="discovery-detail-row">
            <span className="discovery-detail-label">事件类型</span>
            <span className="discovery-detail-value">{eventsText}</span>
          </div>
          <div className="discovery-detail-row">
            <span className="discovery-detail-label">最近事件</span>
            <span className="discovery-detail-value">
              {agent.last_event_at
                ? `含自测/手动：${formatRelative(agent.last_event_at)}（${formatDue(agent.last_event_at)}）`
                : "尚未收到任何事件"}
              {agent.last_real_event_at
                ? ` · 真实：${formatRelative(agent.last_real_event_at)}（${formatDue(agent.last_real_event_at)}）`
                : ""}
            </span>
          </div>
          {agent.limitations.length > 0 && (
            <div className="discovery-limits">
              <AlertTriangle size={11} />
              <span>{agent.limitations.join("；")}</span>
            </div>
          )}
          {agent.configured && canInstall && (
            <button className="btn sm danger" onClick={uninstall} disabled={busy !== null}>
              {busy === "uninstall" ? <Spinner size={12} /> : <Trash2 size={12} />}
              {busy === "uninstall" ? "卸载中…" : "卸载钩子"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
