//! 概览 Tab：Server 元信息、能力数量、最近连接与安全说明。

import { ShieldAlert } from "lucide-react";
import type { ExternalMcpServer, McpConnectionReport } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { maskArgs } from "./format";
import JsonBlock from "./JsonBlock";
import { formatCapabilityTime } from "../formatTime";

interface McpOverviewTabProps {
  server: ExternalMcpServer;
  testReport: McpConnectionReport | null;
}

function isEmptyInfo(info: unknown): boolean {
  return (
    info === null ||
    info === undefined ||
    (typeof info === "object" && !Array.isArray(info) && Object.keys(info as object).length === 0)
  );
}

export default function McpOverviewTab({ server, testReport }: McpOverviewTabProps) {
  const { t } = useLocale();
  const resources = testReport?.resources ?? server.resources;
  const prompts = testReport?.prompts ?? server.prompts;
  const stale = server.status === "unknown" || (!server.lastConnectedAt && server.enabled);
  const serverInfo = testReport?.serverInfo ?? server.serverInfo;

  return (
    <div className="mcp-overview">
      {stale ? (
        <div className="cap-warning" role="status">
          <ShieldAlert size={13} aria-hidden="true" />
          <span>{t("cap.mcp.staleHint")}</span>
        </div>
      ) : null}

      <dl className="cap-kv">
        <dt>{t("cap.mcp.transport")}</dt>
        <dd>{server.transport}</dd>
        <dt>{t("cap.mcp.command")}</dt>
        <dd>{server.command || "—"}</dd>
        <dt>{t("cap.mcp.args")}</dt>
        <dd data-tip={t("cap.mcp.argsSecretHint")}>
          {maskArgs(server.args).join(" ") || "—"}
        </dd>
        <dt>{t("cap.mcp.env")}</dt>
        <dd>{server.env.map((entry) => entry.key).join(", ") || "—"}</dd>
        <dt>{t("cap.mcp.lastConnected")}</dt>
        <dd>{formatCapabilityTime(server.lastConnectedAt)}</dd>
        <dt>{t("cap.mcp.counts")}</dt>
        <dd>
          {t("cap.mcp.toolCount", { count: server.tools.length })} ·{" "}
          {t("cap.mcp.resourceCount", { count: resources.length })} ·{" "}
          {t("cap.mcp.promptCount", { count: prompts.length })}
        </dd>
      </dl>

      {server.lastError ? (
        <p className="cap-danger cap-muted">{server.lastError}</p>
      ) : null}

      <div className="cap-card">
        <div className="cap-card-title">{t("cap.mcp.serverInfo")}</div>
        {isEmptyInfo(serverInfo) ? (
          <p className="cap-muted">—</p>
        ) : (
          <JsonBlock code={typeof serverInfo === "string" ? serverInfo : JSON.stringify(serverInfo, null, 2)} />
        )}
      </div>

      <div className="cap-card">
        <div className="cap-card-title">
          <ShieldAlert size={13} /> {t("cap.mcp.securityNote")}
        </div>
        <p className="cap-muted">{t("cap.mcp.securityNoteBody")}</p>
      </div>
    </div>
  );
}
