//! 桌面壳层通知横幅桥接：待展示队列、忽略 / 查看 / 定位与实时事件。
//! 从 desktopShell.ts 拆出，desktopShell.ts 以 export * 保持导出路径不变。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";

/** 与 Rust `desktop_shell::notification_tracker::NotificationBannerItem` 对齐。 */
export interface DesktopShellNotificationBanner {
  key: string;
  source: "system" | "taskdock";
  app_name: string;
  title: string;
  body: string;
  created_at: string;
}

export interface DesktopShellNotificationBannerEvent {
  items: DesktopShellNotificationBanner[];
}

export interface DesktopShellNotificationFocusEvent {
  key: string;
}

export interface DesktopShellNotificationsChangedEvent {
  unread: number;
}

/** 当前待展示的通知横幅队列（横幅窗口加载 / 重连时对齐）。 */
export const desktopShellNotificationBanners = () =>
  invoke<DesktopShellNotificationBanner[]>("desktop_shell_notification_banners");

/** 忽略 / 关闭当前横幅：仅从待展示队列移除，不删除通知中心条目。 */
export const desktopShellDismissNotificationBanner = (key: string) =>
  invoke<DesktopShellNotificationBanner[]>("desktop_shell_dismiss_notification_banner", { key });

/** 点击横幅「查看」：打开日历通知面板并定位高亮对应通知。 */
export const desktopShellOpenNotificationBanner = (key: string) =>
  invoke<void>("desktop_shell_open_notification_banner", { key });

/** 通知中心挂载时一次性消费待定位通知 key。 */
export const desktopShellTakeNotificationFocus = () =>
  invoke<string | null>("desktop_shell_take_notification_focus");

export const onDesktopShellNotificationBanner = (
  cb: (payload: DesktopShellNotificationBannerEvent) => void,
): Promise<UnlistenFn> =>
  listen<{ items?: DesktopShellNotificationBanner[] }>(
    "desktop-shell://notification-banner",
    (event) => {
      const items = Array.isArray(event.payload?.items) ? event.payload.items : [];
      cb({ items });
    },
  );

export const onDesktopShellNotificationFocus = (
  cb: (payload: DesktopShellNotificationFocusEvent) => void,
): Promise<UnlistenFn> =>
  listen<{ key?: string }>("desktop-shell://notification-focus", (event) => {
    const key = event.payload?.key;
    if (typeof key === "string" && key) cb({ key });
  });

export const onDesktopShellNotificationsChanged = (
  cb: (payload: DesktopShellNotificationsChangedEvent) => void,
): Promise<UnlistenFn> =>
  listen<{ unread?: number }>("desktop-shell://notifications-changed", (event) => {
    const value = Number(event.payload?.unread);
    cb({ unread: Number.isFinite(value) && value > 0 ? Math.floor(value) : 0 });
  });