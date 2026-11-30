//! 调试与调用历史 Tab：分页展示成功/失败、耗时与错误；点开只看已记录的元数据，不展示正文。

import { useState } from "react";
import { ChevronDown, ChevronRight, History } from "lucide-react";
import type { McpCallPage, McpCallRecord } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { StatusBadge } from "../../ui";
import { formatCapabilityTime } from "../formatTime";

interface McpHistoryTabProps {
  calls: McpCallPage | null;
  loading: boolean;
  onLoadMore: () => void;
}

export default function McpHistoryTab({ calls, loading, onLoadMore }: McpHistoryTabProps) {
  const { t } = useLocale();
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const items = calls?.items ?? [];

  function toggle(record: McpCallRecord) {
    setExpandedId((current) => (current === record.id ? null : record.id));
  }

  return (
    <div className="mcp-history">
      <p className="cap-muted">{t("cap.mcp.history.argsNote")}</p>

      {loading && items.length === 0 ? (
        <p className="cap-muted">{t("cap.mcp.loading")}</p>
      ) : items.length === 0 ? (
        <p className="cap-muted">{t("cap.mcp.noCalls")}</p>
      ) : (
        <>
          <div className="cap-list">
            {items.map((record) => {
              const expanded = expandedId === record.id;
              return (
                <div key={record.id} className="mcp-history-item">
                  <button
                    type="button"
                    className="mcp-history-row"
                    onClick={() => toggle(record)}
                    aria-expanded={expanded}
                  >
                    {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <StatusBadge tone={record.success ? "success" : "danger"} size="sm">
                      {record.success ? t("cap.mcp.callOk") : t("cap.mcp.callFailed")}
                    </StatusBadge>
                    <span className="cap-ellipsis">{record.toolName}</span>
                    <span className="cap-muted">{formatCapabilityTime(record.createdAt)}</span>
                    <span className="cap-muted">
                      {t("cap.mcp.response.duration", { duration: record.durationMs })}
                    </span>
                    {record.error ? (
                      <span className="cap-danger cap-ellipsis">{record.error}</span>
                    ) : null}
                  </button>
                  {expanded ? (
                    <dl className="cap-kv mcp-history-meta">
                      <dt>{t("cap.mcp.history.id")}</dt>
                      <dd>{record.id}</dd>
                      <dt>{t("cap.mcp.history.tool")}</dt>
                      <dd>{record.toolName}</dd>
                      <dt>{t("cap.mcp.history.time")}</dt>
                      <dd>{formatCapabilityTime(record.createdAt)}</dd>
                      <dt>{t("cap.mcp.history.result")}</dt>
                      <dd>
                        {record.success ? t("cap.mcp.callOk") : t("cap.mcp.callFailed")}
                      </dd>
                      <dt>{t("cap.mcp.duration")}</dt>
                      <dd>{record.durationMs} ms</dd>
                      {record.error ? (
                        <>
                          <dt>{t("cap.mcp.history.error")}</dt>
                          <dd className="cap-danger">{record.error}</dd>
                        </>
                      ) : null}
                    </dl>
                  ) : null}
                </div>
              );
            })}
          </div>

          {calls?.hasMore ? (
            <button type="button" className="btn sm" disabled={loading} onClick={onLoadMore}>
              <History size={12} /> {t("cap.mcp.history.loadMore")}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
