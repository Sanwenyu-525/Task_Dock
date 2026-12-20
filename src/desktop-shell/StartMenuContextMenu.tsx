//! 开始菜单固定项右键菜单：应用信息 + 打开文件位置 / 以管理员身份运行。
//! 固定在 Windows 任务栏的增删与卸载不在本菜单伪造，交由系统开始菜单管理。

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
  }, [anchorTop, x, y]);

  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLButtonElement>("button");
    first?.focus({ preventScroll: true });
  }, []);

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
          appKey={app.app_key}
          name={app.display_name}
          size={24}
        />
        <div className="ds-start-ctx-head-txt">
          <b title={app.display_name}>{app.display_name}</b>
          <small>
            {app.category ? `${app.category} · ` : ""}
            已固定到任务栏
          </small>
        </div>
      </div>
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
      <div className="ds-start-ctx-note">固定与卸载请在 Windows 开始菜单中管理</div>
    </div>
  );

  return createPortal(menu, document.body);
}