/**
 * @vitest-environment jsdom
 */
//! QuickPanel 右键菜单意图消费测试：从 panels.test.tsx 拆出，保持面板测试单文件在规模阈值内。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    getSettings: vi.fn(async () => ({ theme: "dark", visual_preset: "frosted" })),
    onSettingsChanged: vi.fn(async () => () => {}),
    onDesktopShellPanel: vi.fn(async () => () => {}),
    desktopShellStatus: vi.fn(async () => ({ active_panel: null })),
    desktopShellMetrics: vi.fn(async () => ({
      battery: { percent: 86, charging: false, on_ac: false, minutes_remaining: 260 },
      memory: { total_bytes: 32 * 1024 ** 3, used_bytes: 22 * 1024 ** 3, percent: 69 },
      disks: [
        { letter: "C:", label: "OS", total_bytes: 1024 ** 4, free_bytes: 256 * 1024 ** 3, used_bytes: 768 * 1024 ** 3, percent: 75 },
      ],
      bluetooth: [
        { id: "bt-1", name: "Keychron K3", battery: 92 },
        { id: "bt-2", name: "AirPods Pro", battery: 68 },
      ],
      network: { connected: true, wifi_ssid: "Task Dock 5G" },
      volume: 62,
      brightness: 72,
      user_name: "沈文源",
      ime: "中",
      unread_notifications: 2,
      radios: {
        available: true,
        wifi: true,
        bluetooth: true,
        airplane: false,
        wifi_supported: true,
        bluetooth_supported: true,
        message: null,
      },
    })),
    desktopShellWeather: vi.fn(async () => ({
      available: true,
      city: "杭州",
      temperature: 12.4,
      weather_code: 2,
      description: "多云",
      icon_key: "cloudSun",
      hourly: [
        { time: "现在", temperature: 12.4, code: 2, key: "cloudSun" },
        { time: "17:00", temperature: 11.0, code: 3, key: "cloud" },
      ],
      aqi: 42,
      aqi_level: "优",
      location_source: "auto",
      location_status: "allowed",
    })),
    desktopShellAgenda: vi.fn(async () => ({
      month: "2026-12",
      tasks: [
        { id: "t1", title: "完成桌面壳层真机验收", due_at: new Date().toISOString(), status: "pending", priority: 1, category: "开发" },
      ],
      notifications: [
        { id: "n1", kind: "reminder", title: "任务提醒", body: "桌面壳层真机验收", created_at: new Date().toISOString() },
      ],
    })),
    desktopShellClearNotifications: vi.fn(async () => 1),
    desktopShellClearSystemNotifications: vi.fn(async () => true),
    desktopShellTakeNotificationFocus: vi.fn(async () => null),
    onDesktopShellNotificationFocus: vi.fn(async () => () => {}),
    onDesktopShellNotificationsChanged: vi.fn(async () => () => {}),
    desktopShellLocalCalendar: vi.fn(async () => ({
      status: "unavailable",
      month: "2026-12",
      events: [],
      message: "需要打包身份与授权",
    })),
    desktopShellNotificationCenter: vi.fn(async () => ({
      permission: "unavailable",
      system: [],
      taskdock: [
        { id: "n1", kind: "reminder", title: "任务提醒", body: "桌面壳层真机验收", created_at: new Date().toISOString() },
      ],
      unread: 1,
    })),
    desktopShellSetRadio: vi.fn(async () => ({
      available: true,
      wifi: false,
      bluetooth: true,
      airplane: false,
      wifi_supported: true,
      bluetooth_supported: true,
      message: null,
    })),
    desktopShellTrayItems: vi.fn(async () => ({ visible: "read", overflow: "read", items: [
      { id: "task_view", group: "system", label: "任务视图", icon: "taskview", confirm: false },
      { id: "lock", group: "system", label: "锁定", icon: "lock", confirm: false },
      { id: "explorer_tray:o:12:42,6:436c617368", group: "explorer", label: "Clash Verge", icon: "tray", confirm: false },
      { id: "taskdock_workspace", group: "taskdock", label: "Task Dock 工作台", icon: "spark", confirm: false },
      { id: "taskdock_quit", group: "taskdock", label: "退出 Task Dock", icon: "power", confirm: true },
    ] })),
    desktopShellTrayAction: vi.fn(async () => undefined),
    desktopShellSetNativePreview: vi.fn(async () => ({})),
    desktopShellRestoreNative: vi.fn(async () => ({})),
    desktopShellSetVolume: vi.fn(async () => undefined),
    desktopShellSetBrightness: vi.fn(async () => undefined),
    desktopShellMedia: vi.fn(async () => ({
      available: true,
      session_id: "cloudmusic.exe",
      title: "拟态液态玻璃",
      artist: "Glasswave",
      album: "Liquid Dreams",
      art_url: null,
      source: "cloudmusic.exe",
      status: "playing",
      can_play: true,
      can_pause: true,
      can_next: true,
      can_prev: true,
      can_seek: true,
      position_ms: 48000,
      duration_ms: 214000,
      sessions: [
        { id: "cloudmusic.exe", source: "cloudmusic.exe", title: "拟态液态玻璃", artist: "Glasswave", status: "playing" },
        { id: "Spotify.exe", source: "Spotify.exe", title: "Midnight Drive", artist: "Nova", status: "paused" },
      ],
      message: null,
    })),
    desktopShellMediaAction: vi.fn(async (action: string, positionMs?: number, sessionId?: string) => ({
      available: true,
      session_id: sessionId ?? "cloudmusic.exe",
      title: "拟态液态玻璃",
      artist: "Glasswave",
      album: "Liquid Dreams",
      art_url: null,
      source: sessionId ?? "cloudmusic.exe",
      status: action === "pause" ? "paused" : "playing",
      can_play: true,
      can_pause: true,
      can_next: true,
      can_prev: true,
      can_seek: true,
      position_ms: positionMs ?? 48000,
      duration_ms: 214000,
      sessions: [
        { id: "cloudmusic.exe", source: "cloudmusic.exe", title: "拟态液态玻璃", artist: "Glasswave", status: "playing" },
        { id: "Spotify.exe", source: "Spotify.exe", title: "Midnight Drive", artist: "Nova", status: "paused" },
      ],
      message: null,
    })),
    desktopShellSystemAction: vi.fn(async () => undefined),
    desktopShellTogglePanel: vi.fn(async () => ({})),
    desktopShellSetFlyoutMetrics: vi.fn(async () => true),
    desktopShellBluetoothActive: vi.fn(async () => ({
      coverage: "complete",
      devices: [
        { id: "active-keychron", name: "Keychron K3", connected: true, transport: "classic", battery: 92 },
        { id: "active-airpods", name: "AirPods Pro", connected: true, transport: "classic", battery: 68 },
      ],
      message: null,
    })),
    desktopShellBluetoothListed: vi.fn(async (nearby = false) => ({
      available: true,
      devices: nearby
        ? [
            { id: "bt-paired", name: "WH-1000XM5", paired: true, can_pair: true, transport: "classic" },
            { id: "bt-near", name: "Pixel Buds", paired: false, can_pair: true, transport: "ble" },
          ]
        : [{ id: "bt-paired", name: "WH-1000XM5", paired: true, can_pair: true, transport: "classic" }],
      message: null,
    })),
    desktopShellBluetoothPair: vi.fn(async () => ({ ok: true, message: "已配对" })),
    desktopShellBluetoothUnpair: vi.fn(async () => ({ ok: true, message: "已取消配对" })),
    desktopShellImeState: vi.fn(async () => ({
      available: true,
      current_hkl: "0x8040804",
      current_name: "微软拼音",
      current_short: "中",
      layouts: [
        { hkl: "0x8040804", name: "微软拼音", short: "中", lang_id: 2052, active: true },
        { hkl: "0x4090409", name: "英语（美国）", short: "英", lang_id: 1033, active: false },
      ],
      conversion: { available: true, mode: 1, chinese: true, fullshape: false, symbol: false, message: null },
      message: null,
    })),
    desktopShellSetImeLayout: vi.fn(async () => true),
    desktopShellSetImeConversion: vi.fn(async () => ({ available: true, mode: 0, chinese: false, fullshape: false, symbol: false, message: null })),
    desktopShellAudioState: vi.fn(async () => ({
      available: true,
      default_id: "{0.0.0.00000000}.{speaker}",
      outputs: [
        { id: "{0.0.0.00000000}.{speaker}", name: "扬声器 (Realtek High Definition Audio)", is_default: true },
        { id: "{0.0.0.00000000}.{headset}", name: "耳机 (WH-1000XM5)", is_default: false },
      ],
      message: null,
    })),
    desktopShellSetAudioOutput: vi.fn(async (id: string) => ({
      available: true,
      default_id: id,
      outputs: [
        { id: "{0.0.0.00000000}.{speaker}", name: "扬声器 (Realtek High Definition Audio)", is_default: id === "{0.0.0.00000000}.{speaker}" },
        { id: "{0.0.0.00000000}.{headset}", name: "耳机 (WH-1000XM5)", is_default: id === "{0.0.0.00000000}.{headset}" },
      ],
      message: null,
    })),
    desktopShellPowerState: vi.fn(async () => ({
      available: true,
      active_id: "6fecc5ae-f350-48a5-b669-b472cb895ccf",
      plans: [
        { id: "381b4222-f694-41f0-9685-ff5bb260df2e", name: "平衡", active: false },
        { id: "6fecc5ae-f350-48a5-b669-b472cb895ccf", name: "Turbo", active: true },
      ],
      message: null,
    })),
    desktopShellSetPowerPlan: vi.fn(async (id: string) => ({
      available: true,
      active_id: id,
      plans: [
        { id: "381b4222-f694-41f0-9685-ff5bb260df2e", name: "平衡", active: id === "381b4222-f694-41f0-9685-ff5bb260df2e" },
        { id: "6fecc5ae-f350-48a5-b669-b472cb895ccf", name: "Turbo", active: id === "6fecc5ae-f350-48a5-b669-b472cb895ccf" },
      ],
      message: null,
    })),
  };
});

import QuickPanel from "./panels/QuickPanel";
import { QUICK_PANEL_INTENT_KEY, setQuickPanelIntent } from "./quickPanelIntent";

afterEach(() => cleanup());

describe("QuickPanel 右键菜单意图", () => {
  it("按右键菜单意图直接进入 Wi‑Fi 子页并消费意图", async () => {
    localStorage.clear();
    setQuickPanelIntent({ sub: "wifi" });
    render(<QuickPanel />);
    expect(await screen.findByRole("dialog", { name: "Wi‑Fi 网络" })).toBeTruthy();
    expect(localStorage.getItem(QUICK_PANEL_INTENT_KEY)).toBeNull();
  });
});
