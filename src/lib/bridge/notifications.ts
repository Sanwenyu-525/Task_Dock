//! notifications 域的 IPC 封装：通知与提醒事件。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { SnoozeResult, NotificationPage, NotificationInboxStats, NotificationNavigatePayload } from "../contracts/models";
export const notificationPage = (opts: {
  sourceId?: string;
  since?: string;
  before?: string;
  limit?: number;
} = {}) => invoke<NotificationPage>("notification_page", opts);

export const notificationInboxStats = () =>
  invoke<NotificationInboxStats>("notification_inbox_stats");

export const markNotificationRead = (id: string) => invoke<void>("mark_notification_read", { id });

export const markAllNotificationsRead = () => invoke<void>("mark_all_notifications_read");

/**
 * 首屏就绪：设置已加载且**启动时的停靠恢复结论已确定**，放行主窗口显示。
 *
 * 后端在「上次退出为停靠态」时延后 `show()`：先显示会露出完整主窗口再缩成
 * 胶囊（实测约 1.9s 的矩形窗口）。非停靠启动时窗口早已显示，本调用是 no-op。
 * 幂等，失败不重试（后端有 4s 兜底显示）。
 */
export const notifyUiReady = () => invoke<boolean>("notify_ui_ready");

export const onReminderFired = (cb: () => void): Promise<UnlistenFn> =>
  listen("reminder-fired", () => cb());

/** 延后成功（任意入口）：后端统一广播，主窗口弹带「撤销」的 Toast */
export const onReminderSnoozed = (cb: (payload: SnoozeResult) => void): Promise<UnlistenFn> =>
  listen<SnoozeResult>("reminder-snoozed", (e) => cb(e.payload));

export const onNotification = (cb: () => void): Promise<UnlistenFn> =>
  listen("notification", () => cb());

export const onNotificationNavigate = (
  cb: (payload: NotificationNavigatePayload) => void,
): Promise<UnlistenFn> =>
  listen<NotificationNavigatePayload>("notification-navigate", (e) => cb(e.payload));
