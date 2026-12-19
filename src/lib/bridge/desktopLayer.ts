//! 桌面层（Desktop Layer）IPC 封装：设置页与桌面层窗口共用。
//!
//! 业务调用统一经 `../errors` 的 invokeCommand；事件走 `@tauri-apps/api/event`。

import { invokeCommand as invoke } from "../errors";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** 与 Rust `desktop_layer::DesktopLayerStatus` 对齐。 */
export interface DesktopLayerStatus {
  supported: boolean;
  /** 运行态：窗口已创建并成功挂到桌面壁纸层。 */
  enabled: boolean;
  /** 设置期望值（下次启动按此恢复）。 */
  desired: boolean;
  /** 隐身：隐藏胶囊，只留恢复拉手。 */
  hidden: boolean;
  /** 桌面是否在前台；不在前台时页面停止动画与定时器。 */
  desktop_foreground: boolean;
  watcher_active: boolean;
  /** 主屏工作区（物理像素，`[left, top, right, bottom]`）；读不到时为 null。 */
  work_area: [number, number, number, number] | null;
  last_error: string | null;
}

export const desktopLayerStatus = () => invoke<DesktopLayerStatus>("desktop_layer_status");

export const desktopLayerSetEnabled = (enabled: boolean) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_enabled", { enabled });

export const desktopLayerSetHidden = (hidden: boolean) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_hidden", { hidden });

/** 桌面前台 / 离开桌面。由后台事件驱动，不做轮询。 */
export const onDesktopLayerVisibility = (
  cb: (desktopForeground: boolean) => void,
): Promise<UnlistenFn> =>
  listen<{ desktop_foreground?: boolean }>("desktop-layer://visibility", (event) => {
    cb(Boolean(event.payload?.desktop_foreground));
  });

/** 隐身状态变化（另一个窗口切换时同步）。 */
export const onDesktopLayerHidden = (cb: (hidden: boolean) => void): Promise<UnlistenFn> =>
  listen<{ hidden?: boolean }>("desktop-layer://hidden", (event) => {
    cb(Boolean(event.payload?.hidden));
  });
