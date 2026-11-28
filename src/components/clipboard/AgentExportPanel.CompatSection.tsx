//! 从 AgentExportPanel 拆出：「Agent 兼容信息」折叠区块——探测状态、列表/空态、
//! 单项能力展开、限制说明、探测时间与重试/重新探测入口。
//! 只做展示与回调分发；探测 IPC 由主组件 hook 发起，本区块不自行请求。

import { AlertCircle, ChevronRight, RefreshCw } from "lucide-react";
import AgentIcon from "../ui/AgentIcon";
import CollapsibleSection from "../ui/CollapsibleSection";
import StatusBadge from "../ui/StatusBadge";
import type { AgentClipboardTarget } from "../../lib/bridge";
import {
  capabilityRows,
  evidenceLabel,
  limitsOf,
  primaryState,
  probedLabel,
} from "./AgentExportPanel.compute";

export interface AgentExportCompatSectionProps {
  targetType: "item" | "group";
  targetId: string;
  expanded: boolean;
  onExpandedChange: (next: boolean) => void;
  targets: AgentClipboardTarget[] | null;
  targetsError: string | null;
  probing: boolean;
  probedAt: number | null;
  probedCached: boolean;
  expandedAgent: string | null;
  onToggleAgent: (id: string | null) => void;
  onRetry: () => void;
}

export default function AgentExportCompatSection({
  targetType,
  targetId,
  expanded,
  onExpandedChange,
  targets,
  targetsError,
  probing,
  probedAt,
  probedCached,
  expandedAgent,
  onToggleAgent,
  onRetry,
}: AgentExportCompatSectionProps) {
  return (
    <CollapsibleSection
      className="clip-agent-compat"
      title="Agent 兼容信息"
      icon={<AgentIcon size={12} />}
      badge={targets !== null ? targets.length : undefined}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
    >
      {probing && (
        <div className="clip-agent-probe" role="status">
          <RefreshCw size={12} className="spin" aria-hidden="true" />
          <span>正在探测本机 Agent 安装与窗口，首次可能需要十几秒；不影响本地导出。</span>
        </div>
      )}

      {targetsError && (
        <div className="clip-agent-error" role="alert">
          <AlertCircle size={12} aria-hidden="true" />
          <span>读取 Agent 列表失败：{targetsError}</span>
          <button
            type="button"
            className="btn sm"
            onClick={onRetry}
            disabled={probing}
          >
            重试
          </button>
        </div>
      )}

      {!probing && targets !== null && (targets.length > 0 || !targetsError) && (
        <>
          {targets.length === 0 ? (
            <div className="clip-agent-empty">
              未发现已注册的 Agent；仍可导出本地文件后手动附加。
            </div>
          ) : (
            <ul className="clip-agent-list">
              {targets.map((t) => {
                const state = primaryState(t);
                const isOpen = expandedAgent === t.source_id;
                const detailId = `clip-agent-detail-${targetType}-${targetId}-${t.source_id}`;
                return (
                  <li key={t.source_id} className="clip-agent-item">
                    <button
                      type="button"
                      className="clip-agent-row"
                      aria-expanded={isOpen}
                      aria-controls={detailId}
                      onClick={() =>
                        onToggleAgent(isOpen ? null : t.source_id)
                      }
                    >
                      <span className="clip-agent-name" title={t.display_name}>
                        {t.display_name}
                      </span>
                      <StatusBadge
                        tone={state.tone}
                        size="sm"
                        className="clip-agent-state"
                        dataTip={state.tip}
                      >
                        {state.label}
                      </StatusBadge>
                      <ChevronRight
                        size={12}
                        className={`clip-agent-chevron${isOpen ? " is-open" : ""}`}
                        aria-hidden="true"
                      />
                    </button>
                    <div
                      className="clip-agent-detail"
                      id={detailId}
                      hidden={!isOpen}
                    >
                      {isOpen && (
                        <>
                          <div className="clip-agent-caps">
                            {capabilityRows(t).map((row) => (
                              <div className="clip-agent-cap" key={row.label}>
                                <span className="clip-agent-cap-label">
                                  {row.label}
                                </span>
                                <span
                                  className={`clip-agent-cap-value${
                                    row.capability.supported ? "" : " is-off"
                                  }`}
                                >
                                  <span className="clip-agent-cap-result">
                                    {row.value}
                                  </span>
                                  <span className="clip-agent-cap-evidence">
                                    {evidenceLabel(row.capability.evidence)}
                                  </span>
                                </span>
                              </div>
                            ))}
                          </div>
                          {limitsOf(t).length > 0 && (
                            <div className="clip-agent-limits">
                              <span className="clip-agent-cap-label">限制说明</span>
                              <ul>
                                {limitsOf(t).map((note) => (
                                  <li key={note}>{note}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {probedAt !== null && (
            <div className="clip-agent-probed-at">
              {probedLabel(probedAt, probedCached, targets !== null && targetsError !== null)}
            </div>
          )}
          <div className="clip-agent-list-foot">
            <span>「窗口可用 / 已安装」只表示应用状态，不代表可以直接发送。</span>
            <button
              type="button"
              className="btn sm"
              onClick={onRetry}
              disabled={probing}
            >
              <RefreshCw size={11} aria-hidden="true" /> 重新探测
            </button>
          </div>
        </>
      )}
    </CollapsibleSection>
  );
}
