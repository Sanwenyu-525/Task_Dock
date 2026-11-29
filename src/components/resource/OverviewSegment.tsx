//! 资源管理 · 概览分区（资源仪表盘）。
//!
//! 只消费面板已经取到的快照、清理预览结果与趋势采样，不自行发起 IPC：
//! 切换分区不会产生额外采样；「可清理量」在磁盘页扫描后同步过来，
//! 未扫描时明确显示「尚未扫描」，不把 0 当作真实可清理量。
//!
//! 2026-11-14 第二轮布局：
//! 1. 紧凑有效性条：状态 + 短时间（完整时区在 Tooltip）；
//! 2. 两张横向主卡：小环 + 已用/剩余，在约 400px 内容区并排；
//! 3. 单行关注摘要，明细按需展开；
//! 4. 2×2 应用指标，突出数值；
//! 5. 紧凑趋势与多卷明细。
//!
//! 磁盘与内存使用同一套 `lib/resourceMetrics` 公式与阈值；CPU 不做压力结论。
//! 跳转使用 `anchors.ts` 的稳定目标，由面板负责滚动与焦点。
//!
//! 拆分：视图模型装配见 `OverviewSegment.useOverviewModel`，纯计算见
//! `OverviewSegment.model`；展示区块分别落到 `OverviewSegment.SummaryGrid`、
//! `OverviewSegment.ChartCard`、`OverviewSegment.AttentionBar`、
//! `OverviewSegment.MetricGrid`、`OverviewSegment.TrendSection`、
//! `OverviewSegment.VolumeStrip`。

import { useState } from "react";
import type { ResourceSnapshot } from "../../lib/bridge";
import type { SnapshotFreshness } from "../../lib/resourceFreshness";
import { FRESHNESS_LABEL } from "../../lib/resourceFreshness";
import type { ResourceTrendPoint } from "../../hooks/useResourceTrend";
import type { CleanupEstimate } from "../settings/ResourceCleanupSection";
import { useLocale } from "../../hooks/useLocale";
import type { DiskAnchor } from "./anchors";
import { usageStatusKey } from "./charts";
import { useOverviewModel } from "./OverviewSegment.useOverviewModel";
import SummaryGrid from "./OverviewSegment.SummaryGrid";
import ChartCard from "./OverviewSegment.ChartCard";
import AttentionBar from "./OverviewSegment.AttentionBar";
import MetricGrid from "./OverviewSegment.MetricGrid";
import TrendSection from "./OverviewSegment.TrendSection";
import VolumeStrip from "./OverviewSegment.VolumeStrip";

interface OverviewSegmentProps {
  snapshot: ResourceSnapshot | null;
  loading: boolean;
  error: string | null;
  /** 由面板统一判定：数值来自哪次采样、是否仍是当前读数。 */
  freshness: SnapshotFreshness;
  sampledAt: string | null;
  /** 磁盘页的扫描估算状态：已过期/失败/未扫描都不能当成 0 B 显示。 */
  cleanable: CleanupEstimate;
  /** 概览可见期间的有界采样点；`failed` 只表示最近一次采样失败。 */
  trend: { points: ResourceTrendPoint[]; failed: boolean };
  /** 跳转到磁盘分区的指定区块（容量 / 应用缓存清理）。 */
  onOpenDisk: (anchor: DiskAnchor) => void;
  /** 跳转到内存分区的可回收缓存区块。 */
  onOpenMemory: () => void;
  onRefresh: () => void;
}

export default function OverviewSegment({
  snapshot,
  loading,
  error,
  freshness,
  sampledAt,
  cleanable,
  trend,
  onOpenDisk,
  onOpenMemory,
  onRefresh,
}: OverviewSegmentProps) {
  const { t } = useLocale();
  const [attentionOpen, setAttentionOpen] = useState(false);

  const model = useOverviewModel({ snapshot, freshness, sampledAt, cleanable, trend });
  const {
    pending,
    noReading,
    unavailable,
    reading,
    disk,
    memory,
    process,
    diskUsage,
    memoryUsage,
    percentText,
    ringValue,
    ringStatus,
    cacheIncomplete,
    cacheUnavailable,
    cacheValue,
    cacheSub,
    cleanableValue,
    cleanableSub,
    sampled,
    diskTrendPercent,
    memoryTrendPercent,
    diskRange,
    memoryRange,
    trendRangeText,
    trendScopeText,
    trendAria,
    attention,
    factsFor,
    diskSubject,
    memorySubject,
    volumeChips,
  } = model;

  return (
    <div className="resource-overview">
      {error && (
        <div className="setting-note resource-cleanup-error" role="alert">
          {t("settings.resourceCleanup.snapshotFailed", { error })}
          <button type="button" className="btn sm" onClick={onRefresh} disabled={loading}>
            {t("common.retry")}
          </button>
        </div>
      )}

      {/* 有效性条：数字与可信度一起出现，避免「旧读数看起来像当前值」。 */}
      <div
        className={`resource-freshness is-${freshness}`}
        role="status"
        aria-live="polite"
        data-tip={sampled?.full}
      >
        <span className="resource-freshness-dot" aria-hidden="true" />
        <span className="resource-freshness-label">{t(FRESHNESS_LABEL[freshness])}</span>
        <span className="resource-freshness-time">
          {sampled
            ? t("resource.time.updated", { time: sampled.time })
            : t("settings.resourceCleanup.sampledAtUnknown")}
        </span>
      </div>

      {/* 四张等权摘要：先给全局结论，再进入磁盘/内存主卡与趋势。
          每张卡都只用当前快照的真实字段；缺失时显示不可用而不是 0。 */}
      <SummaryGrid
        pending={pending}
        noReading={noReading}
        unavailable={unavailable}
        percentText={percentText}
        diskUsage={diskUsage}
        memoryUsage={memoryUsage}
        disk={disk}
        memory={memory}
        process={process}
        cacheValue={cacheValue}
        cacheUnavailable={cacheUnavailable}
        cacheIncomplete={cacheIncomplete}
      />

      <div className="resource-dashboard">
        <ChartCard
          title={t("resource.overview.diskRingTitle")}
          subject={diskSubject}
          subjectTip={diskSubject}
          usage={diskUsage}
          valueText={ringValue(diskUsage.usedPercent)}
          statusText={ringStatus(diskUsage)}
          ariaLabel={t("resource.aria.diskRing", {
            volume: disk?.volume ?? "",
            percent: percentText(diskUsage.usedPercent) ?? unavailable,
            level: t(usageStatusKey(diskUsage.level, diskUsage.anomaly)),
          })}
          facts={factsFor(diskUsage)}
          pending={pending}
          noReading={noReading}
          reading={reading}
          unavailable={unavailable}
          footerLabel={t("resource.overview.openVolumes")}
          onFooterClick={() => onOpenDisk("volumes")}
        />

        <ChartCard
          title={t("resource.overview.memoryRingTitle")}
          titleTip={memorySubject}
          usage={memoryUsage}
          valueText={ringValue(memoryUsage.usedPercent)}
          statusText={ringStatus(memoryUsage)}
          ariaLabel={t("resource.aria.memoryRing", {
            percent: percentText(memoryUsage.usedPercent) ?? unavailable,
            level: t(usageStatusKey(memoryUsage.level, memoryUsage.anomaly)),
          })}
          facts={factsFor(memoryUsage)}
          pending={pending}
          noReading={noReading}
          reading={reading}
          unavailable={unavailable}
          footerLabel={t("resource.overview.openMemory")}
          onFooterClick={onOpenMemory}
        />
      </div>

      {/* 关注摘要：默认一行，按需展开；名称与状态都来自同一份真实读数。 */}
      {!pending && !noReading && (
        <AttentionBar
          items={attention}
          open={attentionOpen}
          onToggle={() => setAttentionOpen((open) => !open)}
        />
      )}

      <MetricGrid
        pending={pending}
        noReading={noReading}
        reading={reading}
        unavailable={unavailable}
        cacheValue={cacheValue}
        cacheSub={cacheSub}
        cleanableValue={cleanableValue}
        cleanableSub={cleanableSub}
        process={process}
        onOpenDisk={onOpenDisk}
      />

      {/* 短时趋势：概览可见时有界采样；只画真实读数，缺失点断线。 */}
      <TrendSection
        points={trend.points}
        failed={trend.failed}
        pending={pending}
        diskUsage={diskUsage}
        memoryUsage={memoryUsage}
        diskTrendPercent={diskTrendPercent}
        memoryTrendPercent={memoryTrendPercent}
        diskRange={diskRange}
        memoryRange={memoryRange}
        reading={reading}
        unavailable={unavailable}
        trendRangeText={trendRangeText}
        trendScopeText={trendScopeText}
        trendAria={trendAria}
      />

      {/* 多卷：概览除主盘主卡外，用紧凑卷条并列展示其余卷的只读使用率。 */}
      {volumeChips.length > 1 && <VolumeStrip chips={volumeChips} />}
    </div>
  );
}
