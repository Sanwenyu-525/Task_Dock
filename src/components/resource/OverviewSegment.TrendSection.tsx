//! 概览分区 · 短时趋势（磁盘 / 内存两条迷你趋势线）。
//!
//! 从 `OverviewSegment.tsx` 拆出；只画真实读数，缺失点断线；趋势采样点与
//! 区间文案由父级装配，本组件不订阅轮询、不新增请求。

import { formatPercent, type UsageMetric } from "../../lib/resourceMetrics";
import type { ResourceTrendPoint } from "../../hooks/useResourceTrend";
import { useLocale } from "../../hooks/useLocale";
import { TrendSparkline, usageStatusKey } from "./charts";
import type { TrendRange } from "./OverviewSegment.model";

interface TrendSectionProps {
  points: ResourceTrendPoint[];
  failed: boolean;
  pending: boolean;
  diskUsage: UsageMetric;
  memoryUsage: UsageMetric;
  diskTrendPercent: number | null;
  memoryTrendPercent: number | null;
  diskRange: TrendRange | null;
  memoryRange: TrendRange | null;
  reading: string;
  unavailable: string;
  trendRangeText: (range: TrendRange | null) => string | null;
  trendScopeText: string;
  trendAria: (title: string, range: TrendRange | null) => string;
}

export default function TrendSection({
  points,
  failed,
  pending,
  diskUsage,
  memoryUsage,
  diskTrendPercent,
  memoryTrendPercent,
  diskRange,
  memoryRange,
  reading,
  unavailable,
  trendRangeText,
  trendScopeText,
  trendAria,
}: TrendSectionProps) {
  const { t } = useLocale();

  return (
    <section className="resource-trend-section" aria-labelledby="resource-trend-title">
      <div className="resource-section-head">
        <h3 id="resource-trend-title" data-tip={trendScopeText}>
          {t("resource.trend.title")}
        </h3>
      </div>
      <div className="resource-trend">
        <TrendSparkline
          points={points.map((point) => ({ at: point.at, percent: point.diskPercent }))}
          level={diskUsage.level}
          title={t("resource.overview.diskRingTitle")}
          valueText={pending ? reading : (formatPercent(diskTrendPercent) ?? unavailable)}
          statusText={t(usageStatusKey(diskUsage.level, diskUsage.anomaly))}
          emptyText={t("resource.trend.sampling")}
          rangeText={trendRangeText(diskRange)}
          ariaLabel={trendAria(t("resource.overview.diskRingTitle"), diskRange)}
        />
        <TrendSparkline
          points={points.map((point) => ({ at: point.at, percent: point.memoryPercent }))}
          level={memoryUsage.level}
          title={t("resource.overview.memoryRingTitle")}
          valueText={pending ? reading : (formatPercent(memoryTrendPercent) ?? unavailable)}
          statusText={t(usageStatusKey(memoryUsage.level, memoryUsage.anomaly))}
          emptyText={t("resource.trend.sampling")}
          rangeText={trendRangeText(memoryRange)}
          ariaLabel={trendAria(t("resource.overview.memoryRingTitle"), memoryRange)}
        />
      </div>
      {failed && (
        <p className="setting-note resource-trend-failed" role="status">
          {t("resource.trend.failed")}
        </p>
      )}
    </section>
  );
}
