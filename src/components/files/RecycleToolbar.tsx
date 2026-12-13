//! 回收站筛选工具栏：搜索、类型、磁盘、排序、大小/时间筛选与批量动作入口。
//!
//! 全部是受控输入：值与回调都由调用方持有，本组件不缓存查询状态，也不决定禁用策略
//! （禁用条件由调用方按「是否有可恢复项 / 是否有选择 / 是否在跑任务」算好传入）。

import { useLocale } from "../../hooks/useLocale";
import { SearchField, Select } from "../ui";
import { SORT_OPTIONS } from "./recycleMeta";
import type { KindKey, SortKey } from "./recycleMeta";

export interface RecycleToolbarProps {
  searchInput: string;
  onSearchInput: (value: string) => void;
  kind: KindKey;
  onKind: (value: KindKey) => void;
  volume: string;
  onVolume: (value: string) => void;
  allVolumes: ReadonlyArray<{ volume: string; items: number }>;
  sort: SortKey;
  onSort: (value: SortKey) => void;
  dir: "asc" | "desc";
  onDir: (value: "asc" | "desc") => void;
  sizeFilter: "all" | "100mb" | "1gb";
  onSizeFilter: (value: "all" | "100mb" | "1gb") => void;
  ageFilter: "all" | "7d" | "30d" | "1y";
  onAgeFilter: (value: "all" | "7d" | "30d" | "1y") => void;
  onStartSync: () => void;
  syncRunning: boolean;
  restorableCount: number;
  actionsBusy: boolean;
  onRestore: () => void;
  selectedCount: number;
  onPurge: () => void;
  selectedAllAnomaly: boolean;
  canEmpty: boolean;
  onOpenEmpty: () => void;
}

export default function RecycleToolbar({
  searchInput,
  onSearchInput,
  kind,
  onKind,
  volume,
  onVolume,
  allVolumes,
  sort,
  onSort,
  dir,
  onDir,
  sizeFilter,
  onSizeFilter,
  ageFilter,
  onAgeFilter,
  onStartSync,
  syncRunning,
  restorableCount,
  actionsBusy,
  onRestore,
  selectedCount,
  onPurge,
  selectedAllAnomaly,
  canEmpty,
  onOpenEmpty,
}: RecycleToolbarProps) {
  const { t, locale } = useLocale();
  const isZh = locale.startsWith("zh");
  return (
    <div className="rc-toolbar">
      <SearchField
        value={searchInput}
        onChange={onSearchInput}
        ariaLabel={t("fw.recycle.search")}
        placeholder={t("fw.recycle.searchPlaceholder")}
        size="compact"
        className="rc-search"
      />
      <Select
        value={kind}
        onChange={(v) => onKind(v as KindKey)}
        ariaLabel={t("fw.recycle.kind")}
        options={[
          { value: "all", label: t("fw.recycle.kindAll") },
          { value: "file", label: t("fw.recycle.kindFile") },
          { value: "folder", label: t("fw.recycle.kindFolder") },
        ]}
      />
      <Select
        value={volume}
        onChange={onVolume}
        ariaLabel={t("fw.recycle.volume")}
        options={[
          { value: "all", label: t("fw.recycle.allVolumes") },
          ...allVolumes.map((v) => ({ value: v.volume, label: `${v.volume} (${v.items})` })),
        ]}
      />
      <Select
        value={sort}
        onChange={(v) => onSort(v as SortKey)}
        ariaLabel={t("fw.recycle.sort")}
        options={SORT_OPTIONS.map((o) => ({ value: o.value, label: isZh ? o.zh : o.en }))}
      />
      <button
        type="button"
        className="btn sm"
        aria-label={t("fw.recycle.toggleDir")}
        data-tip={dir === "desc" ? t("fw.recycle.desc") : t("fw.recycle.asc")}
        onClick={() => onDir(dir === "desc" ? "asc" : "desc")}
      >
        {dir === "desc" ? "↓" : "↑"}
      </button>
      <Select
        value={sizeFilter}
        onChange={(v) => onSizeFilter(v as typeof sizeFilter)}
        ariaLabel={t("fw.recycle.sizeFilter")}
        options={[
          { value: "all", label: t("fw.recycle.anySize") },
          { value: "100mb", label: t("fw.recycle.over100mb") },
          { value: "1gb", label: t("fw.recycle.over1gb") },
        ]}
      />
      <Select
        value={ageFilter}
        onChange={(v) => onAgeFilter(v as typeof ageFilter)}
        ariaLabel={t("fw.recycle.ageFilter")}
        options={[
          { value: "all", label: t("fw.recycle.anyTime") },
          { value: "7d", label: t("fw.recycle.last7d") },
          { value: "30d", label: t("fw.recycle.last30d") },
          { value: "1y", label: t("fw.recycle.lastYear") },
        ]}
      />

      <div className="rc-actions">
        <button type="button" className="btn sm" onClick={onStartSync} disabled={syncRunning}>
          {t("fw.recycle.sync")}
        </button>
        <button
          type="button"
          className="btn sm"
          disabled={restorableCount === 0 || actionsBusy}
          onClick={onRestore}
        >
          {t("fw.recycle.restore")}
        </button>
        <button
          type="button"
          className="btn sm danger"
          disabled={selectedCount === 0 || actionsBusy}
          onClick={onPurge}
        >
          {selectedAllAnomaly ? t("fw.recycle.purgeIndexOnly") : t("fw.recycle.purge")}
        </button>
        <button
          type="button"
          className="btn sm danger"
          disabled={!canEmpty || actionsBusy}
          onClick={onOpenEmpty}
        >
          {t("fw.recycle.empty")}
        </button>
      </div>
    </div>
  );
}
