//! 独立搜索面板结果视图：分类范围标签 + 分组合并扁平行 + 空态 / 加载 / 失败提示。

import ShellAppIcon from "../../ShellAppIcon";
import ShellIcon from "../../shellIcons";
import InstalledAppsNotice from "../../InstalledAppsNotice";
import { searchCategoryLabel } from "../../startMenuSearchModel";
import type { SearchRow, SearchScope } from "../../searchPanelModel";
import { actionDesc, actionIcon, actionLabel, SCOPES } from "./searchLabels";
import type { TFn } from "./searchLabels";

interface ResultRowProps {
  row: SearchRow;
  index: number;
  selected: boolean;
  busy: boolean;
  onSelect: (index: number) => void;
  onActivate: (row: SearchRow) => void;
  t: TFn;
}

function ResultRow({ row, index, selected, busy, onSelect, onActivate, t }: ResultRowProps) {
  const className = `ds-sp-row${selected ? " is-sel" : ""}`;
  if (row.kind === "app") {
    const app = row.app;
    return (
      <button
        type="button"
        role="option"
        aria-selected={selected}
        data-search-index={index}
        className={className}
        disabled={busy}
        onMouseEnter={() => onSelect(index)}
        onClick={() => onActivate(row)}
      >
        <ShellAppIcon
          targetId={app.target_id}
          exePath={app.exe_path}
          appKey={app.app_user_model_id || app.app_key}
          name={app.display_name}
          size={28}
        />
        <span className="ds-sp-row-txt">
          <b>{app.display_name}</b>
          <small>{app.target_id.startsWith("installed:") ? t("desktopShell.installedTag") : app.category}</small>
        </span>
        <span className="ds-go" aria-hidden="true">↵</span>
      </button>
    );
  }
  if (row.kind === "file") {
    const file = row.file;
    return (
      <button
        type="button"
        role="option"
        aria-selected={selected}
        data-search-index={index}
        className={className}
        disabled={busy}
        onMouseEnter={() => onSelect(index)}
        onClick={() => onActivate(row)}
      >
        <span className="ds-sp-row-ic">
          <ShellIcon name={file.is_dir ? "folder" : "disk"} size={16} />
        </span>
        <span className="ds-sp-row-txt">
          <b>{file.name}</b>
          <small>{file.path}</small>
        </span>
        <span className="ds-sp-row-meta">{file.ext || t("desktopShell.searchFolderType")}</span>
      </button>
    );
  }
  if (row.kind === "content") {
    const item = row.item;
    return (
      <button
        type="button"
        role="option"
        aria-selected={selected}
        data-search-index={index}
        className={className}
        disabled={busy}
        onMouseEnter={() => onSelect(index)}
        onClick={() => onActivate(row)}
      >
        <span className={`ds-search-badge is-${row.category}`}>{searchCategoryLabel(row.category)}</span>
        <span className="ds-sp-row-txt">
          <b>{item.title}</b>
          <small>{item.subtitle || item.snippet || item.kind}</small>
        </span>
        <span className="ds-go" aria-hidden="true">{busy ? "…" : "↵"}</span>
      </button>
    );
  }
  if (row.kind === "web") {
    return (
      <button
        type="button"
        role="option"
        aria-selected={selected}
        data-search-index={index}
        data-testid="ds-sp-web-row"
        className={className}
        disabled={busy}
        onMouseEnter={() => onSelect(index)}
        onClick={() => onActivate(row)}
      >
        <span className="ds-sp-row-ic"><ShellIcon name="search" size={16} /></span>
        <span className="ds-sp-row-txt">
          <b>{t("desktopShell.searchWebRow", { query: row.query })}</b>
          <small>{t("desktopShell.searchWebDetail")}</small>
        </span>
        <span className="ds-go" aria-hidden="true">{busy ? "…" : "↗"}</span>
      </button>
    );
  }
  const def = row.action;
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      data-search-index={index}
      className={className}
      onMouseEnter={() => onSelect(index)}
      onClick={() => onActivate(row)}
    >
      <span className="ds-sp-row-ic"><ShellIcon name={actionIcon(def)} size={16} /></span>
      <span className="ds-sp-row-txt">
        <b>{actionLabel(def, t)}</b>
        <small>{actionDesc(def, t)}</small>
      </span>
      <span className="ds-go" aria-hidden="true">↵</span>
    </button>
  );
}

interface ResultsViewProps {
  rows: SearchRow[];
  counts: Record<SearchScope, number>;
  scope: SearchScope;
  selectedIndex: number;
  busyId: string | null;
  contentLoading: boolean;
  contentError: string | null;
  filesError: string | null;
  installedLoading: boolean;
  installedError: string | null;
  onRetryInstalled: () => void;
  onSelect: (index: number) => void;
  onScopeChange: (scope: SearchScope) => void;
  onActivate: (row: SearchRow) => void;
  onRetryContent: () => void;
  t: TFn;
}

export function SearchResultsView(props: ResultsViewProps) {
  const { t } = props;
  const showApps = props.scope === "all" || props.scope === "apps";
  const appIndexPending = showApps && (props.installedLoading || Boolean(props.installedError));
  const scopeTabs = SCOPES.map((scope) => ({
    ...scope,
    count: props.counts[scope.id],
  }));
  return (
    <div className="ds-sp-results">
      <div className="ds-sp-scopes" role="group" aria-label={t("desktopShell.searchFilterLabel")}>
        {scopeTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`ds-sp-scope${tab.id === props.scope ? " is-active" : ""}`}
            aria-pressed={tab.id === props.scope}
            disabled={tab.count === 0}
            onClick={() => props.onScopeChange(tab.id)}
          >
            {t(tab.labelKey)}
            <em>{tab.count}</em>
          </button>
        ))}
      </div>

      {showApps ? <InstalledAppsNotice loading={props.installedLoading} error={props.installedError} onRetry={props.onRetryInstalled} showLoading /> : null}
      <div className="ds-sp-scroll" role="listbox" aria-label={t("desktopShell.resultCount", { count: props.rows.length })}>
        {props.rows.map((row, index) => (
          <ResultRow
            key={row.key}
            row={row}
            index={index}
            selected={index === props.selectedIndex}
            busy={props.busyId === row.key}
            onSelect={props.onSelect}
            onActivate={props.onActivate}
            t={t}
          />
        ))}

        {props.contentLoading ? (
          <div className="ds-search-state" role="status">{t("desktopShell.searchContentLoading")}</div>
        ) : null}
        {props.contentError ? (
          <div className="ds-search-error" role="alert">
            <span>{t("desktopShell.searchContentFailed", { reason: props.contentError })}</span>
            <button type="button" className="ds-link" onClick={props.onRetryContent}>
              {t("desktopShell.retry")}
            </button>
          </div>
        ) : null}
        {props.filesError ? (
          <div className="ds-search-error" role="alert">
            <span>{t("desktopShell.searchFilesFailed", { reason: props.filesError })}</span>
          </div>
        ) : null}

        {props.rows.length === 0 && !props.contentLoading && !props.contentError && !appIndexPending ? (
          <div className="ds-empty">
            <strong>{t("desktopShell.noResults")}</strong>
            <span>{t("desktopShell.noResultsHint")}</span>
            <span>{t("desktopShell.searchEmptyHint")}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
