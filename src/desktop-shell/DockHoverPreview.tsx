//! Dock 悬停窗口预览：应用图标、名称与当前运行窗口列表，点击窗口精确切换到对应 HWND。

import { forwardRef, type CSSProperties } from "react";
import type { DesktopShellApp } from "../lib/bridge";
import ShellAppIcon from "./ShellAppIcon";

interface DockHoverPreviewProps {
  app: DesktopShellApp;
  onFocusWindow: (app: DesktopShellApp, hwnd: number) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  style?: CSSProperties;
}

const DockHoverPreview = forwardRef<HTMLDivElement, DockHoverPreviewProps>(function DockHoverPreview(
  { app, onFocusWindow, onPointerEnter, onPointerLeave, style },
  ref,
) {
  const windows = app.windows ?? [];
  return (
    <div
      ref={ref}
      className="ds-dock-pop ds-dock-preview"
      role="dialog"
      aria-label={`${app.display_name} 窗口预览`}
      style={style}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="ds-dock-pop-head">
        <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} appKey={app.app_user_model_id} name={app.display_name} size={34} />
        <div className="ds-dock-pop-title">
          <b>{app.display_name}</b>
          <span>{windows.length > 0 ? `运行中 · ${windows.length} 个窗口` : app.running ? "运行中" : "未运行"}</span>
        </div>
      </div>
      {windows.length > 0 ? (
        <>
          <div className="ds-dock-pop-sec">窗口</div>
          <div className="ds-dock-pop-list">
            {windows.slice(0, 4).map((window, index) => (
              <button
                key={`${window.hwnd}-${index}`}
                type="button"
                className={`ds-dock-pop-win${window.is_foreground ? " is-current" : ""}`}
                data-tip={window.title}
                onClick={() => onFocusWindow(app, window.hwnd)}
              >
                <span className="ds-dock-pop-dot" aria-hidden="true" />
                <span className="ds-dock-pop-win-title">{window.title || `${app.display_name} 窗口`}</span>
                {window.is_minimized ? <span className="ds-dock-pop-tag">已最小化</span> : null}
              </button>
            ))}
            {windows.length > 4 ? (
              <div className="ds-dock-pop-more">还有 {windows.length - 4} 个窗口 · 右键查看全部</div>
            ) : null}
          </div>
        </>
      ) : (
        <div className="ds-dock-pop-hint">{app.running ? "点击图标切换到应用" : "点击图标启动应用"}</div>
      )}
    </div>
  );
});

export default DockHoverPreview;