//! 从 UserJunkSection 拆出的二次确认面板：列出待清理类别、预计释放量与取消/确认按钮。
//! 面板是否展示由父级按 confirming/preview/expired 条件控制；本组件不决定准入。

import { AlertTriangle } from "lucide-react";
import type { ResourceJunkCategory } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { useLocale } from "../../hooks/useLocale";
import { CATEGORY_INFO } from "./UserJunkSection.junkModel";

export interface UserJunkConfirmPanelProps {
  usableSelection: ResourceJunkCategory[];
  selectedBytes: number;
  cleaning: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function UserJunkConfirmPanel({
  usableSelection,
  selectedBytes,
  cleaning,
  onCancel,
  onConfirm,
}: UserJunkConfirmPanelProps) {
  const { t } = useLocale();
  const categoryName = (category: ResourceJunkCategory) => t(CATEGORY_INFO[category].title);

  return (
    <div
      className="panel-block resource-cleanup-confirm"
      role="group"
      aria-labelledby="resource-junk-confirm-title"
    >
      <div className="resource-cleanup-confirm-title" id="resource-junk-confirm-title">
        <AlertTriangle size={14} aria-hidden="true" />
        {t("resource.junk.confirmTitle", { bytes: formatBytes(selectedBytes) })}
      </div>
      <div className="resource-cleanup-confirm-list">
        {usableSelection.map((category, index) => (
          <span key={category}>
            {index > 0 && t("settings.resourceCleanup.categorySeparator")}
            {categoryName(category)}
          </span>
        ))}
      </div>
      <p className="setting-note">{t("resource.junk.confirmWarning")}</p>
      <div className="resource-cleanup-actions">
        <button
          className="btn sm"
          type="button"
          onClick={onCancel}
          disabled={cleaning}
        >
          {t("settings.resourceCleanup.cancel")}
        </button>
        <button
          className="btn sm primary resource-danger-btn is-confirm"
          type="button"
          onClick={onConfirm}
          disabled={cleaning || usableSelection.length === 0}
        >
          {t(cleaning ? "resource.junk.cleaning" : "resource.junk.confirm")}
        </button>
      </div>
    </div>
  );
}
