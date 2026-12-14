// 回收站视图的状态文案推导（纯函数，不持有任何 React 状态）。
//
// 拆出动机：统计行、同步状态、整卷清空范围与空列表提示原先挤在视图组件里，
// 与列表渲染互相遮挡视线；这里只做「状态 -> 文案」的映射，便于单测覆盖
// 分支，也避免视图里出现四层嵌套三元。
import { formatModified, formatSize } from "../../lib/filesWorkspace/fileMeta";
import type { RecycleStats, RecycleSyncStatus } from "../../lib/bridge";
import type { UseLocaleResult } from "../../hooks/useLocale";

type Translate = UseLocaleResult["t"];

/** 体积卷的展示键：只要有条目就算候选。 */
interface VolumeLike {
  volume: string;
  items: number;
  knownBytes: number;
}

export interface RecycleCopyInput {
  stats: RecycleStats | null;
  statsFailed: boolean;
  sync: RecycleSyncStatus | null;
  inlineJobId: string | null;
  /** 搜索框当前词（非空即视为搜索态）。 */
  search: string;
  emptyVolumes: Set<string>;
  allVolumes: VolumeLike[];
  locale: string;
  t: Translate;
}

export interface RecycleCopy {
  statsText: string;
  lastSyncText: string;
  syncLabel: string;
  emptyCandidates: VolumeLike[];
  emptySelected: VolumeLike[];
  emptyAllSelected: boolean;
  emptyScopeText: string;
  emptyItemCount: number;
  emptyKnownBytes: number;
  emptyScopeCaveat: string | null;
  emptyListText: string;
}

export function deriveRecycleCopy(input: RecycleCopyInput): RecycleCopy {
  const { stats, statsFailed, sync, inlineJobId, search, emptyVolumes, allVolumes, locale, t } = input;
  const numberOf = new Intl.NumberFormat(locale);

  const statsText = stats
    ? t("fw.recycle.statsLine", {
        items: numberOf.format(stats.items),
        files: numberOf.format(stats.files),
        folders: numberOf.format(stats.folders),
        bytes: formatSize(stats.knownBytes),
      })
    : t(statsFailed ? "fw.recycle.statsFailed" : "fw.recycle.loadingStats");

  const lastSyncText = stats?.lastSyncMs ? formatModified(stats.lastSyncMs) : t("fw.recycle.neverSynced");

  const syncLabel = sync?.running
    ? t("fw.recycle.syncing", { done: sync.volumesDone, total: sync.volumesTotal })
    : stats?.state === "partial"
      ? t("fw.recycle.partial")
      : stats?.state === "offline"
        ? t("fw.recycle.offline")
        : t(inlineJobId ? "fw.recycle.emptySnapshot" : "fw.recycle.cached");

  const emptyCandidates = allVolumes.filter((v) => v.items > 0);
  const emptySelected = emptyCandidates.filter((v) => emptyVolumes.has(v.volume));
  const emptyAllSelected = emptyCandidates.length > 0 && emptySelected.length === emptyCandidates.length;
  const emptyScopeText =
    emptySelected.length === 0
      ? t("fw.recycle.emptyScopeNone")
      : emptyAllSelected
        ? t("fw.recycle.emptyScopeAll", { count: emptySelected.length })
        : emptySelected.map((v) => v.volume).join("、");
  const emptyItemCount = emptySelected.reduce((sum, v) => sum + v.items, 0);
  const emptyKnownBytes = emptySelected.reduce((sum, v) => sum + v.knownBytes, 0);
  const emptyScopeCaveat =
    stats && (stats.state === "partial" || stats.state === "offline") ? t("fw.recycle.emptyScopePartial") : null;

  const emptyListText = search
    ? t("fw.recycle.emptySearch")
    : stats?.state === "offline"
      ? t("fw.recycle.emptyListOffline")
      : stats?.state === "partial"
        ? t("fw.recycle.emptyListPartial")
        : stats?.indexedAtMs === 0
          ? t("fw.recycle.emptyListNoIndex")
          : t("fw.recycle.emptyList");

  return {
    statsText,
    lastSyncText,
    syncLabel,
    emptyCandidates,
    emptySelected,
    emptyAllSelected,
    emptyScopeText,
    emptyItemCount,
    emptyKnownBytes,
    emptyScopeCaveat,
    emptyListText,
  };
}
