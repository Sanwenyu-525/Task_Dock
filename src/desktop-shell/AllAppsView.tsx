//! 开始菜单「全部应用」视图：按显示名排序的应用索引列表；
//! 索引加载中/失败如实提示，不阻塞返回已固定视图。

import { useLocale } from "../hooks/useLocale";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";
import InstalledAppsNotice from "./InstalledAppsNotice";
import type { DesktopShellApp } from "../lib/bridge";

interface Props {
  apps: DesktopShellApp[];
  loading: boolean;
  error: string | null;
  busyId: string | null;
  onBack: () => void;
  onRetryInstalled: () => void;
  onLaunch: (app: DesktopShellApp) => void;
  onAppContextMenu: (event: React.MouseEvent<HTMLButtonElement>, app: DesktopShellApp) => void;
}

export default function AllAppsView({ apps, loading, error, busyId, onBack, onRetryInstalled, onLaunch, onAppContextMenu }: Props) {
  const { t } = useLocale();
  return (
    <div className="ds-allapps">
      <div className="ds-allapps-head">
        <button type="button" className="ds-back-btn" onClick={onBack}>
          <ShellIcon name="chevLeft" size={15} />
          <span>{t("desktopShell.back")}</span>
        </button>
        <div className="ds-sec">
          <span>{t("desktopShell.allApps")}</span>
          <span>{apps.length === 0 && (loading || error) ? "—" : apps.length}</span>
        </div>
      </div>
      {loading ? (
        <div className="ds-allapps-note">{t("desktopShell.appsIndexing")}</div>
      ) : <InstalledAppsNotice loading={loading} error={error} onRetry={onRetryInstalled} />}
      {apps.length === 0 ? (
        !loading && !error ? (
          <div className="ds-empty">
            <strong>{t("desktopShell.emptyTitle")}</strong>
            <span>{t("desktopShell.emptyDesc")}</span>
          </div>
        ) : null
      ) : (
        <div className="ds-allapps-list" aria-label={t("desktopShell.allApps")}>
          {apps.map((app) => (
            <button
              key={app.target_id}
              type="button"
              className="ds-allapps-row"
              data-tip={app.display_name}
              disabled={busyId === app.target_id}
              onClick={() => onLaunch(app)}
              onContextMenu={(event) => onAppContextMenu(event, app)}
            >
              <ShellAppIcon
                targetId={app.target_id}
                exePath={app.exe_path}
                appKey={app.app_key}
                name={app.display_name}
                size={24}
              />
              <span className="ds-rname">{app.display_name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}