//! 开始菜单应用右键菜单：应用信息 + 固定/取消固定到任务栏、打开文件位置、
//! 以管理员身份运行、卸载（内联二次确认后由后端调用 Windows 系统入口）。

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DesktopShellApp, DesktopShellAppAction, DesktopShellApps } from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";

export type NativePinAction = Extract<DesktopShellAppAction, "pin_taskbar" | "unpin_taskbar">;
export type NativePinPhase = "idle" | "pending" | "unconfirmed" | "refreshing";

export function hasCompleteNativePinSnapshot(data: DesktopShellApps | null): data is DesktopShellApps {
  return data?.pin_source === "shell_complete" && Array.isArray(data.pinned) && Array.isArray(data.all);
}

/** 仅用权威完整清单和精确身份；库收藏/扫描索引不能当作 Windows 固定属性。
 * 普通库目标非精确成员时只是发起 Pin 意图，实际身份和状态由后端严格预检。
 */
export function nativePinIntent(data: DesktopShellApps | null, targetId: string, readAvailable: boolean): NativePinAction | null {
  if (!readAvailable || !hasCompleteNativePinSnapshot(data) || !targetId || targetId.startsWith("installed:")) return null;
  const pinnedMatches = data.pinned.filter(item => item.target_id === targetId);
  if (pinnedMatches.length === 1) return "unpin_taskbar";
  if (pinnedMatches.length > 0 || targetId.startsWith("winpin:")) return null;
  return data.all.filter(item => item.target_id === targetId).length === 1 ? "pin_taskbar" : null;
}

interface StartMenuContextMenuProps {
  app: DesktopShellApp;
  x: number;
  y: number;
  anchorTop: number;
  pinIntent: NativePinAction | null;
  pinPhase: NativePinPhase;
  onAction: (action: DesktopShellAppAction) => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

export default function StartMenuContextMenu({
  app,
  x,
  y,
  anchorTop,
  pinIntent,
  pinPhase,
  onAction,
  onClose,
}: StartMenuContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState({ left: x, top: y, ready: false });
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const { t } = useLocale();
  const allowedPinIntent = pinPhase === "idle" ? pinIntent : null;
  const headerPinStatus = allowedPinIntent === "unpin_taskbar" ? t("desktopShell.nativePinPinned")
    : allowedPinIntent === "pin_taskbar" ? t("desktopShell.nativePinPreflight") : "";
  const headerStatus = [app.category, headerPinStatus].filter(Boolean).join(" · ");
  const pinLabel = allowedPinIntent === "unpin_taskbar" ? t("desktopShell.nativePinUnpin")
    : allowedPinIntent === "pin_taskbar" ? t("desktopShell.nativePinPin")
      : pinPhase === "pending" || pinPhase === "refreshing" ? t("desktopShell.nativePinPending")
        : pinPhase === "unconfirmed" ? t("desktopShell.nativePinRefreshRequired")
          : t("desktopShell.nativePinUnknown");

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
  }, [anchorTop, x, y, confirmUninstall, headerStatus, pinLabel]);

  useEffect(() => {
    const menu = menuRef.current;
    const focused = document.activeElement;
    if (menu?.contains(focused) && !(focused instanceof HTMLButtonElement && focused.disabled)) return;
    menu?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [confirmUninstall, allowedPinIntent]);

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
          {headerStatus ? <small data-tip={headerStatus}>{headerStatus}</small> : null}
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
            disabled={!allowedPinIntent}
            onClick={() => { if (allowedPinIntent) onAction(allowedPinIntent); }}
          >
            <ShellIcon name="pin" size={15} />
            <span>{pinLabel}</span>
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