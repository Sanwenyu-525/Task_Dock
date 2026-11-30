//! 左栏：外部 MCP Server 列表（TaskDock 作为 Client）。
//!
//! 只展示连接状态、传输方式、命令摘要与最近错误；启停/编辑/删除等操作在详情栏与工具栏。

import { Plug, Plus } from "lucide-react";
import type { ExternalMcpServer } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { EmptyState, StatusBadge, type StatusTone } from "../../ui";

interface McpServerListProps {
  servers: ExternalMcpServer[];
  selectedId: string | null;
  loading: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
}

function statusTone(status: ExternalMcpServer["status"], enabled: boolean): StatusTone {
  if (!enabled || status === "disabled") return "neutral";
  if (status === "ok") return "success";
  if (status === "failed") return "danger";
  return "neutral";
}

export default function McpServerList({
  servers,
  selectedId,
  loading,
  onSelect,
  onAdd,
}: McpServerListProps) {
  const { t } = useLocale();

  return (
    <div className="cap-col">
      <div className="cap-col-head">
        <span>{t("cap.mcp.listTitle")}</span>
        <span className="cap-muted">{servers.length}</span>
      </div>

      {loading ? (
        <p className="cap-muted">{t("cap.mcp.loading")}</p>
      ) : servers.length === 0 ? (
        <EmptyState
          title={t("cap.mcp.empty")}
          hint={t("cap.mcp.emptyHint")}
          icon={<Plug size={18} />}
          action={
            <button type="button" className="btn sm primary" onClick={onAdd}>
              <Plus size={13} /> {t("cap.mcp.empty.action")}
            </button>
          }
        />
      ) : (
        <div className="cap-list">
          {servers.map((server) => {
            const disabled = !server.enabled || server.status === "disabled";
            return (
              <button
                key={server.id}
                type="button"
                className={`cap-list-item${server.id === selectedId ? " active" : ""}`}
                onClick={() => onSelect(server.id)}
              >
                <span className="cap-list-title">
                  <StatusBadge tone={statusTone(server.status, server.enabled)} size="sm">
                    {t(
                      `cap.mcp.status.${disabled ? "disabled" : server.status}` as
                        | "cap.mcp.status.unknown"
                        | "cap.mcp.status.ok"
                        | "cap.mcp.status.failed"
                        | "cap.mcp.status.disabled",
                    )}
                  </StatusBadge>
                  <span className="cap-ellipsis">{server.name}</span>
                </span>
                <span className="cap-list-meta cap-ellipsis">
                  {server.transport} · {server.command}
                </span>
                <span className="cap-list-meta cap-ellipsis">
                  {t("cap.mcp.toolCount", { count: server.tools.length })}
                </span>
                {server.lastError ? (
                  <span className="cap-list-meta cap-danger cap-ellipsis">{server.lastError}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
