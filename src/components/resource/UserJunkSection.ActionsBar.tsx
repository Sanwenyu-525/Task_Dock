//! 从 UserJunkSection 拆出的操作条：扫描/重扫按钮、清理按钮与已选摘要。
//! 按钮可用性规则沿用父级编排 hook 计算出的 busy/expired/选择结果，本组件不判定业务条件。

import { RefreshCw, Trash2 } from "lucide-react";
import type { ResourceJunkCategory, ResourceJunkPreview } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { useLocale } from "../../hooks/useLocale";

export interface UserJunkActionsBarProps {
  preview: ResourceJunkPreview | null;
  scanning: boolean;
  busy: boolean;
  expired: boolean;
  confirming: boolean;
  usableSelection: ResourceJunkCategory[];
  selectedBytes: number;
  onScan: () => void;
  onOpenConfirm: () => void;
}

export default function UserJunkActionsBar({
  preview,
  scanning,
  busy,
  expired,
  confirming,
  usableSelection,
  selectedBytes,
  onScan,
  onOpenConfirm,
}: UserJunkActionsBarProps) {
  const { t } = useLocale();
  return (
    <div className="resource-cleanup-actions">
      <button
        className="btn sm"
        type="button"
        onClick={onScan}
        disabled={busy}
      >
        <RefreshCw
          size={12}
          className={scanning ? "spin" : undefined}
          aria-hidden="true"
        />{" "}
        {t(
          scanning
            ? "resource.junk.scanning"
            : preview
              ? "resource.junk.rescan"
              : "resource.junk.scan",
        )}
      </button>
      <button
        className="btn sm resource-danger-btn"
        type="button"
        onClick={onOpenConfirm}
        disabled={busy || !preview || expired || usableSelection.length === 0 || confirming}
      >
        <Trash2 size={12} aria-hidden="true" /> {t("resource.junk.clean")}
      </button>
      <span className="resource-cleanup-selection-summary" aria-live="polite">
        {preview
          ? usableSelection.length > 0
            ? `${t("resource.junk.selected", { count: usableSelection.length })} · ${t("settings.resourceCleanup.totalEstimate", { bytes: formatBytes(selectedBytes) })}`
            : t("resource.junk.noSelection")
          : null}
      </span>
    </div>
  );
}
