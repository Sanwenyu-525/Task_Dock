//! 从 `ResourceManagementPanel.tsx` 拆出：磁盘分区内「所有逻辑卷」只读列表。
//!
//! 职责：逐卷展示容量与使用率；与「应用数据占用」是不同口径，不与缓存分布混在一起。
//! 读不到的卷显示「暂不可用」而不是 0%；异常读数显示「读数异常」。
//! 本组件不发起 IPC，快照与加载态由主面板/磁盘分区传入。

import { useLocale } from "../../hooks/useLocale";
import type { ResourceSnapshot } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { computeUsage, formatPercent } from "../../lib/resourceMetrics";
import { USAGE_ANOMALY_DETAIL, UsageBar, usageStatusKey } from "./charts";
import { VOLUME_KIND_KEYS } from "./volumeLabels";

interface ResourceManagementPanelDiskVolumesProps {
  snapshot: ResourceSnapshot | null;
  loading: boolean;
}

/**
 * 所有逻辑卷：只读展示每个卷的容量与使用率。
 * 与「应用数据占用」是不同口径，因此单独成节，不与缓存分布混在一起。
 * 读不到的卷显示「暂不可用」而不是 0%；异常读数显示「读数异常」。
 */
export default function ResourceManagementPanelDiskVolumes({
  snapshot,
  loading,
}: ResourceManagementPanelDiskVolumesProps) {
  const { t } = useLocale();
  const pending = loading && !snapshot;
  const disks = snapshot?.disks ?? [];
  const diskCatalogStatus = snapshot?.diskCatalogStatus;
  const diskCatalogError = snapshot?.diskCatalogErrorCode ?? undefined;
  const unavailable = t("settings.resourceCleanup.unavailable");

  return (
    <div className="resource-disk-volumes-inner">
      <div className="resource-cleanup-section-head">
        <h3
          className="resource-cleanup-heading resource-anchor-heading"
          id="resource-disk-volumes-title"
          data-resource-anchor-focus
          tabIndex={-1}
          data-tip={t("resource.volumes.desc")}
        >
          {t("resource.volumes.title")}
        </h3>
        {!pending && disks.length > 0 && (
          <span className="resource-volume-count">
            {t("resource.volumes.count", { count: disks.length })}
          </span>
        )}
      </div>
      {pending && (
        <p className="setting-note" role="status">
          {t("resource.reading")}
        </p>
      )}
      {!pending && diskCatalogStatus === "unavailable" && (
        <p className="setting-note" role="alert" data-tip={diskCatalogError}>
          {t("resource.volumes.catalogUnavailable")}
        </p>
      )}
      {!pending && diskCatalogStatus === "partial" && (
        <p className="setting-note" role="status" data-tip={diskCatalogError}>
          {t("resource.volumes.catalogPartial")}
        </p>
      )}
      {!pending && (!diskCatalogStatus || diskCatalogStatus === "ready") && disks.length === 0 && (
        <p className="setting-note" role="status">
          {t("resource.volumes.empty")}
        </p>
      )}
      {!pending && disks.length > 0 && (
        <div className="resource-volume-grid">
          {disks.map((disk) => {
            const usage = computeUsage(disk.totalBytes, disk.availableBytes);
            const kindKey = VOLUME_KIND_KEYS[disk.kind] ?? VOLUME_KIND_KEYS.unknown;
            const status = t(usageStatusKey(usage.level, usage.anomaly));
            return (
              <article className="resource-volume-card" key={disk.volume}>
                <div className="resource-volume-card-head">
                  <strong className="resource-volume-card-name">{disk.volume}</strong>
                  <span className="resource-volume-kind">{t(kindKey)}</span>
                  {disk.stale && (
                    <span className="resource-volume-kind">{t("resource.volumes.cached")}</span>
                  )}
                  <span className={`resource-status-pill is-${usage.level}`}>{status}</span>
                </div>
                <UsageBar
                  usedPercent={usage.usedPercent}
                  level={usage.level}
                  size="sm"
                  label={
                    <span className="resource-volume-bar-label">
                      {t("resource.volumes.usage")}
                    </span>
                  }
                  value={
                    usage.usedPercent === null
                      ? status
                      : formatPercent(usage.usedPercent)
                  }
                  ariaLabel={t("resource.aria.diskBar", {
                    percent: formatPercent(usage.usedPercent) ?? unavailable,
                    used:
                      usage.usedBytes === null ? unavailable : formatBytes(usage.usedBytes),
                    free:
                      usage.availableBytes === null
                        ? unavailable
                        : formatBytes(usage.availableBytes),
                    total:
                      usage.totalBytes === null
                        ? unavailable
                        : formatBytes(usage.totalBytes),
                    level: status,
                  })}
                  detail={
                    usage.anomaly
                      ? t(USAGE_ANOMALY_DETAIL[usage.anomaly])
                      : usage.totalBytes !== null && usage.availableBytes !== null
                        ? `${t("resource.overview.ringFree", {
                            free: formatBytes(usage.availableBytes),
                          })} · ${t("resource.overview.ringTotal", {
                            total: formatBytes(usage.totalBytes),
                          })}`
                        : unavailable
                  }
                />
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
