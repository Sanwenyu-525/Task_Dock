//! Dock 右键跳转列表：应用窗口清单（精确切换 / 单个关闭）、打开应用与关闭全部窗口。

import { forwardRef, type CSSProperties } from "react";
import type { DesktopShellApp } from "../lib/bridge";
import ShellAppIcon from "./ShellAppIcon";

interface DockContextMenuProps {
  app: DesktopShellApp;
  onFocusWindow: (app: DesktopShellApp, hwnd: number) => void;
  onLaunch: (app: DesktopShellApp) => void;
  onCloseWindows: (app: DesktopShellApp, hwnd: number | null) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  style?: CSSProperties;
}

const DockContextMenu = forwardRef<HTMLDivElement, DockContextMenuProps>(function DockContextMenu(
  { app, onFocusWindow, onLaunch, onCloseWindows, onPointerEnter, onPointerLeave, style },
  ref,
) {
  const windows = app.windows ?? [];
  return (
    <div
      ref={ref}
      className="ds-dock-pop ds-dock-menu"
      role="menu"
      aria-label={`${app.display_name} 跳转列表`}
      style={style}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="ds-dock-menu-head">
        <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} appKey={app.app_user_model_id} name={app.display_name} size={28} />
        <div className="ds-dock-menu-head-txt">
          <b>{app.display_name}</b>
          <span>{windows.length > 0 ? `${windows.length} 个窗口` : app.running ? "运行中" : "未运行"}</span>
        </div>
      </div>

      {windows.length > 0 ? (
        <>
          <div className="ds-dock-menu-sec">窗口</div>
          {windows.map((window, index) => (
            <div
              key={`${window.hwnd}-${index}`}
              className={`ds-dock-menu-win${window.is_foreground ? " is-current" : ""}`}
            >
              <button
                type="button"
                role="menuitem"
                className="ds-dock-menu-win-main"
                data-tip={window.title}
                onClick={() => onFocusWindow(app, window.hwnd)}
              >
                <span className="ds-dock-pop-dot" aria-hidden="true" />
                <span className="ds-dock-menu-win-title">{window.title || `${app.display_name} 窗口`}</span>
                {window.is_minimized ? <span className="ds-dock-pop-tag">已最小化</span> : null}
              </button>
              <button
                type="button"
                className="ds-dock-menu-win-close"
                aria-label={`关闭 ${window.title || app.display_name}`}
                data-tip="关闭窗口"
                onClick={() => onCloseWindows(app, window.hwnd)}
              >
                ×
              </button>
            </div>
          ))}
        </>
      ) : app.running ? (
        <button type="button" role="menuitem" className="ds-dock-menu-item" onClick={() => onLaunch(app)}>
          <span>切换到应用</span>
        </button>
      ) : (
        <button type="button" role="menuitem" className="ds-dock-menu-item" onClick={() => onLaunch(app)}>
          <span>打开应用</span>
        </button>
      )}

      {windows.length > 0 ? (
        <>
          <div className="ds-dock-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="ds-dock-menu-item is-danger"
            onClick={() => onCloseWindows(app, null)}
          >
            <span>{windows.length > 1 ? "关闭所有窗口" : "关闭窗口"}</span>
            <span className="ds-dock-menu-kbd">{windows.length > 1 ? `${windows.length} 个` : "关闭"}</span>
          </button>
        </>
      ) : null}
    </div>
  );
});

export default DockContextMenu;