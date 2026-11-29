//! 从 UserJunkSection 拆出的回收站入口行：只读本地索引统计与跳转入口，不触发递归扫描。
//! 不做勾选/清理；列表、恢复、清空统一在文件工作区，资源面板不做第二套回收站 UI。

import { Recycle } from "lucide-react";
import type { RecycleStats } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";

export interface UserJunkRecycleEntryProps {
  recycleIndex: RecycleStats | null;
}

export default function UserJunkRecycleEntry({ recycleIndex }: UserJunkRecycleEntryProps) {
  const { t } = useLocale();
  return (
    <div className="resource-cleanup-row resource-recycle-entry">
      <span className="resource-cleanup-label">
        <span className="resource-cleanup-title">
          <Recycle size={13} aria-hidden="true" />
          {t("resource.junk.category.recycleBin")}
          <span className="resource-danger-tag">{t("resource.junk.irreversible")}</span>
        </span>
        <span className="resource-cleanup-description">
          {t("resource.junk.category.recycleBinDesc")}
        </span>
      </span>
      <div className="resource-cleanup-category-stats">
        <strong>
          {recycleIndex
            ? t("resource.junk.items", { count: recycleIndex.items })
            : t("resource.junk.indexPending")}
        </strong>
        <span>
          {recycleIndex
            ? t("settings.resourceCleanup.estimated", {
                bytes: formatBytes(recycleIndex.knownBytes),
              })
            : t("resource.junk.indexPendingHint")}
        </span>
        {recycleIndex && recycleIndex.unknownSize > 0 && (
          <span className="resource-cleanup-row-status">
            {t("resource.junk.indexed", {
              count: recycleIndex.items,
              bytes: formatBytes(recycleIndex.knownBytes),
            })}
          </span>
        )}
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            useUiStore.getState().setTab("files");
            window.setTimeout(
              () => window.dispatchEvent(new CustomEvent("taskdock-fw-open-recycle")),
              0,
            );
          }}
        >
          {t("resource.junk.openRecycle")}
        </button>
      </div>
    </div>
  );
}
