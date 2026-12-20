//! 桌面壳层（Desktop Shell）IPC 封装：设置页与三岛 / 共享浮层窗口共用。
//!
//! 业务调用统一经 `../errors` 的 invokeCommand；事件走 `@tauri-apps/api/event`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";

export type DesktopShellPanelName =
  | "menu"
  | "quick"
  | "cal"
  | "tray"
  | "bt"
  | "sysmon"
  | "weather"
  | "ime";

/** 与 Rust `desktop_shell::DesktopShellStatus` 对齐。 */
export interface DesktopShellStatus {
  supported: boolean;
  enabled: boolean;
  desired: boolean;
  appbar_registered: boolean;
  taskbar_hidden: boolean;
  reserved_height_px: number;
  hook_active: boolean;
  menu_open: boolean;
  active_panel: string | null;
  win_key_enabled: boolean;
  last_error: string | null;
  crash_recovered: boolean;
  /** v3：当前是否处于「临时查看原生任务栏/托盘」预览。 */
  native_preview: boolean;
}

export type PermissionState = "unspecified" | "allowed" | "denied" | "unavailable";

export interface DesktopShellIntegrationsStatus {
  packaged: boolean;
  package_name: string | null;
  notifications: PermissionState;
  calendar: PermissionState;
  location: PermissionState;
  radios: PermissionState;
}

export interface RadiosState {
  available: boolean;
  wifi: boolean;
  bluetooth: boolean;
  airplane: boolean;
  wifi_supported: boolean;
  bluetooth_supported: boolean;
  message: string | null;
}

/** 与 Rust `desktop_shell::ime::ImeLayout` 对齐。 */
export interface DesktopShellImeLayout {
  /** 键盘布局句柄的十六进制标识（不透明，仅回传给切换命令）。 */
  hkl: string;
  name: string;
  short: string;
  lang_id: number;
  active: boolean;
}

/** 与 Rust `desktop_shell::ime::ImeState` 对齐。 */
export interface DesktopShellImeState {
  available: boolean;
  current_hkl: string;
  current_name: string;
  current_short: string;
  layouts: DesktopShellImeLayout[];
  message: string | null;
}

/** 与 Rust `desktop_shell::audio::AudioOutputDevice` 对齐。 */
export interface DesktopShellAudioOutput {
  id: string;
  name: string;
  is_default: boolean;
}

/** 与 Rust `desktop_shell::audio::AudioState` 对齐（Core Audio 活动播放设备）。 */
export interface DesktopShellAudioState {
  available: boolean;
  default_id: string | null;
  outputs: DesktopShellAudioOutput[];
  message: string | null;
}

/** 与 Rust `desktop_shell::power::PowerPlan` 对齐（powercfg /list）。 */
export interface DesktopShellPowerPlan {
  id: string;
  name: string;
  active: boolean;
}

/** 与 Rust `desktop_shell::power::PowerState` 对齐（系统电源方案）。 */
export interface DesktopShellPowerState {
  available: boolean;
  active_id: string | null;
  plans: DesktopShellPowerPlan[];
  message: string | null;
}

/** 与 Rust `desktop_shell::wifi::WifiNetwork` 对齐。 */
export interface DesktopShellWifiNetwork {
  ssid: string;
  /** 0–100 信号质量。 */
  signal: number;
  /** 安全类型展示文案（WPA2‑Personal / WPA3‑Personal / 开放等）。 */
  security: string;
  secured: boolean;
  connected: boolean;
  has_profile: boolean;
  connectable: boolean;
}

export interface DesktopShellWifiNetworks {
  available: boolean;
  current_ssid: string | null;
  networks: DesktopShellWifiNetwork[];
  message: string | null;
}

/** 与 Rust `desktop_shell::ShellApp` 对齐。 */
export interface DesktopShellApp {
  target_id: string;
  display_name: string;
  /** 真实可执行文件路径；未匹配应用库的 Windows 固定项用于 `winpin:` 图标回退。 */
  exe_path?: string;
  /** 开始菜单全量索引条目的扫描身份（exe 小写路径或 UWP AUMID），用于 `nav_app_icon` 与启动复核。 */
  app_key?: string;
  /** 开始菜单全量索引条目来源：startmenu | registry | uwp | known | app_paths。 */
  source?: string;
  category: string;
  favorite: boolean;
  /** 名称、exe 词干、拼音首字母、全拼、分类（均已小写）。 */
  search_keys: string[];
  last_used_at: string | null;
  use_count: number;
  /** 当前有同名 exe 进程在运行。 */
  running: boolean;
  /** 当前前台窗口属于该应用。 */
  is_foreground: boolean;
  /** 是否来自任务栏固定项（Dock 拖拽重排只作用于固定项）。 */
  is_pinned?: boolean;
  /** 当前运行窗口摘要（Dock 悬停预览 / 右键跳转列表使用）。 */
  windows?: DesktopShellWindowInfo[];
}

export interface DesktopShellWindowInfo {
  hwnd: number;
  title: string;
  is_foreground: boolean;
  is_minimized?: boolean;
}

export interface DesktopShellApps {
  dock: DesktopShellApp[];
  pinned: DesktopShellApp[];
  recent: DesktopShellApp[];
  all: DesktopShellApp[];
  total_apps: number;
}

export interface DesktopShellLaunchResult {
  success: boolean;
  fallback_used?: boolean;
  reason?: string | null;
  verification_level?: string | null;
  created_at?: string;
}

export interface DesktopShellPanelEvent {
  panel: DesktopShellPanelName | null;
  open: boolean;
  reason?: string;
  focusSearch?: boolean;
}

/** 兼容首版菜单事件。 */
export interface DesktopShellMenuVisibility {
  open: boolean;
  reason?: string;
  focusSearch?: boolean;
}

export interface BatteryInfo {
  percent: number | null;
  charging: boolean;
  on_ac: boolean;
  minutes_remaining: number | null;
}

export interface MemoryInfo {
  total_bytes: number;
  used_bytes: number;
  percent: number;
}

export interface DiskInfo {
  letter: string;
  label: string;
  total_bytes: number;
  free_bytes: number;
  used_bytes: number;
  percent: number;
}

export interface BluetoothDevice {
  id: string;
  name: string;
  battery: number | null;
}

export interface NetworkInfo {
  connected: boolean;
  wifi_ssid: string | null;
}

/** 与 Rust `desktop_shell::metrics::ShellMetrics` 对齐。 */
export interface DesktopShellMetrics {
  battery: BatteryInfo | null;
  memory: MemoryInfo;
  disks: DiskInfo[];
  bluetooth: BluetoothDevice[];
  network: NetworkInfo;
  volume: number | null;
  brightness: number | null;
  user_name: string;
  /** 当前前台窗口键盘布局简写（中 / 英）。 */
  ime: string;
  /** 未读通知数量。 */
  unread_notifications: number;
  /** v3：系统无线电真实状态。 */
  radios: RadiosState;
}

/** 系统媒体会话摘要（快速设置媒体卡切换用）。 */
export interface MediaSessionSummary {
  /** 来源应用 AUMID（同一应用一个会话）。 */
  id: string;
  source: string;
  title: string;
  artist: string;
  status: string;
}

/** 与 Rust `desktop_shell::media::MediaState` 对齐（Windows GSMTC 媒体会话）。 */
export interface MediaSessionState {
  available: boolean;
  /** 当前返回状态对应的会话 id（来源 AUMID）。 */
  session_id?: string;
  title: string;
  artist: string;
  album: string;
  /** 当前曲目专辑封面 data URL；无封面为 null/undefined。 */
  art_url?: string | null;
  /** 来源应用 AUMID，由前端映射为友好名称。 */
  source: string;
  status: "playing" | "paused" | "stopped" | "changing" | "opened" | "closed" | "unknown";
  can_play: boolean;
  can_pause: boolean;
  can_next: boolean;
  can_prev: boolean;
  can_seek: boolean;
  position_ms: number;
  duration_ms: number;
  /** 可切换的系统媒体会话列表。 */
  sessions?: MediaSessionSummary[];
  message: string | null;
}

export type DesktopShellMediaAction = "play" | "pause" | "toggle" | "next" | "previous" | "seek";

export interface WeatherHour {
  time: string;
  temperature: number;
  code: number;
  key: string;
}

export interface WeatherNow {
  available: boolean;
  city: string;
  temperature: number | null;
  weather_code: number;
  description: string;
  icon_key: string;
  hourly: WeatherHour[];
  aqi?: number | null;
  aqi_level?: string | null;
  location_source?: string;
  location_status?: string;
}

export interface WeatherSettings {
  city: string | null;
  location_status: PermissionState;
  packaged: boolean;
}

export interface SystemNotification {
  id: number;
  app_name: string;
  title: string;
  body: string;
  created_at: string;
}

export interface NotificationCenter {
  permission: PermissionState;
  system: SystemNotification[];
  taskdock: DesktopShellNotificationItem[];
  unread: number;
}

export interface LocalCalendarEvent {
  id: string;
  subject: string;
  start: string;
  end: string;
  all_day: boolean;
  location: string;
  details: string;
  organizer: string;
}

export interface LocalCalendarResult {
  status: PermissionState;
  month: string;
  events: LocalCalendarEvent[];
  message: string | null;
}

export interface TrayItem {
  id: string;
  group: "system" | "taskdock" | "explorer";
  label: string;
  icon: string;
  confirm: boolean;
}

export interface DesktopShellAgendaTask {
  id: string;
  title: string;
  due_at: string;
  status: string;
  priority: number;
  category: string;
}

export interface DesktopShellNotificationItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  created_at: string;
}

export interface DesktopShellAgenda {
  month: string;
  tasks: DesktopShellAgendaTask[];
  notifications: DesktopShellNotificationItem[];
}

export type DesktopShellSystemAction =
  | "lock"
  | "sleep"
  | "shutdown"
  | "restart"
  | "task_view"
  | "show_desktop"
  | "open_account"
  | "open_wifi_settings"
  | "open_bluetooth_settings"
  | "open_airplane_settings"
  | "open_battery_settings"
  | "open_display_settings"
  | "open_sound_settings"
  | "open_personalization_settings"
  | "open_language_settings"
  | "open_all_settings"
  | "open_taskbar_settings"
  | "open_datetime_settings"
  | "open_notification_settings"
  | "open_task_manager";

export type BackdropKind = "dock" | "weather" | "tray";

export const desktopShellStatus = () => invoke<DesktopShellStatus>("desktop_shell_status");

export const desktopShellSetEnabled = (enabled: boolean) =>
  invoke<DesktopShellStatus>("desktop_shell_set_enabled", { enabled });

export const desktopShellRestoreNative = () =>
  invoke<DesktopShellStatus>("desktop_shell_restore_native");

export const desktopShellApps = () => invoke<DesktopShellApps>("desktop_shell_apps");

/** 输入法面板：当前前台窗口输入法与系统已安装键盘布局列表。 */
export const desktopShellImeState = () =>
  invoke<DesktopShellImeState>("desktop_shell_ime_state");

/** 切换当前前台窗口的键盘布局（`hkl` 必须来自 `desktopShellImeState`）。 */
export const desktopShellSetImeLayout = (hkl: string) =>
  invoke<boolean>("desktop_shell_set_ime_layout", { hkl });

/** 快速设置「声音输出」子页：系统活动播放设备与默认输出。 */
export const desktopShellAudioState = () =>
  invoke<DesktopShellAudioState>("desktop_shell_audio_state");

/** 切换系统默认声音输出设备（`id` 必须来自 `desktopShellAudioState`）。 */
export const desktopShellSetAudioOutput = (id: string) =>
  invoke<DesktopShellAudioState>("desktop_shell_set_audio_output", { id });

/** 快速设置「电源与电池」子页：系统电源方案列表与活动方案。 */
export const desktopShellPowerState = () =>
  invoke<DesktopShellPowerState>("desktop_shell_power_state");

/** 切换系统活动电源方案（`id` 必须来自 `desktopShellPowerState`）。 */
export const desktopShellSetPowerPlan = (id: string) =>
  invoke<DesktopShellPowerState>("desktop_shell_set_power_plan", { id });

/** 保存 Dock 固定项拖拽后的自定义顺序（仅影响 Dock 展示顺序，不改 Windows 固定目录）。 */
export const desktopShellSetDockOrder = (order: string[]) =>
  invoke<boolean>("desktop_shell_set_dock_order", { order });

/** 保存开始菜单固定项拖拽后的自定义顺序（与 Dock 顺序相互独立）。 */
export const desktopShellSetStartPinnedOrder = (order: string[]) =>
  invoke<boolean>("desktop_shell_set_start_pinned_order", { order });

export type DesktopShellAppAction = "open_location" | "run_as_admin";

/** 开始菜单固定项右键动作：由后端按 target_id 解析真实路径后执行。 */
export const desktopShellAppAction = (targetId: string, action: DesktopShellAppAction) =>
  invoke<boolean>("desktop_shell_app_action", { targetId, action });

/** 关闭某个 Dock 应用目标的窗口；`hwnd` 为空时关闭该目标全部窗口，返回已消失的窗口数。 */
export const desktopShellCloseAppWindows = (targetId: string, hwnd?: number | null) =>
  invoke<number>("desktop_shell_close_app_windows", { targetId, hwnd: hwnd ?? null });

/** 开始菜单全量已安装应用索引（复用 app_discovery 扫描缓存；不含 advanced 项）。 */
export const desktopShellInstalledApps = () =>
  invoke<DesktopShellApp[]>("desktop_shell_installed_apps");

export const desktopShellLaunch = (targetId: string) =>
  invoke<DesktopShellLaunchResult>("desktop_shell_launch", { targetId });

export const desktopShellOpenMenu = (focusSearch = false) =>
  invoke<DesktopShellStatus>("desktop_shell_open_menu", { focusSearch });

export const desktopShellCloseMenu = () =>
  invoke<DesktopShellStatus>("desktop_shell_close_menu");

export const desktopShellTogglePanel = (panel: DesktopShellPanelName) =>
  invoke<DesktopShellStatus>("desktop_shell_toggle_panel", { panel });

/** 直接打开指定浮层面板（同面板已打开时仅聚焦，不切换为关闭）。 */
export const desktopShellOpenPanel = (panel: DesktopShellPanelName) =>
  invoke<DesktopShellStatus>("desktop_shell_open_panel", { panel });

export const desktopShellSetDockMetrics = (width: number, height: number) =>
  invoke<boolean>("desktop_shell_set_dock_metrics", { width, height });

export const desktopShellSetIslandMetrics = (width: number, height: number) =>
  invoke<boolean>("desktop_shell_set_island_metrics", { width, height });

export const desktopShellSetMenuHeight = (height: number) =>
  invoke<boolean>("desktop_shell_set_menu_height", { height });

export const desktopShellSetFlyoutMetrics = (width: number, height: number) =>
  invoke<boolean>("desktop_shell_set_flyout_metrics", { width, height });

/** 岛屿磨砂背景快照（data URL）；窗口只能读取自身对应的区域。 */
export const desktopShellBackdrop = (kind: BackdropKind = "dock") =>
  invoke<string | null>("desktop_shell_backdrop", { kind });

export const desktopShellMetrics = () => invoke<DesktopShellMetrics>("desktop_shell_metrics");

/** v7：读取系统当前媒体会话（GSMTC）。 */
export const desktopShellMedia = (sessionId?: string | null) =>
  invoke<MediaSessionState>("desktop_shell_media", {
    sessionId: sessionId ?? null,
  });

export const desktopShellMediaAction = (
  action: DesktopShellMediaAction,
  positionMs?: number,
  sessionId?: string | null,
) =>
  invoke<MediaSessionState>("desktop_shell_media_action", {
    action,
    positionMs: positionMs == null ? null : Math.round(positionMs),
    sessionId: sessionId ?? null,
  });

export const desktopShellSetVolume = (percent: number) =>
  invoke<void>("desktop_shell_set_volume", { percent: Math.round(percent) });

export const desktopShellSetBrightness = (percent: number) =>
  invoke<void>("desktop_shell_set_brightness", { percent: Math.round(percent) });

export const desktopShellSystemAction = (action: DesktopShellSystemAction) =>
  invoke<void>("desktop_shell_system_action", { action });

export const desktopShellWeather = (refresh = false) =>
  invoke<WeatherNow>("desktop_shell_weather", { refresh });

export const desktopShellAgenda = (month?: string) =>
  invoke<DesktopShellAgenda>("desktop_shell_agenda", { month: month ?? null });

export const desktopShellClearNotifications = () =>
  invoke<number>("desktop_shell_clear_notifications");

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

/** 开始菜单最近搜索历史（最多 8 条，最新在前）。 */
export const desktopShellSearchHistory = () =>
  invoke<string[]>("desktop_shell_search_history");

/** 记录一次搜索词（在打开/启动结果时调用），返回更新后的历史。 */
export const desktopShellRecordSearch = (keyword: string) =>
  invoke<string[]>("desktop_shell_record_search", { keyword });

export const desktopShellClearSearchHistory = () =>
  invoke<string[]>("desktop_shell_clear_search_history");

// ── v3 系统深度集成 ─────────────────────────────────────────

export const desktopShellIntegrationsStatus = () =>
  invoke<DesktopShellIntegrationsStatus>("desktop_shell_integrations_status");

export const desktopShellRequestPermission = (kind: "notifications" | "calendar" | "location" | "radios") =>
  invoke<PermissionState>("desktop_shell_request_permission", { kind });

export const desktopShellSetRadio = (kind: "wifi" | "bluetooth" | "airplane", enabled: boolean) =>
  invoke<RadiosState>("desktop_shell_set_radio", { kind, enabled });

/** 读取可用 Wi‑Fi 网络列表；`scan=true` 时先触发系统 WLAN 扫描（约 1 秒）。 */
export const desktopShellWifiNetworks = (scan = false) =>
  invoke<DesktopShellWifiNetworks>("desktop_shell_wifi_networks", { scan });

/** 连接 Wi‑Fi；已保存/开放网络无需密码，WPA/WPA2‑Personal 新网络需提供密码。 */
export const desktopShellWifiConnect = (ssid: string, password?: string | null) =>
  invoke<string>("desktop_shell_wifi_connect", { ssid, password: password || null });

export const desktopShellNotificationCenter = () =>
  invoke<NotificationCenter>("desktop_shell_notification_center");

export const desktopShellClearSystemNotification = (id: number) =>
  invoke<boolean>("desktop_shell_clear_system_notification", { id });

export const desktopShellClearSystemNotifications = () =>
  invoke<boolean>("desktop_shell_clear_system_notifications");

export const desktopShellLocalCalendar = (month?: string) =>
  invoke<LocalCalendarResult>("desktop_shell_local_calendar", { month: month ?? null });

export const desktopShellWeatherSettings = () =>
  invoke<WeatherSettings>("desktop_shell_weather_settings");

export const desktopShellSetWeatherCity = (city: string | null) =>
  invoke<WeatherSettings>("desktop_shell_set_weather_city", { city });

export const desktopShellTrayItems = () =>
  invoke<TrayItem[]>("desktop_shell_tray_items");

export const desktopShellTrayAction = (id: string) =>
  invoke<void>("desktop_shell_tray_action", { id });

export const desktopShellSetNativePreview = (preview: boolean) =>
  invoke<DesktopShellStatus>("desktop_shell_set_native_preview", { preview });

export const onDesktopShellNativePreview = (
  cb: (payload: { active: boolean }) => void,
): Promise<UnlistenFn> =>
  listen<{ active: boolean }>("desktop-shell://native-preview", (event) => {
    cb({ active: Boolean(event.payload?.active) });
  });

export const onDesktopShellIntegrationsChanged = (cb: () => void): Promise<UnlistenFn> =>
  listen("desktop-shell://integrations-changed", () => cb());

export const onDesktopShellMenuVisibility = (
  cb: (payload: DesktopShellMenuVisibility) => void,
): Promise<UnlistenFn> =>
  listen<DesktopShellMenuVisibility>("desktop-shell://menu-visibility", (event) => {
    const payload = event.payload ?? { open: false };
    cb({ open: Boolean(payload.open), reason: payload.reason, focusSearch: payload.focusSearch });
  });

export const onDesktopShellPanel = (
  cb: (payload: DesktopShellPanelEvent) => void,
): Promise<UnlistenFn> =>
  listen<DesktopShellPanelEvent>("desktop-shell://panel", (event) => {
    const payload = event.payload ?? { panel: null, open: false };
    cb({
      panel: payload.panel ?? null,
      open: Boolean(payload.open),
      reason: payload.reason,
      focusSearch: payload.focusSearch,
    });
  });

export const onDesktopShellAppsChanged = (cb: () => void): Promise<UnlistenFn> =>
  listen("desktop-shell://apps-changed", () => cb());

/** 与 Rust `desktop_shell::audio_mixer::AudioMixerSession` 对齐（按应用合并后的音频会话）。 */
export interface DesktopShellAudioMixerSession {
  id: string;
  name: string;
  process: string | null;
  volume: number;
  session_count: number;
}

/** 与 Rust `desktop_shell::audio_mixer::AudioMixerState` 对齐（默认输出设备上的应用音量）。 */
export interface DesktopShellAudioMixerState {
  available: boolean;
  sessions: DesktopShellAudioMixerSession[];
  message: string | null;
}

export const desktopShellAudioSessions = () =>
  invoke<DesktopShellAudioMixerState>("desktop_shell_audio_sessions");

/** 调整指定应用分组的音量（0-100）；`sessionId` 必须来自 `desktopShellAudioSessions`。 */
export const desktopShellSetAudioSessionVolume = (sessionId: string, percent: number) =>
  invoke<DesktopShellAudioMixerState>("desktop_shell_set_audio_session_volume", {
    sessionId,
    percent: Math.round(percent),
  });