//! 概览分区视图模型装配：把面板传入的快照 / 估算 / 趋势采样整理成展示层可直接消费的字段。
//!
//! 从 `OverviewSegment.tsx` 拆出；只做既有公式与文案判定的搬运，不新增 IPC、
//! 不新增轮询/订阅；估算口径、阈值与图表数据与拆分前逐值一致。

import type { ResourceSnapshot } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import {
  computeUsage,
  formatPercent,
  type PressureLevel,
  type UsageMetric,
} from "../../lib/resourceMetrics";
import { resourceStamp, type ResourceStamp } from "../../lib/resourceTime";
import type { SnapshotFreshness } from "../../lib/resourceFreshness";
import type { ResourceTrendPoint } from "../../hooks/useResourceTrend";
import { TREND_CAPACITY, TREND_INTERVAL_MS } from "../../hooks/useResourceTrend";
import type { CleanupEstimate } from "../settings/ResourceCleanupSection";
import { useLocale } from "../../hooks/useLocale";
import { usageStatusKey } from "./charts";
import { VOLUME_KIND_KEYS } from "./volumeLabels";
import {
  isAttention,
  percentRange,
  type AttentionItem,
  type FactRow,
  type TrendRange,
} from "./OverviewSegment.model";

/** 概览卷条上的单个只读卷：展示文案与迷你条参数均已按读数状态算好。 */
export interface VolumeChip {
  volume: string;
  tip: string;
  valueText: string;
  meterPercent: number | null;
  meterTone: PressureLevel | "neutral";
  ariaLabel: string;
}

interface OverviewModelInput {
  snapshot: ResourceSnapshot | null;
  freshness: SnapshotFreshness;
  sampledAt: string | null;
  cleanable: CleanupEstimate;
  trend: { points: ResourceTrendPoint[]; failed: boolean };
}

export function useOverviewModel({
  snapshot,
  freshness,
  sampledAt,
  cleanable,
  trend,
}: OverviewModelInput) {
  const { t } = useLocale();
  const unavailable = t("settings.resourceCleanup.unavailable");
  const reading = t("resource.reading");
  const pending = freshness === "pending";
  const noReading = freshness === "failed";

  /** 后端按「数据目录所在卷优先」排序，首项即主盘；其余卷在下方卷条里并列展示。 */
  const disks = snapshot?.disks ?? [];
  const disk = disks[0] ?? null;
  const memory = snapshot?.memory;
  const process = snapshot?.process;
  const diskUsage = computeUsage(disk?.totalBytes ?? null, disk?.availableBytes ?? null);
  const memoryUsage = computeUsage(memory?.totalBytes ?? null, memory?.availableBytes ?? null);

  const percentText = (percent: number | null) => formatPercent(percent);
  /**
   * 紧凑小环只放短数值：读取中用省略号、不可读用「—」，
   * 完整状态在卡片头部的药丸与 aria-label 中，避免长文案撑破圆环。
   */
  const ringValue = (percent: number | null) =>
    pending ? "…" : noReading ? null : percentText(percent);
  const ringStatus = (usage: UsageMetric) =>
    pending ? reading : noReading ? unavailable : t(usageStatusKey(usage.level, usage.anomaly));

  const cacheBytes = snapshot?.application.knownCacheBytes ?? null;
  const cacheStatus = snapshot?.application.status ?? null;
  /** 部分统计 + 0 B 不等于「确认没有缓存」；不可用也不能显示成 0。 */
  const cacheIncomplete = cacheStatus === "partial";
  const cacheUnavailable = cacheBytes === null || cacheStatus === "unavailable";
  const cacheValue = pending
    ? reading
    : noReading
      ? unavailable
      : cacheUnavailable
        ? t("resource.overview.cacheUnavailable")
        : cacheIncomplete && cacheBytes === 0
          ? t("resource.overview.cacheZeroPartial")
          : formatBytes(cacheBytes);
  const cacheSub = pending
    ? reading
    : noReading
      ? unavailable
      : [
          cacheUnavailable
            ? t("settings.resourceCleanup.applicationStatus.unavailable")
            : snapshot?.application.knownCacheFiles === null
              ? unavailable
              : t("settings.resourceCleanup.files", {
                  count: snapshot?.application.knownCacheFiles ?? 0,
                }),
          cacheIncomplete
            ? t("resource.overview.cachePartialNote")
            : cacheUnavailable
              ? null
              : t("settings.resourceCleanup.applicationStatus.ready"),
        ]
          .filter((part): part is string => Boolean(part))
          .join(" · ");

  const cleanableReady =
    (cleanable.state === "ready" || cleanable.state === "partial") &&
    cleanable.totalBytes !== null;
  const cleanableValue = pending
    ? reading
    : cleanableReady
      ? // 部分来源未纳入且已统计 0 B：不能只突出「0 B」让人误读为确认无可清理
        cleanable.state === "partial" && cleanable.totalBytes === 0
        ? t("resource.overview.cleanableZeroPartial")
        : formatBytes(cleanable.totalBytes as number)
      : cleanable.state === "scanning"
        ? t("resource.overview.cleanableScanning")
        : cleanable.state === "stale"
          ? t("resource.overview.cleanableStale")
          : cleanable.state === "failed"
            ? t("resource.overview.cleanableFailed")
            : t("resource.overview.cleanableUnknown");
  const cleanableSub = pending
    ? reading
    : cleanableReady
      ? t(
          cleanable.state === "partial"
            ? "resource.overview.cleanablePartialNote"
            : "resource.overview.cleanableReadyNote",
        )
      : cleanable.state === "scanning"
        ? t("resource.overview.cleanableScanningNote")
        : cleanable.state === "stale"
          ? t("resource.overview.cleanableStaleNote")
          : cleanable.state === "failed"
            ? t("resource.overview.cleanableFailedNote")
            : t("resource.overview.cacheUnscanned");

  const sampled: ResourceStamp | null = resourceStamp(sampledAt ?? snapshot?.sampledAt);

  /** 趋势：末端读数优先于环形（采样可能比随页面加载的快照更新）。 */
  const lastTrend = trend.points[trend.points.length - 1] ?? null;
  const diskTrendPercent = lastTrend?.diskPercent ?? diskUsage.usedPercent;
  const memoryTrendPercent = lastTrend?.memoryPercent ?? memoryUsage.usedPercent;
  const diskRange = percentRange(trend.points.map((point) => point.diskPercent));
  const memoryRange = percentRange(trend.points.map((point) => point.memoryPercent));
  const trendRangeText = (range: TrendRange | null) =>
    range
      ? t("resource.trend.range", {
          min: formatPercent(range.min) ?? unavailable,
          max: formatPercent(range.max) ?? unavailable,
        })
      : null;
  const trendScopeText = t("resource.trend.scope", {
    seconds: Math.round(TREND_INTERVAL_MS / 1000),
    count: TREND_CAPACITY,
  });
  const trendAria = (title: string, range: TrendRange | null) =>
    range
      ? t("resource.aria.trend", {
          title,
          count: trend.points.length,
          min: formatPercent(range.min) ?? unavailable,
          max: formatPercent(range.max) ?? unavailable,
        })
      : t("resource.aria.trendSampling", { title, count: trend.points.length });

  /**
   * 关注项只来自已展示的同一份读数：主盘、系统内存、其余卷。
   * 不可读/异常读数单独表达，不混成「正常」。
   */
  const attention: AttentionItem[] = [];
  if (!pending && !noReading) {
    if (isAttention(diskUsage.level, diskUsage.anomaly)) {
      attention.push({
        key: "primary-disk",
        name: disk?.volume
          ? t("resource.overview.attentionDisk", { volume: disk.volume })
          : t("resource.overview.diskRingTitle"),
        status: t(usageStatusKey(diskUsage.level, diskUsage.anomaly)),
        level: diskUsage.anomaly ? "unknown" : diskUsage.level,
      });
    }
    if (isAttention(memoryUsage.level, memoryUsage.anomaly)) {
      attention.push({
        key: "memory",
        name: t("resource.overview.memoryRingTitle"),
        status: t(usageStatusKey(memoryUsage.level, memoryUsage.anomaly)),
        level: memoryUsage.anomaly ? "unknown" : memoryUsage.level,
      });
    }
    disks.slice(1).forEach((item) => {
      const usage = computeUsage(item.totalBytes, item.availableBytes);
      if (!isAttention(usage.level, usage.anomaly)) return;
      attention.push({
        key: `volume-${item.volume}`,
        name: item.volume,
        status: t(usageStatusKey(usage.level, usage.anomaly)),
        level: usage.anomaly ? "unknown" : usage.level,
      });
    });
  }

  /** 主卡放「已用 / 剩余 / 总量」三行：英文与长数字也不会被脚注截断。 */
  const factsFor = (usage: UsageMetric): FactRow[] => [
    {
      key: "used",
      label: t("resource.overview.factUsed"),
      value: usage.usedBytes === null ? unavailable : formatBytes(usage.usedBytes),
    },
    {
      key: "free",
      label: t("resource.overview.factFree"),
      value:
        usage.availableBytes === null
          ? unavailable
          : formatBytes(usage.availableBytes),
    },
    {
      key: "total",
      label: t("resource.overview.factTotal"),
      value: usage.totalBytes === null ? unavailable : formatBytes(usage.totalBytes),
    },
  ];

  const diskSubject = disk
    ? `${disk.volume} · ${t(VOLUME_KIND_KEYS[disk.kind] ?? VOLUME_KIND_KEYS.unknown)}`
    : t("resource.overview.diskRingTitle");
  const memorySubject = t("settings.resourceCleanup.systemScope");

  /** 多卷：概览除主盘主卡外，用紧凑卷条并列展示其余卷的只读使用率。 */
  const volumeChips: VolumeChip[] = disks.map((item) => {
    const usage = computeUsage(item.totalBytes, item.availableBytes);
    const kindKey = VOLUME_KIND_KEYS[item.kind] ?? VOLUME_KIND_KEYS.unknown;
    const status = t(usageStatusKey(usage.level, usage.anomaly));
    const valueText =
      usage.usedPercent === null
        ? status
        : `${formatPercent(usage.usedPercent)} · ${status}`;
    return {
      volume: item.volume,
      tip: t(kindKey),
      valueText: pending ? reading : valueText,
      meterPercent: pending ? null : usage.usedPercent,
      meterTone: pending ? "neutral" : usage.level,
      ariaLabel: t("resource.aria.volumeChip", {
        volume: item.volume,
        kind: t(kindKey),
        percent: formatPercent(usage.usedPercent) ?? unavailable,
        level: t(usageStatusKey(usage.level, usage.anomaly)),
      }),
    };
  });

  return {
    pending,
    noReading,
    unavailable,
    reading,
    disks,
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
  };
}
