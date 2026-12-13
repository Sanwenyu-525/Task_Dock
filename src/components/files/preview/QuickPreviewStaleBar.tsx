//! 快速预览的「目录里已更新」提示条：只提示，换内容要用户点刷新。

import { AlertTriangle, RefreshCw } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";

interface Props {
  refreshing: boolean;
  busy: boolean;
  onRefresh: () => void;
}

export default function QuickPreviewStaleBar({ refreshing, busy, onRefresh }: Props) {
  const { t } = useLocale();

  return (
  <div className="fw-preview-stale" role="status">
    <AlertTriangle size={14} aria-hidden="true" />
    <span className="fw-preview-stale-text">{t("fw.preview.staleHint")}</span>
    <button
      type="button"
      className="btn sm"
      onClick={onRefresh}
      disabled={refreshing || busy}
    >
      <RefreshCw size={12} aria-hidden="true" />
      {refreshing ? t("fw.preview.refreshing") : t("fw.preview.refresh")}
    </button>
  </div>
  );
}
