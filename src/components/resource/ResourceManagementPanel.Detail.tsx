//! 从 `ResourceManagementPanel.tsx` 拆出：右栏性能摘要（只在概览分区可见时投送）。
//!
//! 职责：与概览同源只读展示磁盘/内存/CPU/工作集/缓存/采样点；缺失字段显示
//! 「不可用」，不做趋势外推。本组件不订阅快照、不发起 IPC，数据由主面板传入。

import { useLocale } from "../../hooks/useLocale";
import { formatBytes } from "../../lib/clipboardUi";
import { computeUsage, formatPercent } from "../../lib/resourceMetrics";
import {
  pickSnapshotView,
  FRESHNESS_LABEL,
} from "../../lib/resourceFreshness";
import type { ResourceSnapshot } from "../../lib/bridge";
import { WorkbenchPageDetail, WorkbenchDetailFacts } from "../../workbench/pageDetail";

type SnapshotView = ReturnType<typeof pickSnapshotView>;

interface ResourceManagementPanelDetailProps {
  snapshot: ResourceSnapshot | null;
  freshness: SnapshotView["freshness"];
  sampledAt: string | null;
  /** 趋势点数来自当前概览的 10 秒有界采样，必须写明样本数而不是画假曲线。 */
  trendPoints: number;
}

/**
 * 右栏性能摘要：只读、与概览同源。缺失字段显示「不可用」，不做趋势外推。
 * 趋势点数来自当前概览的 10 秒有界采样，必须写明样本数而不是画假曲线。
 */
export default function ResourceManagementPanelDetail({
  snapshot,
  freshness,
  sampledAt,
  trendPoints,
}: ResourceManagementPanelDetailProps) {
  const { t } = useLocale();
  const disk = snapshot?.disks[0] ?? null;
  const diskUsage = computeUsage(disk?.totalBytes ?? null, disk?.availableBytes ?? null);
  const memoryUsage = computeUsage(
    snapshot?.memory.totalBytes ?? null,
    snapshot?.memory.availableBytes ?? null,
  );
  const process = snapshot?.process;
  const cache = snapshot?.application.knownCacheBytes;
  const cacheKnown = snapshot?.application.status !== "unavailable" && cache !== null && cache !== undefined;
  const stamp = sampledAt ? new Date(sampledAt).toLocaleTimeString("zh-CN", { hour12: false }) : null;

  return (
    <WorkbenchPageDetail title="性能摘要">
      <div className="resource-rail-status">
        <span className={`resource-freshness-dot is-${freshness}`} aria-hidden="true" />
        <strong>{t(FRESHNESS_LABEL[freshness])}</strong>
        {stamp && <span>{stamp}</span>}
      </div>
      <WorkbenchDetailFacts
        rows={[
          {
            label: "磁盘",
            value:
              disk && diskUsage.usedPercent !== null
                ? `${formatPercent(diskUsage.usedPercent)} · ${disk.volume}`
                : "不可用",
          },
          {
            label: "内存",
            value:
              snapshot?.memory && memoryUsage.usedPercent !== null
                ? formatPercent(memoryUsage.usedPercent)
                : "不可用",
          },
          {
            label: "Task Dock CPU",
            value:
              process?.cpuPercent !== null && process?.cpuPercent !== undefined
                ? `${process.cpuPercent.toFixed(1)}%`
                : "不可用",
          },
          {
            label: "Task Dock 内存",
            value:
              process?.workingSetBytes !== null && process?.workingSetBytes !== undefined
                ? formatBytes(process.workingSetBytes)
                : "不可用",
          },
          {
            label: "应用缓存",
            value: cacheKnown ? formatBytes(cache) : "不可用",
          },
          {
            label: "采样点",
            value: `${trendPoints} / 30`,
          },
        ]}
      />
      <p className="resource-rail-note">
        仅在概览可见时每 10 秒采样；切换到其他分区或隐藏页面即停止。历史读数会明确标注，不冒充当前值。
      </p>
    </WorkbenchPageDetail>
  );
}
