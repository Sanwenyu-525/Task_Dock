import type { ComponentProps, ReactNode } from "react";
import { useLocale } from "../../../hooks/useLocale";

type PaneEmptyDirectoryProps = {
  onContextMenu?: ComponentProps<"div">["onContextMenu"];
  filterActive: boolean;
  searchFailed: boolean;
  searchRunning: boolean;
  noMatchMayBeIncomplete: boolean;
  usingStaleSearchListing: boolean;
  searchSettled: boolean;
  scannedCount: number;
  dirHasMore: boolean;
  unfilteredCount: number;
  locale: string;
  tabSearch: string;
  tabFilter: string | undefined;
  clipboardReady: boolean;
  onCreateFolder: () => void;
  onPaste: () => void;
  onRefresh: () => void;
  onCancelSearch: () => void;
  onRetrySearch: () => void;
  onClearSearch: () => void;
  onClearFilter: () => void;
  pagingEntry: ReactNode;
};

/**
 * 目录内容区空态：真实空目录 / 搜索无结果 / 筛选无结果共用一块区域与空白处右键。
 * 空态按钮按“搜索中、搜索失败、有搜索词、有筛选、都没有”分层给出可执行动作。
 */
export default function PaneEmptyDirectory({
  onContextMenu,
  filterActive,
  searchFailed,
  searchRunning,
  noMatchMayBeIncomplete,
  usingStaleSearchListing,
  searchSettled,
  scannedCount,
  dirHasMore,
  unfilteredCount,
  locale,
  tabSearch,
  tabFilter,
  clipboardReady,
  onCreateFolder,
  onPaste,
  onRefresh,
  onCancelSearch,
  onRetrySearch,
  onClearSearch,
  onClearFilter,
  pagingEntry,
}: PaneEmptyDirectoryProps) {
  const { t } = useLocale();
  const zh = locale.startsWith("zh");
  const filterNone = (tabFilter ?? "all") === "all";

  return (
    <div className="fw-body-empty" onContextMenu={onContextMenu}>
      <p>
        {filterActive
          ? searchFailed
            ? zh
              ? "搜索未完成，当前结果可能不完整"
              : "Search incomplete — results may be partial"
            : searchRunning
              ? zh
                ? `正在搜索完整目录… 已扫描 ${scannedCount.toLocaleString()} 项`
                : `Searching the full folder… ${scannedCount.toLocaleString()} scanned`
              : noMatchMayBeIncomplete
                ? usingStaleSearchListing
                  ? zh
                    ? "未能刷新目录，旧列表中没有匹配"
                    : "Could not refresh this folder; no matches in the previous listing"
                  : zh
                    ? "结果可能不完整：已读取的条目中没有匹配"
                    : "Results may be incomplete: no matches among readable entries"
                : searchSettled
                  ? !dirHasMore && unfilteredCount > 0
                    ? zh
                      ? "当前搜索或筛选无匹配，目录中仍有 " + unfilteredCount.toLocaleString() + " 项"
                      : "No matches for the current search or filter; " + unfilteredCount.toLocaleString() + " items in this folder"
                    : t("fw.pane.noMatch")
                  : zh
                    ? "已加载的部分没有匹配；目录还有未加载内容"
                    : "No match in loaded items; more entries are not loaded yet"
          : t("fw.pane.emptyDir")}
      </p>
      <div className="fw-empty-dir-actions">
        {searchRunning && (
          <button type="button" className="btn sm" onClick={onCancelSearch}>
            {zh ? "取消搜索" : "Cancel search"}
          </button>
        )}
        {searchFailed && (
          <button type="button" className="btn sm" onClick={onRetrySearch}>
            {t("common.retry")}
          </button>
        )}
        {tabSearch && (
          <button type="button" className="btn sm" onClick={onClearSearch}>
            {zh ? "清空搜索" : "Clear search"}
          </button>
        )}
        {!filterNone && (
          <button type="button" className="btn sm" onClick={onClearFilter}>
            {zh ? "清除筛选" : "Clear filter"}
          </button>
        )}
        {!tabSearch && filterNone && (
          <>
            <button type="button" className="btn sm" onClick={onCreateFolder}>
              {t("fw.menu.newFolder")}
            </button>
            <button type="button" className="btn sm" disabled={!clipboardReady} onClick={onPaste}>
              {t("fw.menu.paste")}
            </button>
            <button type="button" className="btn sm" onClick={onRefresh}>
              {t("fw.menu.refresh")}
            </button>
          </>
        )}
      </div>
      {/* 空结果不等于目录读完：分页入口独立于结果列表。 */}
      {pagingEntry}
    </div>
  );
}
