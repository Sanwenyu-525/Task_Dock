//! 右栏：Server 详情。头部为状态/启停/操作，下方按 SectionTabs 分区：
//! 概览 / Tools / Resources / Prompts / 调试与调用历史。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Database,
  History,
  Info,
  MessageSquare,
  Pencil,
  Plug,
  Trash2,
  Wrench,
  Zap,
} from "lucide-react";
import {
  capabilityMcpCalls,
  type ExternalMcpServer,
  type McpCallPage,
  type McpConnectionReport,
} from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { SectionTabs, StatusBadge, Switch, type StatusTone } from "../../ui";
import McpOverviewTab from "./McpOverviewTab";
import McpToolsTab from "./McpToolsTab";
import McpResourcesTab from "./McpResourcesTab";
import McpPromptsTab from "./McpPromptsTab";
import McpHistoryTab from "./McpHistoryTab";

type TabId = "overview" | "tools" | "resources" | "prompts" | "history";

interface McpDetailPanelProps {
  active: boolean;
  server: ExternalMcpServer;
  busy: boolean;
  testReport: McpConnectionReport | null;
  onTest: () => void;
  onEdit: () => void;
  onExport: () => void;
  onDelete: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  onToggleAllowHighRisk: (allow: boolean) => void;
}

const PAGE_SIZE = 20;

function statusTone(status: ExternalMcpServer["status"], enabled: boolean): StatusTone {
  if (!enabled || status === "disabled") return "neutral";
  if (status === "ok") return "success";
  if (status === "failed") return "danger";
  return "neutral";
}

export default function McpDetailPanel({
  active, server,
  busy,
  testReport,
  onTest,
  onEdit,
  onExport,
  onDelete,
  onToggleEnabled,
  onToggleAllowHighRisk,
}: McpDetailPanelProps) {
  const { t } = useLocale();
  const [tab, setTab] = useState<TabId>("overview");
  const [calls, setCalls] = useState<McpCallPage | null>(null);
  const [callsLoading, setCallsLoading] = useState(false);

  const generation = useRef(0);
  const disabled = !server.enabled || server.status === "disabled";

  const loadCalls = useCallback(
    async (offset: number) => {
      const request = ++generation.current;
      setCallsLoading(true);
      try {
        const page = await capabilityMcpCalls(server.id, offset, PAGE_SIZE);
        if (generation.current !== request || page.items.some(row => row.serverId !== server.id)) return;
        setCalls((current) =>
          offset === 0 ? page : { ...page, items: [...(current?.items ?? []), ...page.items] },
        );
      } catch {
        if (request === generation.current) setCalls(null);
      } finally {
        if (request === generation.current) setCallsLoading(false);
      }
    },
    [server.id],
  );

  useEffect(() => {
    if (active && tab === "history") void loadCalls(0);
    return () => { generation.current++; };
  }, [active, tab, loadCalls]);

  const invalidateCalls = useCallback(() => setCalls(null), []);
  const loadMore = useCallback(() => {
    if (!calls?.hasMore || callsLoading) return;
    void loadCalls(calls.items.length);
  }, [calls, callsLoading, loadCalls]);

  const tools = testReport?.tools ?? server.tools;
  const resources = testReport?.resources ?? server.resources;
  const prompts = testReport?.prompts ?? server.prompts;

  const tabs: { id: TabId; label: string; icon: typeof Wrench }[] = [
    { id: "overview", label: t("cap.mcp.tab.overview"), icon: Info },
    { id: "tools", label: t("cap.mcp.tools"), icon: Wrench },
    { id: "resources", label: t("cap.mcp.resources"), icon: Database },
    { id: "prompts", label: t("cap.mcp.prompts"), icon: MessageSquare },
    { id: "history", label: t("cap.mcp.tab.history"), icon: History },
  ];

  return (
    <div className="cap-col mcp-detail">
      <div className="cap-toolbar">
        <strong className="cap-list-title">{server.name}</strong>
        <StatusBadge tone={statusTone(server.status, server.enabled)} size="sm">
          {t(
            `cap.mcp.status.${disabled ? "disabled" : server.status}` as
              | "cap.mcp.status.unknown"
              | "cap.mcp.status.ok"
              | "cap.mcp.status.failed"
              | "cap.mcp.status.disabled",
          )}
        </StatusBadge>
        <span className="cap-toolbar-spacer" />
        <Switch
          checked={server.enabled}
          label={t("cap.enabled")}
          disabled={busy}
          onChange={onToggleEnabled}
        />
        <Switch
          checked={server.allowHighRisk}
          label={t("cap.mcp.allowHighRisk")}
          disabled={busy}
          onChange={onToggleAllowHighRisk}
        />
      </div>

      {disabled ? (
        <div className="cap-warning mcp-disabled-banner" role="alert">
          <Plug size={13} aria-hidden="true" />
          <div>
            <strong>{t("cap.mcp.outcome.disabled")}</strong>
            <p className="cap-muted">{t("cap.mcp.disabledHint")}</p>
          </div>
        </div>
      ) : null}

      <div className="cap-inline">
        <button type="button" className="btn sm" disabled={busy || disabled} onClick={onTest}>
          <Zap size={12} /> {busy ? t("cap.mcp.testing") : t("cap.mcp.test")}
        </button>
        <button type="button" className="btn sm" onClick={onEdit}>
          <Pencil size={12} /> {t("cap.edit")}
        </button>
        <button type="button" className="btn sm" onClick={onExport}>
          {t("cap.export")}
        </button>
        <button type="button" className="btn sm" onClick={onDelete}>
          <Trash2 size={12} /> {t("cap.delete")}
        </button>
      </div>

      <SectionTabs
        items={tabs.map((item) => ({ id: item.id, label: item.label, icon: item.icon }))}
        activeId={tab}
        onChange={(id) => setTab(id as TabId)}
        aria-label={t("cap.mcp.detailTabs")}
        idPrefix="mcp-detail"
        size="sm"
      />

      <div
        id={`mcp-detail-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`mcp-detail-tab-${tab}`}
        className="mcp-tabpanel"
      >
        {tab === "overview" ? (
          <McpOverviewTab server={server} testReport={testReport} />
        ) : tab === "tools" ? (
          <McpToolsTab server={server} tools={tools} onCallCompleted={invalidateCalls} />
        ) : tab === "resources" ? (
          <McpResourcesTab resources={resources} />
        ) : tab === "prompts" ? (
          <McpPromptsTab prompts={prompts} />
        ) : (
          <McpHistoryTab calls={calls} loading={callsLoading} onLoadMore={loadMore} />
        )}
      </div>
    </div>
  );
}
