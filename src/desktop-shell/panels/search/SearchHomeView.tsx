//! 独立搜索面板空状态：最近搜索 / 推荐应用 / 最近文件 / 快捷操作。

import ShellAppIcon from "../../ShellAppIcon";
import ShellIcon from "../../shellIcons";
import SearchHistoryErrors from "../../SearchHistoryErrors";
import type { DesktopShellApp } from "../../../lib/bridge";
import type { DesktopFileItem } from "../../../lib/bridge/desktopLayer";
import type { SearchActionDef } from "../../searchPanelModel";
import type { TFn } from "./searchLabels";
import { actionIcon, actionDesc } from "./searchLabels";

interface HomeViewProps {
  history: string[];
  historyReading: boolean;
  historyReadFailed: boolean;
  historyRecordFailed: boolean;
  historyClearing: boolean;
  historyClearFailed: boolean;
  recommendedApps: DesktopShellApp[];
  recentFiles: DesktopFileItem[];
  actions: SearchActionDef[];
  actionLabels: Record<string, string>;
  busyId: string | null;
  onPickHistory: (term: string) => void;
  onClearHistory: () => void;
  onRetryHistoryRead: () => void;
  onRetryHistoryRecord: () => void;
  onLaunchApp: (app: DesktopShellApp) => void;
  onOpenFile: (file: DesktopFileItem) => void;
  onRunAction: (def: SearchActionDef) => void;
  t: TFn;
}

export function SearchHomeView(props: HomeViewProps) {
  const { t } = props;
  return (
    <div className="ds-sp-home">
      {props.history.length > 0 || props.historyClearFailed || props.historyReadFailed || props.historyRecordFailed ? (
        <section className="ds-sp-sec" aria-busy={props.historyClearing || props.historyReading}>
          <div className="ds-sp-sec-head">
            <h4>{t("desktopShell.searchHistory")}</h4>
            {props.history.length > 0 || props.historyClearFailed ? (
              <button type="button" className="ds-link" disabled={props.historyClearing} onClick={props.onClearHistory}>
                {t("desktopShell.searchHistoryClear")}
              </button>
            ) : null}
          </div>
          {props.historyClearFailed ? <div className="ds-search-error" role="alert">{t("desktopShell.searchHistoryClearFailed")}</div> : null}
          <SearchHistoryErrors readFailed={props.historyReadFailed} recordFailed={props.historyRecordFailed}
            disabled={props.historyClearing || props.historyReading} onRetryRead={props.onRetryHistoryRead}
            onRetryRecord={props.onRetryHistoryRecord} t={t} />
          <div className="ds-sp-chips">
            {props.history.map((term) => (
              <button key={term} type="button" className="ds-sp-chip" onClick={() => props.onPickHistory(term)}>
                {term}
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {props.recommendedApps.length > 0 ? (
        <section className="ds-sp-sec">
          <div className="ds-sp-sec-head"><h4>{t("desktopShell.searchRecommendedApps")}</h4></div>
          <div className="ds-sp-app-grid">
            {props.recommendedApps.map((app) => (
              <button
                key={app.target_id}
                type="button"
                className="ds-sp-app"
                disabled={props.busyId === app.target_id}
                onClick={() => props.onLaunchApp(app)}
              >
                <ShellAppIcon
                  targetId={app.target_id}
                  exePath={app.exe_path}
                  appKey={app.app_user_model_id || app.app_key}
                  name={app.display_name}
                  size={28}
                />
                <span className="ds-sp-app-txt">
                  <b>{app.display_name}</b>
                  <small>{app.category || t("desktopShell.installedTag")}</small>
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {props.recentFiles.length > 0 ? (
        <section className="ds-sp-sec">
          <div className="ds-sp-sec-head"><h4>{t("desktopShell.searchRecentFiles")}</h4></div>
          <div className="ds-sp-file-list">
            {props.recentFiles.map((file) => (
              <button
                key={file.id}
                type="button"
                className="ds-sp-file"
                disabled={props.busyId === file.id}
                onClick={() => props.onOpenFile(file)}
              >
                <span className="ds-sp-file-ic">
                  <ShellIcon name={file.is_dir ? "folder" : "disk"} size={15} />
                </span>
                <span className="ds-sp-file-txt">
                  <b>{file.name}</b>
                  <small>{file.path}</small>
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <section className="ds-sp-sec">
        <div className="ds-sp-sec-head"><h4>{t("desktopShell.searchQuickActions")}</h4></div>
        <div className="ds-sp-action-list">
          {props.actions.map((def) => (
            <button
              key={def.id}
              type="button"
              className="ds-sp-action"
              onClick={() => props.onRunAction(def)}
            >
              <span className="ds-sp-action-ic"><ShellIcon name={actionIcon(def)} size={14} /></span>
              <span className="ds-sp-action-txt">
                <b>{props.actionLabels[def.id] ?? def.id}</b>
                <small>{actionDesc(def, t)}</small>
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
