//! 任务栏与托盘右键菜单的纯数据模型（对齐原型 v7 `tray-ctx`）：
//! 按触发区域返回标题与菜单项，动作只使用真实可执行的系统动作 / 面板 / 快速设置意图。

import type {
  DesktopShellMetrics,
  DesktopShellPanelName,
  DesktopShellSystemAction,
} from "../lib/bridge";
import type { QuickPanelIntent } from "./quickPanelIntent";

export type ShellContextZone =
  | "taskbar"
  | "wifi"
  | "volume"
  | "battery"
  | "bt"
  | "sysmon"
  | "clock"
  | "tray"
  | "desktop"
  | "native"
  | "ime";

export type ShellContextCommand =
  | { type: "system"; action: DesktopShellSystemAction }
  | { type: "panel"; panel: DesktopShellPanelName }
  | { type: "quick"; intent?: QuickPanelIntent }
  | { type: "refresh_metrics" }
  | { type: "native_preview"; preview: boolean }
  | { type: "restore_native" }
  | { type: "autohide"; enabled: boolean };

export interface ShellContextItem {
  id: string;
  label?: string;
  hint?: string;
  action?: ShellContextCommand;
  divider?: boolean;
}

export interface ShellContextSpec {
  zone: ShellContextZone;
  title: string;
  items: ShellContextItem[];
}

const divider = (id: string): ShellContextItem => ({ id, divider: true });

function wifiTitle(metrics: DesktopShellMetrics | null): string {
  const network = metrics?.network;
  return `Wi‑Fi · ${network?.wifi_ssid ?? (network?.connected ? "已连接" : "未连接")}`;
}

function volumeTitle(metrics: DesktopShellMetrics | null): string {
  return `音量 · ${metrics?.volume != null ? `${metrics.volume}%` : "--"}`;
}

function batteryTitle(metrics: DesktopShellMetrics | null): string {
  const battery = metrics?.battery;
  return battery?.percent != null ? `电池 · ${Math.round(battery.percent)}%` : "电池";
}

function bluetoothTitle(metrics: DesktopShellMetrics | null): string {
  const count = metrics?.bluetooth.length ?? 0;
  return `蓝牙 · ${count > 0 ? `${count} 台设备` : "未发现设备"}`;
}

function sysmonTitle(metrics: DesktopShellMetrics | null): string {
  return `系统资源 · 内存 ${metrics ? `${Math.round(metrics.memory.percent)}%` : "--"}`;
}

export function buildShellContextSpec(
  zone: ShellContextZone,
  metrics: DesktopShellMetrics | null,
  autoHide = false,
): ShellContextSpec {
  switch (zone) {
    case "wifi":
      return {
        zone,
        title: wifiTitle(metrics),
        items: [
          { id: "wifi-list", label: "选择 Wi‑Fi 网络", action: { type: "quick", intent: { sub: "wifi" } } },
          { id: "wifi-quick", label: "打开快速设置", action: { type: "quick" } },
          divider("wifi-div"),
          { id: "wifi-settings", label: "网络和 Internet 设置", action: { type: "system", action: "open_wifi_settings" } },
        ],
      };
    case "volume":
      return {
        zone,
        title: volumeTitle(metrics),
        items: [
          { id: "volume-mixer", label: "打开音量混合器", action: { type: "quick", intent: { mixer: true } } },
          { id: "volume-quick", label: "打开快速设置", action: { type: "quick" } },
          divider("volume-div"),
          { id: "volume-settings", label: "声音设置", action: { type: "system", action: "open_sound_settings" } },
        ],
      };
    case "battery":
      return {
        zone,
        title: batteryTitle(metrics),
        items: [
          { id: "battery-plans", label: "选择电源方案", action: { type: "quick", intent: { sub: "power" } } },
          { id: "battery-quick", label: "打开快速设置", action: { type: "quick" } },
          divider("battery-div"),
          { id: "battery-settings", label: "电源和电池设置", action: { type: "system", action: "open_battery_settings" } },
        ],
      };
    case "bt":
      return {
        zone,
        title: bluetoothTitle(metrics),
        items: [
          { id: "bt-list", label: "蓝牙设备列表", action: { type: "quick", intent: { sub: "bt" } } },
          { id: "bt-detail", label: "设备电量详情", action: { type: "panel", panel: "bt" } },
          { id: "bt-quick", label: "打开快速设置", action: { type: "quick" } },
          divider("bt-div"),
          { id: "bt-settings", label: "蓝牙和设备设置", action: { type: "system", action: "open_bluetooth_settings" } },
        ],
      };
    case "sysmon":
      return {
        zone,
        title: sysmonTitle(metrics),
        items: [
          { id: "sysmon-open", label: "打开系统资源面板", action: { type: "panel", panel: "sysmon" } },
          { id: "sysmon-refresh", label: "刷新占用", action: { type: "refresh_metrics" } },
          divider("sysmon-div"),
          { id: "sysmon-taskmgr", label: "任务管理器", hint: "Ctrl+Shift+Esc", action: { type: "system", action: "open_task_manager" } },
        ],
      };
    case "clock":
      return {
        zone,
        title: "时间和日期",
        items: [
          { id: "clock-cal", label: "日历和通知", action: { type: "panel", panel: "cal" } },
          { id: "clock-datetime", label: "调整日期和时间", action: { type: "system", action: "open_datetime_settings" } },
          divider("clock-div"),
          { id: "clock-notif", label: "通知设置", action: { type: "system", action: "open_notification_settings" } },
        ],
      };
    case "tray":
      return {
        zone,
        title: "系统托盘",
        items: [
          { id: "tray-open", label: "打开托盘图标面板", action: { type: "panel", panel: "tray" } },
          { id: "tray-settings", label: "任务栏设置", action: { type: "system", action: "open_taskbar_settings" } },
          { id: "tray-taskview", label: "任务视图", hint: "Win+Tab", action: { type: "system", action: "task_view" } },
        ],
      };
    case "desktop":
      return {
        zone,
        title: "显示桌面",
        items: [
          { id: "desktop-show", label: "显示 / 恢复桌面", hint: "Win+D", action: { type: "system", action: "show_desktop" } },
          { id: "desktop-settings", label: "任务栏设置", action: { type: "system", action: "open_taskbar_settings" } },
        ],
      };
    case "native":
      return {
        zone,
        title: "原生任务栏",
        items: [
          { id: "native-preview", label: "临时显示原生任务栏与托盘", action: { type: "native_preview", preview: true } },
          { id: "native-mode", label: "切回 Windows 原生任务栏", action: { type: "restore_native" } },
          divider("native-div"),
          { id: "native-beauty", label: "恢复 Task Dock 任务栏", action: { type: "native_preview", preview: false } },
        ],
      };
    case "ime":
      return {
        zone,
        title: `输入法 · ${metrics?.ime ?? "英"}`,
        items: [
          { id: "ime-open", label: "打开输入法面板", action: { type: "panel", panel: "ime" } },
          divider("ime-div"),
          { id: "ime-settings", label: "语言与区域设置", action: { type: "system", action: "open_language_settings" } },
        ],
      };
    case "taskbar":
    default:
      return {
        zone: "taskbar",
        title: "任务栏",
        items: [
          { id: "taskbar-taskview", label: "任务视图", hint: "Win+Tab", action: { type: "system", action: "task_view" } },
          { id: "taskbar-desktop", label: "显示桌面", hint: "Win+D", action: { type: "system", action: "show_desktop" } },
          { id: "taskbar-autohide", label: autoHide ? "自动隐藏（已开启）" : "自动隐藏", hint: autoHide ? "✓" : undefined, action: { type: "autohide", enabled: autoHide } },
          { id: "taskbar-settings", label: "任务栏设置", action: { type: "system", action: "open_taskbar_settings" } },
          divider("taskbar-div"),
          { id: "taskbar-taskmgr", label: "任务管理器", hint: "Ctrl+Shift+Esc", action: { type: "system", action: "open_task_manager" } },
        ],
      };
  }
}