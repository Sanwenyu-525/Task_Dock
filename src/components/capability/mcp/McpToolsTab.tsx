//! Tools Tab：左侧工具目录（风险标记），右侧工具调试器（请求/响应）。

import { useEffect, useMemo, useState } from "react";
import type { ExternalMcpServer, McpToolInfo } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { StatusBadge, type StatusTone } from "../../ui";
import McpCallDebugger from "./McpCallDebugger";

interface McpToolsTabProps {
  server: ExternalMcpServer;
  tools: McpToolInfo[];
  onCallCompleted: () => void;
}

const RISK_TONE: Record<McpToolInfo["riskLevel"], StatusTone> = {
  low: "success",
  medium: "warning",
  high: "danger",
  unknown: "neutral",
};

export default function McpToolsTab({ server, tools, onCallCompleted }: McpToolsTabProps) {
  const { t } = useLocale();
  const [selectedToolName, setSelectedToolName] = useState<string | null>(null);

  useEffect(() => {
    setSelectedToolName((current) =>
      current && tools.some((tool) => tool.name === current) ? current : tools[0]?.name ?? null,
    );
  }, [tools]);

  const selectedTool = useMemo(
    () => tools.find((tool) => tool.name === selectedToolName) ?? null,
    [tools, selectedToolName],
  );

  if (tools.length === 0) {
    return <p className="cap-muted">{t("cap.mcp.noTools")}</p>;
  }

  return (
    <div className="mcp-tools-grid">
      <div className="mcp-tool-list">
        {tools.map((tool) => (
          <button
            key={tool.name}
            type="button"
            className={`cap-list-item${tool.name === selectedToolName ? " active" : ""}`}
            onClick={() => setSelectedToolName(tool.name)}
          >
            <span className="cap-list-title">
              <StatusBadge tone={RISK_TONE[tool.riskLevel]} size="sm">
                {t(`cap.mcp.risk.${tool.riskLevel}` as "cap.mcp.risk.low")}
              </StatusBadge>
              <span className="cap-ellipsis">{tool.name}</span>
            </span>
            <span className="cap-list-meta cap-ellipsis">{tool.description}</span>
            {tool.riskReasons.length > 0 ? (
              <span className="cap-list-meta cap-danger cap-ellipsis">
                {tool.riskReasons.join("；")}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {selectedTool ? (
        <McpCallDebugger key={selectedTool.name} server={server} tool={selectedTool} onCallCompleted={onCallCompleted} />
      ) : null}
    </div>
  );
}
