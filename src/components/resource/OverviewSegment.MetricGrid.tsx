//! 概览分区 · 应用指标条（缓存 / 可清理量 / 应用内存 / CPU）。
//!
//! 从 `OverviewSegment.tsx` 拆出；四张指标卡的数值、副文案与跳转按钮
//! 均由父级装配，本组件不发起 IPC；disabled 与 aria 行为保持拆分前一致。

import { ArrowUpRight } from "lucide-react";
import type { ResourceSnapshot } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { useLocale } from "../../hooks/useLocale";
import type { DiskAnchor } from "./anchors";
import { MiniMeter } from "./charts";

interface MetricGridProps {
  pending: boolean;
  noReading: boolean;
  reading: string;
  unavailable: string;
  cacheValue: string;
  cacheSub: string;
  cleanableValue: string;
  cleanableSub: string;
  process: ResourceSnapshot["process"] | undefined;
  onOpenDisk: (anchor: DiskAnchor) => void;
}

export default function MetricGrid({
  pending,
  noReading,
  reading,
  unavailable,
  cacheValue,
  cacheSub,
  cleanableValue,
  cleanableSub,
  process,
  onOpenDisk,
}: MetricGridProps) {
  const { t } = useLocale();

  return (
    <section className="resource-app-metrics" aria-labelledby="resource-app-metrics-title">
      <div className="resource-section-head">
        <h3 id="resource-app-metrics-title" data-tip={t("resource.overview.metricsNote")}>
          {t("resource.overview.metricsTitle")}
        </h3>
      </div>
      <div className="resource-metric-strip">
        <div className="resource-metric">
          <span className="resource-overview-label">
            {t("settings.resourceCleanup.applicationCache")}
          </span>
          <strong className="resource-metric-value">{cacheValue}</strong>
          <span className="resource-metric-sub" data-tip={cacheSub}>
            {cacheSub}
          </span>
        </div>

        <button
          type="button"
          className="resource-metric resource-metric-action"
          onClick={() => onOpenDisk("app-cache")}
          disabled={pending}
          aria-label={t("resource.overview.cleanableAria")}
        >
          <span className="resource-overview-label">{t("resource.overview.cleanable")}</span>
          <strong className="resource-metric-value">{cleanableValue}</strong>
          <span className="resource-metric-sub" data-tip={cleanableSub}>
            {cleanableSub}
          </span>
          <span className="resource-metric-go" aria-hidden="true">
            {t("resource.overview.cleanableGo")}
            <ArrowUpRight size={12} />
          </span>
        </button>

        <div className="resource-metric">
          <span className="resource-overview-label">{t("resource.overview.appMemory")}</span>
          <strong className="resource-metric-value">
            {pending || noReading
              ? pending
                ? reading
                : unavailable
              : process?.workingSetBytes === null || process?.workingSetBytes === undefined
                ? unavailable
                : formatBytes(process.workingSetBytes)}
          </strong>
          <span className="resource-metric-sub">
            {pending || noReading
              ? pending
                ? reading
                : unavailable
              : process?.privateBytes === null || process?.privateBytes === undefined
                ? unavailable
                : t("resource.overview.privateValue", {
                    bytes: formatBytes(process.privateBytes),
                  })}
          </span>
        </div>

        <div className="resource-metric">
          <span className="resource-overview-label">
            {t("settings.resourceCleanup.applicationCpu")}
          </span>
          <strong className="resource-metric-value">
            {pending || noReading
              ? pending
                ? reading
                : unavailable
              : process?.cpuPercent === null || process?.cpuPercent === undefined
                ? unavailable
                : t("settings.resourceCleanup.cpuValue", {
                    percent: process.cpuPercent.toFixed(1),
                  })}
          </strong>
          <span className="resource-metric-sub">
            {pending || noReading
              ? pending
                ? reading
                : unavailable
              : process && process.cpuWindowMs > 0
                ? t("settings.resourceCleanup.cpuWindow", {
                    window: Math.max(1, Math.round(process.cpuWindowMs / 1000)),
                  })
                : t("settings.resourceCleanup.applicationCpuScope")}
          </span>
          <MiniMeter
            percent={pending || noReading ? null : (process?.cpuPercent ?? null)}
            tone="neutral"
            ariaLabel={t("settings.resourceCleanup.applicationCpu")}
          />
        </div>
      </div>
    </section>
  );
}
