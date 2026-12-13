import type { ComponentProps } from "react";
import DetailsSummary from "../DetailsSummary";

type SummaryProps = ComponentProps<typeof DetailsSummary>;

type PaneFooterStatusProps = {
  itemCountLabel: string;
  archiveStatusLabel: string | null;
  refreshingLabel: string | null;
  refreshUpdatedLabel: string | null;
  unreadableLabel: string | null;
  truncatedLabel: string | null;
  entry: SummaryProps["entry"];
  summary: SummaryProps["summary"];
  selectedCount: number;
  onOpenDetails: () => void;
};

/**
 * 底部常驻摘要：条目计数与刷新/截断状态在左，选中摘要紧随其后，同处一行以节省纵向空间。
 * 文案由调用方按当前语言与状态算好后传入，本模块不感知目录状态机。
 */
export default function PaneFooterStatus({
  itemCountLabel,
  archiveStatusLabel,
  refreshingLabel,
  refreshUpdatedLabel,
  unreadableLabel,
  truncatedLabel,
  entry,
  summary,
  selectedCount,
  onOpenDetails,
}: PaneFooterStatusProps) {
  return (
    <div className="fw-pane-footer">
      <div className="fw-pane-status">
        <span className="fw-status-count">{itemCountLabel}</span>
        {archiveStatusLabel && (
          <span className="fw-status-refresh" role="status">
            {archiveStatusLabel}
          </span>
        )}
        {refreshingLabel && (
          <span className="fw-status-refresh" role="status">
            {refreshingLabel}
          </span>
        )}
        {refreshUpdatedLabel && (
          <span className="fw-status-refresh is-ok" role="status">
            {refreshUpdatedLabel}
          </span>
        )}
        {unreadableLabel ? (
          <span className="fw-status-truncated" role="status">
            {unreadableLabel}
          </span>
        ) : truncatedLabel ? (
          <span className="fw-status-truncated">{truncatedLabel}</span>
        ) : null}
      </div>
      <DetailsSummary
        entry={entry}
        summary={summary}
        omitSelectedCount={selectedCount > 0}
        onOpenDetails={onOpenDetails}
      />
    </div>
  );
}
