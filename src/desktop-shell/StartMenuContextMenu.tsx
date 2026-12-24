//! 开始菜单应用右键菜单：应用信息 + 固定/取消固定到任务栏、打开文件位置、
//! 以管理员身份运行、卸载（内联二次确认后由后端调用 Windows 系统入口）。

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DesktopShellApp, DesktopShellAppAction } from "../lib/bridge";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";

interface StartMenuContextMenuProps {
  app: DesktopShellApp;
  x: number;
  y: number;
  anchorTop: number;
  onAction: (action: DesktopShellAppAction) => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

export default function StartMenuContextMenu({
  app,
  x,
  y,
  anchorTop,
  onAction,
  onClose,
}: StartMenuContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState({ left: x, top: y, ready: false });
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const pinned = Boolean(app.is_pinned);

  useEffect(() => {
    setConfirmUninstall(false);
  }, [app.target_id, x, y]);

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const left = Math.min(
      window.innerWidth - rect.width - VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, x),
    );
    let top = Math.max(VIEWPORT_MARGIN, y);
    if (top + rect.height > window.innerHeight - VIEWPORT_MARGIN) {
      const above = anchorTop - rect.height - 6;
      top =
        above >= VIEWPORT_MARGIN
          ? above
          : Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);
    }
    setPosition({ left, top, ready: true });
  }, [anchorTop, x, y, confirmUninstall]);

  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLButtonElement>("button");
    first?.focus({ preventScroll: true });
  }, [confirmUninstall]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onBlur = () => onClose();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [onClose]);

  const menu = (
    <div
      ref={menuRef}
      className="ds-start-ctx"
      role="menu"
      aria-label="开始菜单应用菜单"
      style={{
        left: position.left,
        top: position.top,
        visibility: position.ready ? "visible" : "hidden",
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="ds-start-ctx-head">
        <ShellAppIcon
          targetId={app.target_id}
          exePath={app.exe_path}
          appKey={app.app_user_model_id || app.app_key}
          name={app.display_name}
          size={24}
        />
        <div className="ds-start-ctx-head-txt">
          <b data-tip={app.display_name}>{app.display_name}</b>
          <small>
            {app.category ? `${app.category} · ` : ""}
            {pinned ? "已固定到任务栏" : "未固定到任务栏"}
          </small>
        </div>
      </div>
      {confirmUninstall ? (
        <div className="ds-start-ctx-confirm" role="alertdialog" aria-label="确认卸载应用">
          <div className="ds-start-ctx-confirm-txt">
            确认卸载「{app.display_name}」？将调用 Windows 卸载入口，具体确认由系统卸载程序完成。
          </div>
          <div className="ds-start-ctx-confirm-actions">
            <button
              type="button"
              role="menuitem"
              className="ds-start-ctx-btn"
              onClick={() => setConfirmUninstall(false)}
            >
              取消
            </button>
            <button
              type="button"
              role="menuitem"
              className="ds-start-ctx-btn is-danger"
              onClick={() => onAction("uninstall")}
            >
              确认卸载
            </button>
          </div>
        </div>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            className="ds-start-ctx-item"
            onClick={() => onAction(pinned ? "unpin_taskbar" : "pin_taskbar")}
          >
            <ShellIcon name="pin" size={15} />
            <span>{pinned ? "从任务栏取消固定" : "固定到任务栏"}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ds-start-ctx-item"
            onClick={() => onAction("open_location")}
          >
            <ShellIcon name="folder" size={15} />
            <span>打开文件位置</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ds-start-ctx-item"
            onClick={() => onAction("run_as_admin")}
          >
            <ShellIcon name="shield" size={15} />
            <span>以管理员身份运行</span>
          </button>
          <div className="ds-start-ctx-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="ds-start-ctx-item is-danger"
            onClick={() => setConfirmUninstall(true)}
          >
            <ShellIcon name="trash" size={15} />
            <span>卸载</span>
          </button>
        </>
      )}
    </div>
  );

  return createPortal(menu, document.body);
}