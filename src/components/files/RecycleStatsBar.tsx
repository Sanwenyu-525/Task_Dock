//! 回收站统计条与同步进度：只读展示层，不持有状态。
//!
//! 统计口径（条数/体积/上次同步/查询耗时）全部由调用方算好传入，本组件只负责排版与
//! 「同步中」的取消入口，避免把 SQL 结果拼装逻辑散落到视图里。

import type {
  RecycleScanProgress,
  RecycleStats,
  RecycleSyncStatus,
} from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";

export interface RecycleStatsBarProps {
  stats: RecycleStats | null;
  statsText: string;
  sync: RecycleSyncStatus | null;
  syncProgress: RecycleScanProgress | null;
  syncLabel: string;
  lastSyncText: string;
  queryMs: number | null;
  loading: boolean;
  onCancelSync: () => void;
}

export default function RecycleStatsBar({
  stats,
  statsText,
  sync,
  syncProgress,
  syncLabel,
  lastSyncText,
  queryMs,
  loading,
  onCancelSync,
}: RecycleStatsBarProps) {
  const { t } = useLocale();
  return (
    <>
      <div className="rc-stats" role="status" aria-live="polite">
        <div className="rc-stats-main">
          <span className="rc-stats-items">{statsText}</span>
          {stats && stats.unknownSize > 0 && (
            <span className="rc-stats-muted" data-tip={t("fw.recycle.unknownSizeHint")}>
              {t("fw.recycle.unknownSize", { count: stats.unknownSize })}
            </span>
          )}
        </div>
        <div className="rc-stats-side">
          {loading && <span className="rc-stats-muted">{t("fw.recycle.loading")}</span>}
          <span className={`rc-state${sync?.running ? " is-busy" : ""}`}>{syncLabel}</span>
          <span className="rc-stats-muted">{t("fw.recycle.lastSync", { time: lastSyncText })}</span>
          {queryMs !== null && (
            <span className="rc-stats-muted">{t("fw.recycle.queryMs", { ms: queryMs })}</span>
          )}
        </div>
      </div>

      {/* 同步进度 */}
      {sync?.running && syncProgress && (
        <div className="rc-progress" role="status">
          <div className="rc-progress-text">
            {t("fw.recycle.progressVolume", {
              volume: syncProgress.volume,
              done: syncProgress.done,
              total: syncProgress.total,
            })}
          </div>
          <button type="button" className="btn sm" onClick={onCancelSync}>
            {t("fw.recycle.cancelSync")}
          </button>
        </div>
      )}
    </>
  );
}
