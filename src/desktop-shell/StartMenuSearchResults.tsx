//! 开始菜单搜索视图：应用分组与 Task Dock 内容分组，统一 listbox 键盘行与内部滚动。

import type { RefObject } from "react";
import type { DesktopShellApp } from "../lib/bridge";
import type { GlobalSearchGroup, GlobalSearchResult } from "../lib/globalSearchBridge";
import type { useLocale } from "../hooks/useLocale";
import ShellAppIcon from "./ShellAppIcon";
import InstalledAppsNotice from "./InstalledAppsNotice";
import {
  availableSearchCategories,
  contentBusyKey,
  contentRowKey,
  filterContentGroups,
  SEARCH_FILTER_ALL,
  searchCategoryLabel,
  searchItemSubtitle,
} from "./startMenuSearchModel";

interface StartMenuSearchResultsProps {
  results: DesktopShellApp[];
  contentGroups: GlobalSearchGroup[];
  activeFilter: string;
  rowIndexByKey: Map<string, number>;
  selectedIndex: number;
  busyId: string | null;
  contentLoading: boolean;
  contentError: string | null;
  installedLoading: boolean;
  installedError: string | null;
  onRetryInstalled: () => void;
  listRef: RefObject<HTMLDivElement | null>;
  onSelect: (index: number) => void;
  onFilterChange: (filter: string) => void;
  onLaunchApp: (app: DesktopShellApp) => void;
  onOpenContent: (item: GlobalSearchResult) => void;
  onRetryContent: () => void;
  t: ReturnType<typeof useLocale>["t"];
}

export default function StartMenuSearchResults({
  results,
  contentGroups,
  activeFilter,
  rowIndexByKey,
  selectedIndex,
  busyId,
  contentLoading,
  contentError,
  installedLoading,
  installedError,
  onRetryInstalled,
  listRef,
  onSelect,
  onFilterChange,
  onLaunchApp,
  onOpenContent,
  onRetryContent,
  t,
}: StartMenuSearchResultsProps) {
  const resultCount = rowIndexByKey.size;
  const filterCategories = availableSearchCategories(contentGroups);
  const visibleGroups = filterContentGroups(contentGroups, activeFilter);
  const showApps = activeFilter === SEARCH_FILTER_ALL;
  const visibleApps = showApps ? results : [];
  const appIndexPending = showApps && (installedLoading || Boolean(installedError));

  return (
    <div className="ds-search-view">
      {resultCount > 0 ? (
        <div className="ds-sec">
          <span>{t("desktopShell.resultCount", { count: resultCount })}</span>
          <span>{t("desktopShell.keyboardTips")}</span>
        </div>
      ) : null}
      {filterCategories.length > 0 ? (
        <div
          className="ds-search-filters"
          role="group"
          aria-label={t("desktopShell.searchFilterLabel")}
        >
          {[SEARCH_FILTER_ALL, ...filterCategories].map((category) => {
            const active = category === activeFilter;
            const label =
              category === SEARCH_FILTER_ALL
                ? t("desktopShell.searchFilterAll")
                : searchCategoryLabel(category);
            return (
              <button
                key={category}
                type="button"
                className={`ds-search-filter${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => onFilterChange(category)}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : null}
      {showApps ? <InstalledAppsNotice loading={installedLoading} error={installedError} onRetry={onRetryInstalled} showLoading /> : null}
      <div
        ref={listRef}
        className="ds-search-scroll"
        role="listbox"
        aria-label={t("desktopShell.resultCount", { count: resultCount })}
      >
        {visibleApps.length > 0 ? (
          <div className="ds-search-group" role="group" aria-label={t("desktopShell.searchAppsGroup")}>
            <div className="ds-search-group-head">
              <span>{t("desktopShell.searchAppsGroup")}</span>
              <small>{visibleApps.length}</small>
            </div>
            {visibleApps.map((app) => {
              const index = rowIndexByKey.get(`app:${app.target_id}`) ?? -1;
              const isSelected = index === selectedIndex;
              return (
                <button
                  key={app.target_id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-search-index={index}
                  className={`ds-res-row${isSelected ? " is-sel" : ""}`}
                  disabled={busyId === app.target_id}
                  onMouseEnter={() => onSelect(index)}
                  onClick={() => onLaunchApp(app)}
                >
                  <ShellAppIcon
                    targetId={app.target_id}
                    exePath={app.exe_path}
                    appKey={app.app_user_model_id || app.app_key}
                    name={app.display_name}
                    size={28}
                  />
                  <span className="ds-res-name">{app.display_name}</span>
                  {app.category ? (
                    <span className="ds-res-cat">
                      {app.target_id.startsWith("installed:")
                        ? t("desktopShell.installedTag")
                        : app.category}
                    </span>
                  ) : null}
                  <span className="ds-go" aria-hidden="true">↵</span>
                </button>
              );
            })}
          </div>
        ) : null}
        {visibleGroups.map((group) => {
          const label = searchCategoryLabel(group.category);
          return (
            <div key={group.category} className="ds-search-group" role="group" aria-label={label}>
              <div className="ds-search-group-head">
                <span>{label}</span>
                <small>
                  {group.items.length}
                  {group.has_more ? ` · ${t("desktopShell.searchMore")}` : ""}
                </small>
              </div>
              {group.items.map((item) => {
                const rowKey = contentRowKey(group.category, item);
                const index = rowIndexByKey.get(rowKey) ?? -1;
                const isSelected = index === selectedIndex;
                const rowBusy = busyId === contentBusyKey(item);
                return (
                  <button
                    key={rowKey}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-search-index={index}
                    className={`ds-res-row ds-search-row${isSelected ? " is-sel" : ""}`}
                    disabled={busyId !== null}
                    onMouseEnter={() => onSelect(index)}
                    onClick={() => onOpenContent(item)}
                  >
                    <span className={`ds-search-badge is-${group.category}`}>{label}</span>
                    <span className="ds-search-row-text">
                      <span className="ds-res-name">{item.title}</span>
                      <span className="ds-search-sub">{searchItemSubtitle(item)}</span>
                    </span>
                    <span className="ds-go" aria-hidden="true">{rowBusy ? "…" : "↵"}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
        {contentLoading ? (
          <div className="ds-search-state" role="status">{t("desktopShell.searchContentLoading")}</div>
        ) : null}
        {contentError ? (
          <div className="ds-search-error" role="alert">
            <span>{t("desktopShell.searchContentFailed", { reason: contentError })}</span>
            <button type="button" className="ds-link" onClick={onRetryContent}>
              {t("desktopShell.retry")}
            </button>
          </div>
        ) : null}
      </div>
      {resultCount === 0 && !contentLoading && !contentError && !appIndexPending ? (
        <div className="ds-empty">
          <strong>{t("desktopShell.noResults")}</strong>
          <span>{t("desktopShell.noResultsHint")}</span>
          <span>{t("desktopShell.searchEmptyHint")}</span>
        </div>
      ) : null}
    </div>
  );
}