//! 概览分区 · 四张等权摘要卡（磁盘 / 内存 / CPU / 应用缓存）。
//!
//! 从 `OverviewSegment.tsx` 拆出；只做既有 JSX 的搬运，数值与判定由
//! `OverviewSegment.useOverviewModel` 装配，本组件不发起 IPC、不新增状态。

import type { ResourceSnapshot } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import type { UsageMetric } from "../../lib/resourceMetrics";
import { useLocale } from "../../hooks/useLocale";

interface SummaryGridProps {
  pending: boolean;
  noReading: boolean;
  unavailable: string;
  percentText: (percent: number | null) => string | null;
  diskUsage: UsageMetric;
  memoryUsage: UsageMetric;
  disk: ResourceSnapshot["disks"][number] | null;
  memory: ResourceSnapshot["memory"] | undefined;
  process: ResourceSnapshot["process"] | undefined;
  cacheValue: string;
  cacheUnavailable: boolean;
  cacheIncomplete: boolean;
}

export default function SummaryGrid({
  pending,
  noReading,
  unavailable,
  percentText,
  diskUsage,
  memoryUsage,
  disk,
  memory,
  process,
  cacheValue,
  cacheUnavailable,
  cacheIncomplete,
}: SummaryGridProps) {
  const { t } = useLocale();

  return (
    <div className="resource-summary-grid" aria-label={t("resource.overview.title")}>
      <article className="resource-summary-card">
        <span className="resource-summary-label">{t("resource.overview.diskRingTitle")}</span>
        <strong className="resource-summary-value">
          {pending ? "…" : noReading ? unavailable : (percentText(diskUsage.usedPercent) ?? unavailable)}
        </strong>
        <span className="resource-summary-sub">{disk?.volume ?? "未检测到卷"}</span>
      </article>
      <article className="resource-summary-card">
        <span className="resource-summary-label">{t("resource.overview.memoryRingTitle")}</span>
        <strong className="resource-summary-value">
          {pending ? "…" : noReading ? unavailable : (percentText(memoryUsage.usedPercent) ?? unavailable)}
        </strong>
        <span className="resource-summary-sub">
          {typeof memory?.totalBytes === "number"
            ? formatBytes(memory.totalBytes)
            : "系统内存不可用"}
        </span>
      </article>
      <article className="resource-summary-card">
        <span className="resource-summary-label">{t("settings.resourceCleanup.applicationCpu")}</span>
        <strong className="resource-summary-value">
          {pending || noReading
            ? pending
              ? "…"
              : unavailable
            : process?.cpuPercent !== undefined && process?.cpuPercent !== null
              ? `${process.cpuPercent.toFixed(1)}%`
              : unavailable}
        </strong>
        <span className="resource-summary-sub">Task Dock 当前进程</span>
      </article>
      <article className="resource-summary-card">
        <span className="resource-summary-label">{t("settings.resourceCleanup.applicationCache")}</span>
        <strong className="resource-summary-value">
          {pending ? "…" : noReading || cacheUnavailable ? unavailable : cacheValue}
        </strong>
        <span className="resource-summary-sub">
          {cacheIncomplete ? "部分统计，不代表全部缓存" : "应用缓存总量"}
        </span>
      </article>
    </div>
  );
}
