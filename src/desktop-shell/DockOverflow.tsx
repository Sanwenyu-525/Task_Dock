//! Dock「更多固定应用」溢出菜单：超过 8 个固定项收进玻璃浮层，点击启动/切换，右键打开跳转列表。

import { forwardRef, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import type { DesktopShellApp } from "../lib/bridge";
import ShellAppIcon from "./ShellAppIcon";
import { dockOverflowLabel, isPinnedDockApp } from "./dockModel";

interface DockOverflowProps {
  apps: DesktopShellApp[];
  onLaunch: (app: DesktopShellApp) => void;
  onContextMenu: (app: DesktopShellApp, event: ReactMouseEvent<HTMLButtonElement>) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  style?: CSSProperties;
}

const DockOverflow = forwardRef<HTMLDivElement, DockOverflowProps>(function DockOverflow(
  { apps, onLaunch, onContextMenu, onPointerEnter, onPointerLeave, style },
  ref,
) {
  const label = dockOverflowLabel(apps);
  const mixed = label === "更多应用";
  const pinned = apps.filter(isPinnedDockApp);
  const running = apps.filter((app) => !isPinnedDockApp(app));
  const groups = mixed
    ? [{ label: "更多固定应用", apps: pinned }, { label: "更多运行应用", apps: running }].filter((group) => group.apps.length)
    : [{ label: "", apps }];
  return (
    <div
      ref={ref}
      id="dsDockOverflow"
      className="ds-dock-pop ds-dock-overflow"
      role="dialog"
      aria-label={label}
      style={style}
      onContextMenu={(event) => event.preventDefault()}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="ds-dov-head">
        <span>{label}</span>
        <em>{apps.length} 个</em>
      </div>
      <div className="ds-dov-grid">
        {groups.flatMap((group) => [
          ...(group.label ? [<div key={group.label} className="ds-dov-group-label">{group.label}</div>] : []),
          ...group.apps.map((app) => (
          <button
            key={app.target_id}
            type="button"
            className={`ds-dov-app${app.running ? " is-running" : ""}${app.is_foreground ? " is-active" : ""}`}
            data-dock-id={app.target_id}
            aria-label={app.display_name}
            data-tip={app.display_name}
            aria-pressed={app.is_foreground}
            onClick={() => onLaunch(app)}
            onContextMenu={(event) => onContextMenu(app, event)}
          >
            <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} appKey={app.app_user_model_id} name={app.display_name} size={38} />
            <span className="ds-dov-name">{app.display_name}</span>
            {app.running ? <span className="ds-run-dot" aria-hidden="true" /> : null}
          </button>
        )),
        ])}
      </div>
      <div className="ds-dov-foot">
        <span>右键图标查看跳转列表</span>
        <kbd>Esc</kbd>
      </div>
    </div>
  );
});

export default DockOverflow;