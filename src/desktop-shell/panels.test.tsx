/**
 * @vitest-environment jsdom
 */
//! 共享浮层各面板冒烟测试：真实数据渲染、系统设置动作调用、通知清除。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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
            { id: "bt-paired", name: "WH-1000XM5", paired: true, can_pair: true, connected: true, can_connect: true, transport: "classic" },
            { id: "bt-near", name: "Pixel Buds", paired: false, can_pair: true, connected: false, can_connect: false, transport: "ble" },
          ]
        : [{ id: "bt-paired", name: "WH-1000XM5", paired: true, can_pair: true, connected: true, can_connect: true, transport: "classic" }],
      message: null,
    })),
    desktopShellBluetoothPair: vi.fn(async () => ({ ok: true, message: "已配对" })),
    desktopShellBluetoothSetConnected: vi.fn(async () => ({ ok: true, message: "已连接蓝牙服务（3/3 项），系统已连接" })),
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
      candidates: {
        available: true,
        composition: "ni hao",
        candidates: ["你好", "拟好", "尼号"],
        selected_index: 1,
        message: null,
      },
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
import CalendarPanel from "./panels/CalendarPanel";
import TrayPanelList from "./panels/TrayPanelList";
import BluetoothPanel from "./panels/BluetoothPanel";
import SysmonPanel from "./panels/SysmonPanel";
import WeatherPanel from "./panels/WeatherPanel";
import ImePanel from "./panels/ImePanel";
import {
  desktopShellBluetoothActive,
  desktopShellBluetoothListed,
  desktopShellBluetoothPair,
  desktopShellBluetoothSetConnected,
  desktopShellBluetoothUnpair,
  desktopShellClearNotifications,
  desktopShellImeState,
  desktopShellMedia,
  desktopShellMediaAction,
  desktopShellNotificationCenter,
  desktopShellSetAudioOutput,
  desktopShellSetImeConversion,
  desktopShellSetImeLayout,
  desktopShellSetPowerPlan,
  desktopShellSetRadio,
  desktopShellSetNativePreview,
  desktopShellSystemAction,
  desktopShellTakeNotificationFocus,
  desktopShellTogglePanel,
  desktopShellTrayAction,
  desktopShellTrayItems,
  onDesktopShellNotificationFocus,
  onDesktopShellNotificationsChanged,
} from "../lib/bridge";
import {
  resetFocusEventsForTest,
  useFocusStore,
  type FocusSessionView,
  type FocusSnapshot,
} from "../store/useFocusStore";

const actionMock = vi.mocked(desktopShellSystemAction);
const mediaMock = vi.mocked(desktopShellMedia);
const mediaActionMock = vi.mocked(desktopShellMediaAction);
const clearMock = vi.mocked(desktopShellClearNotifications);
const radioMock = vi.mocked(desktopShellSetRadio);
const toggleMock = vi.mocked(desktopShellTogglePanel);
const trayActionMock = vi.mocked(desktopShellTrayAction);
const trayItemsMock = vi.mocked(desktopShellTrayItems);
const previewMock = vi.mocked(desktopShellSetNativePreview);
const imeStateMock = vi.mocked(desktopShellImeState);
const imeSetMock = vi.mocked(desktopShellSetImeLayout);
const imeConversionMock = vi.mocked(desktopShellSetImeConversion);
const btActiveMock = vi.mocked(desktopShellBluetoothActive);
const btListedMock = vi.mocked(desktopShellBluetoothListed);
const btPairMock = vi.mocked(desktopShellBluetoothPair);
const btSetConnectedMock = vi.mocked(desktopShellBluetoothSetConnected);
const btUnpairMock = vi.mocked(desktopShellBluetoothUnpair);
const audioSetMock = vi.mocked(desktopShellSetAudioOutput);
const powerSetMock = vi.mocked(desktopShellSetPowerPlan);
const notificationCenterMock = vi.mocked(desktopShellNotificationCenter);
const takeFocusMock = vi.mocked(desktopShellTakeNotificationFocus);
const notificationFocusMock = vi.mocked(onDesktopShellNotificationFocus);
const notificationsChangedMock = vi.mocked(onDesktopShellNotificationsChanged);

function makeFocusSnapshot(active: FocusSessionView | null = null): FocusSnapshot {
  return {
    active,
    prefs: {
      focus_minutes: 25,
      short_break_minutes: 5,
      long_break_minutes: 15,
      long_break_every: 4,
      auto_start_break: false,
      auto_start_next: false,
      sedentary_enabled: false,
      sedentary_interval_minutes: 60,
    },
    today: { day: "2026-12-20", focus_ms: 0, break_ms: 0, completed_focus: 0 },
    rounds_since_long: 0,
    sedentary: { enabled: false, interval_minutes: 60, next_at: null },
    server_now: new Date().toISOString(),
  };
}

function makeFocusSession(overrides: Partial<FocusSessionView> = {}): FocusSessionView {
  return {
    id: "focus-1",
    kind: "focus",
    state: "focusing",
    task_id: null,
    task_title: "",
    task_deleted: false,
    planned_seconds: 1500,
    extension_seconds: 0,
    accumulated_ms: 0,
    remaining_ms: 25 * 60 * 1000,
    started_at: new Date().toISOString(),
    running_since: new Date().toISOString(),
    paused_at: null,
    pause_reason: null,
    round_index: 1,
    clock_jumps: 0,
    ...overrides,
  };
}

function installDefaultFocusInvoke() {
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case "focus_snapshot":
        return makeFocusSnapshot();
      case "focus_history":
        return [];
      case "focus_start":
        return makeFocusSnapshot(makeFocusSession());
      case "focus_pause":
        return makeFocusSnapshot(makeFocusSession({ state: "paused", running_since: null, paused_at: new Date().toISOString() }));
      case "focus_resume":
        return makeFocusSnapshot(makeFocusSession());
      case "focus_finish":
      case "focus_cancel":
      case "focus_skip_break":
        return makeFocusSnapshot(null);
      default:
        return null;
    }
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  installDefaultFocusInvoke();
  resetFocusEventsForTest();
  useFocusStore.setState({
    snapshot: null,
    snapshotAt: 0,
    history: [],
    loading: false,
    error: null,
    busyAction: null,
  });
  notificationCenterMock.mockResolvedValue({
    permission: "unavailable",
    system: [],
    taskdock: [
      { id: "n1", kind: "reminder", title: "任务提醒", body: "桌面壳层真机验收", created_at: new Date().toISOString() },
    ],
    unread: 1,
  });
  takeFocusMock.mockResolvedValue(null);
  notificationFocusMock.mockResolvedValue(() => {});
  notificationsChangedMock.mockResolvedValue(() => {});
});

afterEach(() => cleanup());

describe("ImePanel", () => {
  it("展示真实输入法列表，点击切换前台窗口输入法并可打开语言设置", async () => {
    const user = userEvent.setup();
    render(<ImePanel />);
    const pinyin = await screen.findByRole("button", { name: "微软拼音" });
    const english = screen.getByRole("button", { name: "英语（美国）" });
    expect(screen.getByRole("dialog", { name: "输入法" })).toBeTruthy();
    expect(screen.getByText("已安装 2 个输入法 · 当前前台窗口")).toBeTruthy();
    expect(pinyin.getAttribute("aria-pressed")).toBe("true");
    expect(english.getAttribute("aria-pressed")).toBe("false");

    await user.click(english);
    await waitFor(() => expect(imeSetMock).toHaveBeenCalledWith("0x4090409"));
    await waitFor(() => expect(english.getAttribute("aria-pressed")).toBe("true"));
    expect(pinyin.getAttribute("aria-pressed")).toBe("false");

    await user.click(screen.getByRole("button", { name: "语言与区域设置" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_language_settings"));

    // 输入模式三段开关：点击切换后按后端返回的真实状态更新。
    const chinese = screen.getByTestId("ds-ime-mode-chinese");
    expect(chinese.getAttribute("aria-pressed")).toBe("true");
    expect(chinese.textContent).toContain("中");
    await user.click(chinese);
    await waitFor(() => expect(imeConversionMock).toHaveBeenCalledWith("chinese"));
    await waitFor(() => expect(chinese.getAttribute("aria-pressed")).toBe("false"));
    expect(chinese.textContent).toContain("英");
    expect(screen.getByTestId("ds-ime-mode-fullshape").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("ds-ime-mode-symbol").textContent).toContain("英文标点");
    // 真实候选词：展示输入串与候选列表，高亮系统当前选中项。
    expect(screen.getByTestId("ds-ime-composition").textContent).toBe("ni hao");
    const cands = screen.getByTestId("ds-ime-candidates");
    expect(cands.textContent).toContain("1 你好");
    expect(cands.textContent).toContain("2 拟好");
    expect(cands.querySelector(".on")?.textContent).toBe("2 拟好");
  });

  it("系统输入法状态不可用时如实展示原因", async () => {
    imeStateMock.mockResolvedValueOnce({
      available: false,
      current_hkl: "",
      current_name: "",
      current_short: "",
      layouts: [],
      conversion: {
        available: false,
        mode: 0,
        chinese: false,
        fullshape: false,
        symbol: false,
        message: "当前前台窗口没有可用的输入法窗口",
      },
      candidates: {
        available: false,
        composition: "",
        candidates: [],
        selected_index: 0,
        message: "当前前台窗口未提供可读取的输入法上下文",
      },
      message: "无法读取系统已安装的输入法",
    });
    render(<ImePanel />);
    expect(await screen.findByText("无法读取系统已安装的输入法")).toBeTruthy();
    expect(screen.getByText("系统输入法状态不可用")).toBeTruthy();
    const candidates = screen.getByTestId("ds-ime-candidates");
    expect(candidates.getAttribute("data-available")).toBe("false");
    expect(candidates.textContent).toContain("未提供可读取的输入法上下文");
  });
});

describe("QuickPanel", () => {
  it("复合磁贴左半区切开关，右半区进入真实 Wi‑Fi / 蓝牙详情并保留设置入口", async () => {
    const user = userEvent.setup();
    render(<QuickPanel />);
    expect(await screen.findByText("Task Dock 5G")).toBeTruthy();
    expect(screen.getByText(/86%/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Wi‑Fi/ }));
    await waitFor(() => expect(radioMock).toHaveBeenCalledWith("wifi", false));

    await user.click(screen.getByRole("button", { name: "查看 Wi‑Fi 网络列表" }));
    expect(screen.getByRole("dialog", { name: "Wi‑Fi 网络" })).toBeTruthy();
    expect(screen.getByText("已连接 · 当前网络")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Wi‑Fi 设置" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_wifi_settings"));
    await user.click(screen.getByRole("button", { name: "返回快速设置" }));
    expect(screen.getByRole("dialog", { name: "快速设置" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "查看蓝牙设备列表" }));
    expect(await screen.findByText("Keychron K3")).toBeTruthy();
    expect(screen.getByText("92%")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "蓝牙设置" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_bluetooth_settings"));
    await user.click(screen.getByRole("button", { name: "返回快速设置" }));

    await user.click(screen.getByRole("button", { name: "所有设置" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_all_settings"));
  });

  it("声音输出子页切换默认输出，电源与电池子页展示真实电池并切换电源方案", async () => {
    const user = userEvent.setup();
    render(<QuickPanel />);
    expect(await screen.findByText("Task Dock 5G")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "选择声音输出设备" }));
    expect(screen.getByRole("dialog", { name: "声音输出" })).toBeTruthy();
    expect(screen.getByText("当前：扬声器 (Realtek High Definition Audio)")).toBeTruthy();
    expect(screen.getByText("切换")).toBeTruthy();
    const speaker = await screen.findByRole("button", { name: "扬声器 (Realtek High Definition Audio)" });
    const headset = screen.getByRole("button", { name: "耳机 (WH-1000XM5)" });
    expect(speaker.getAttribute("aria-pressed")).toBe("true");
    expect(headset.getAttribute("aria-pressed")).toBe("false");
    await user.click(headset);
    await waitFor(() => expect(audioSetMock).toHaveBeenCalledWith("{0.0.0.00000000}.{headset}"));
    await waitFor(() => expect(headset.getAttribute("aria-pressed")).toBe("true"));
    expect(speaker.getAttribute("aria-pressed")).toBe("false");
    await user.click(screen.getByRole("button", { name: "声音设置" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_sound_settings"));
    await user.click(screen.getByRole("button", { name: "返回快速设置" }));
    expect(screen.getByRole("dialog", { name: "快速设置" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "打开电源与电池" }));
    expect(screen.getByRole("dialog", { name: "电源与电池" })).toBeTruthy();
    expect(screen.getByText("当前：Turbo")).toBeTruthy();
    expect(screen.getByText("电池供电")).toBeTruthy();
    expect(await screen.findByText("预计剩余 约 4 小时 20 分钟")).toBeTruthy();
    const balanced = await screen.findByRole("button", { name: "平衡" });
    const turbo = screen.getByRole("button", { name: "Turbo" });
    expect(turbo.getAttribute("aria-pressed")).toBe("true");
    await user.click(balanced);
    await waitFor(() => expect(powerSetMock).toHaveBeenCalledWith("381b4222-f694-41f0-9685-ff5bb260df2e"));
    await waitFor(() => expect(balanced.getAttribute("aria-pressed")).toBe("true"));
    expect(turbo.getAttribute("aria-pressed")).toBe("false");
    await user.click(screen.getByRole("button", { name: "电源与电池设置" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_battery_settings"));
    await user.click(screen.getByRole("button", { name: "返回快速设置" }));

    await user.click(screen.getByRole("button", { name: /^电源与电池/ }));
    expect(screen.getByRole("dialog", { name: "电源与电池" })).toBeTruthy();
  });

  it("媒体卡显示真实会话，播放控制与进度跳转调用 GSMTC 后端", async () => {
    const user = userEvent.setup();
    render(<QuickPanel />);
    expect(await screen.findByText("拟态液态玻璃")).toBeTruthy();
    expect(screen.getAllByText("网易云音乐").length).toBeGreaterThan(0);
    expect(screen.getByText("Glasswave · Liquid Dreams")).toBeTruthy();
    expect(screen.getAllByText("3:34").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "暂停" }));
    await waitFor(() => expect(mediaActionMock).toHaveBeenCalledWith("pause", undefined));
    await user.click(screen.getByRole("button", { name: "上一首" }));
    await waitFor(() => expect(mediaActionMock).toHaveBeenCalledWith("previous", undefined));
    await user.click(screen.getByRole("button", { name: "下一首" }));
    await waitFor(() => expect(mediaActionMock).toHaveBeenCalledWith("next", undefined));

    const slider = screen.getByRole("slider", { name: "播放进度" });
    await waitFor(() => expect(slider.getAttribute("aria-valuetext")).toBe("0:48 / 3:34"));
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    await waitFor(() => expect(mediaActionMock).toHaveBeenLastCalledWith("seek", 53000));
    await waitFor(() => expect(slider.getAttribute("aria-valuenow")).toBe("53"));
    fireEvent.keyDown(slider, { key: "Home" });
    await waitFor(() => expect(mediaActionMock).toHaveBeenLastCalledWith("seek", 0));
    fireEvent.keyDown(slider, { key: "End" });
    await waitFor(() => expect(mediaActionMock).toHaveBeenLastCalledWith("seek", 213999));

    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 200, bottom: 4, width: 200, height: 4, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    fireEvent.pointerDown(slider, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerUp(slider, { button: 0, clientX: 100, pointerId: 1 });
    await waitFor(() => expect(mediaActionMock).toHaveBeenLastCalledWith("seek", 107000));
  });

  it("媒体卡显示专辑封面，切换会话后按目标会话读取并发送操作", async () => {
    const user = userEvent.setup();
    const base = {
      available: true,
      title: "拟态液态玻璃",
      artist: "Glasswave",
      album: "Liquid Dreams",
      status: "playing" as const,
      can_play: true,
      can_pause: true,
      can_next: true,
      can_prev: true,
      can_seek: true,
      duration_ms: 214000,
      message: null,
    };
    mediaMock
      .mockResolvedValueOnce({
        ...base,
        session_id: "cloudmusic.exe",
        source: "cloudmusic.exe",
        art_url: "data:image/png;base64,AAAA",
        position_ms: 12000,
        sessions: [
          { id: "cloudmusic.exe", source: "cloudmusic.exe", title: "拟态液态玻璃", artist: "Glasswave", status: "playing" },
          { id: "Spotify.exe", source: "Spotify.exe", title: "Midnight Drive", artist: "Nova", status: "paused" },
        ],
      })
      .mockResolvedValueOnce({
        ...base,
        session_id: "Spotify.exe",
        source: "Spotify.exe",
        title: "Midnight Drive",
        artist: "Nova",
        album: "Neon Roads",
        art_url: "data:image/jpeg;base64,BBBB",
        position_ms: 30000,
        status: "paused",
        sessions: [
          { id: "cloudmusic.exe", source: "cloudmusic.exe", title: "拟态液态玻璃", artist: "Glasswave", status: "playing" },
          { id: "Spotify.exe", source: "Spotify.exe", title: "Midnight Drive", artist: "Nova", status: "paused" },
        ],
      });

    const { container } = render(<QuickPanel />);
    expect(await screen.findByText("拟态液态玻璃")).toBeTruthy();
    const art = container.querySelector(".ds-qm-art img");
    expect(art?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(screen.getByRole("tablist", { name: "媒体会话" })).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: /Spotify/ }));
    await waitFor(() => expect(mediaMock).toHaveBeenCalledWith("Spotify.exe"));
    expect(await screen.findByText("Midnight Drive")).toBeTruthy();
    expect(container.querySelector(".ds-qm-art img")?.getAttribute("src")).toBe(
      "data:image/jpeg;base64,BBBB",
    );

    await user.click(screen.getByRole("button", { name: "播放" }));
    await waitFor(() =>
      expect(mediaActionMock).toHaveBeenCalledWith("play", undefined, "Spotify.exe"),
    );
  });
});

describe("CalendarPanel", () => {
  it("展示真实任务与通知并支持全部清除", async () => {
    const user = userEvent.setup();
    render(<CalendarPanel />);
    expect(await screen.findByText("完成桌面壳层真机验收")).toBeTruthy();
    expect(screen.getByText("任务提醒")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "全部清除" }));
    await waitFor(() => expect(clearMock).toHaveBeenCalledTimes(1));
  });

  it("专注卡接入 Rust 专注命令：开始、暂停、继续、结束", async () => {
    const user = userEvent.setup();
    render(<CalendarPanel />);
    expect(await screen.findByText("完成桌面壳层真机验收")).toBeTruthy();
    expect(await screen.findByText("25:00 · 准备开始")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("focus_start", { taskId: null }));
    expect(await screen.findByRole("button", { name: "暂停" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "结束" })).toBeTruthy();
    expect(screen.getByText(/· 进行中/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "暂停" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("focus_pause", undefined));
    expect(await screen.findByRole("button", { name: "继续" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消" })).toBeTruthy();
    expect(screen.getByText(/· 已暂停/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "继续" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("focus_resume", undefined));
    expect(await screen.findByRole("button", { name: "暂停" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "结束" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("focus_finish", undefined));
    expect(await screen.findByText("25:00 · 准备开始")).toBeTruthy();
  });

  it("短休息会话提供跳过休息", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "focus_snapshot") {
        return makeFocusSnapshot(
          makeFocusSession({
            id: "break-1",
            kind: "short_break",
            state: "break",
            planned_seconds: 300,
            remaining_ms: 5 * 60 * 1000,
          }),
        );
      }
      if (command === "focus_history") return [];
      if (command === "focus_skip_break") return makeFocusSnapshot(null);
      return null;
    });
    const user = userEvent.setup();
    render(<CalendarPanel />);
    expect(await screen.findByText("短休息")).toBeTruthy();
    expect(screen.getByText(/· 休息中/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "跳过休息" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("focus_skip_break", undefined));
    expect(await screen.findByRole("button", { name: "开始" })).toBeTruthy();
  });

  it("横幅定位事件高亮通知并滚动，1.4 秒后移除高亮", async () => {
    notificationCenterMock.mockResolvedValue({
      permission: "allowed",
      system: [],
      taskdock: [
        { id: "n1", kind: "reminder", title: "任务提醒", body: "桌面壳层真机验收", created_at: new Date().toISOString() },
        { id: "n2", kind: "focus", title: "专注完成", body: "25 分钟", created_at: new Date().toISOString() },
      ],
      unread: 2,
    });
    const { container } = render(<CalendarPanel />);
    expect(await screen.findByText("任务提醒")).toBeTruthy();
    await waitFor(() => expect(notificationFocusMock).toHaveBeenCalled());
    const focusCallback = notificationFocusMock.mock.calls[0][0];
    const item = container.querySelector('[data-notif-id="td-n1"]') as HTMLElement;
    const scrollIntoView = vi.fn();
    item.scrollIntoView = scrollIntoView;

    act(() => focusCallback({ key: "td-n1" }));
    await waitFor(() => expect(item.classList.contains("is-new")).toBe(true));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

    await waitFor(() => expect(item.classList.contains("is-new")).toBe(false), {
      timeout: 2500,
      interval: 100,
    });
  });

  it("挂载时消费待定位通知，未读数事件触发通知列表刷新", async () => {
    takeFocusMock.mockResolvedValueOnce("td-n1");
    const { container } = render(<CalendarPanel />);
    await waitFor(() =>
      expect(container.querySelector('[data-notif-id="td-n1"]')?.classList.contains("is-new")).toBe(true),
    );
    expect(takeFocusMock).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(notificationsChangedMock).toHaveBeenCalled());
    const changedCallback = notificationsChangedMock.mock.calls[0][0];
    const callsBefore = notificationCenterMock.mock.calls.length;
    act(() => changedCallback({ unread: 3 }));
    await waitFor(() => expect(notificationCenterMock.mock.calls.length).toBeGreaterThan(callsBefore));
  });
});

describe("BluetoothPanel / SysmonPanel / WeatherPanel", () => {
  it("蓝牙面板列出设备电量并可打开蓝牙设置", async () => {
    const user = userEvent.setup();
    render(<BluetoothPanel />);
    expect(await screen.findByText("Keychron K3")).toBeTruthy();
    expect(screen.getByText("92%")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /蓝牙设置/ }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_bluetooth_settings"));
  });

  it("蓝牙面板读取已配对设备并扫描附近设备，配对 / 取消配对按真实结果显示", async () => {
    const user = userEvent.setup();
    render(<BluetoothPanel />);
    // 首次只读已配对（不触发附近扫描）。
    expect(await screen.findByText("WH-1000XM5")).toBeTruthy();
    expect(btListedMock).toHaveBeenCalledWith(false);
    expect(screen.getByText(/已配对 1 台/)).toBeTruthy();
    expect(screen.queryByText("Pixel Buds")).toBeNull();

    await user.click(screen.getByTestId("ds-bt-scan"));
    await waitFor(() => expect(btListedMock).toHaveBeenCalledWith(true));
    expect(await screen.findByText("Pixel Buds")).toBeTruthy();
    const actions = screen.getAllByTestId("ds-bt-device-action");
    expect(actions.map((node) => node.textContent)).toEqual(["取消配对", "配对"]);

    // 配对附近设备：调用真实命令并展示后端结果，随后刷新列表。
    await user.click(actions[1]);
    await waitFor(() => expect(btPairMock).toHaveBeenCalledWith("bt-near"));
    expect((await screen.findByTestId("ds-bt-notice")).textContent).toBe("已配对");
    await waitFor(() => expect(btListedMock.mock.calls.filter((call) => call[0] === true).length).toBeGreaterThanOrEqual(2));

    // 连接 / 断开已配对经典蓝牙设备：调用真实命令并展示系统结果。
    const connectButton = screen.getByTestId("ds-bt-device-connect");
    expect(connectButton.textContent).toBe("断开");
    await user.click(connectButton);
    await waitFor(() => expect(btSetConnectedMock).toHaveBeenCalledWith("bt-paired", false));
    expect((await screen.findByTestId("ds-bt-notice")).textContent).toContain("已连接蓝牙服务");

    // 取消配对已配对设备。
    await user.click(screen.getAllByTestId("ds-bt-device-action")[0]);
    await waitFor(() => expect(btUnpairMock).toHaveBeenCalledWith("bt-paired"));
    await waitFor(() => expect(screen.getByTestId("ds-bt-notice").textContent).toBe("已取消配对"));
  });

  it("系统资源面板展示内存与固定磁盘", async () => {
    render(<SysmonPanel />);
    expect(await screen.findByText("69%")).toBeTruthy();
    expect(screen.getByText("OS")).toBeTruthy();
    expect(screen.getByText("75% 已用")).toBeTruthy();
  });

  it("天气面板展示当前温度、逐小时预报与 AQI", async () => {
    render(<WeatherPanel />);
    expect(await screen.findByText("杭州 · 多云")).toBeTruthy();
    expect(screen.getAllByText("12°").length).toBeGreaterThan(0);
    expect(screen.getByText("17:00")).toBeTruthy();
    expect(screen.getByText(/42/)).toBeTruthy();
    expect(screen.getByText(/优/)).toBeTruthy();
  });

  it("托盘覆盖未知时保留固定项，不宣称 Windows 无图标", async () => {
    trayItemsMock.mockResolvedValueOnce({ visible: "unavailable", overflow: "unavailable", items: [
      { id: "lock", group: "system", label: "锁定", icon: "lock", confirm: false },
    ] });
    render(<TrayPanelList />);
    expect(await screen.findByText(/Windows 托盘暂不可读取/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "锁定" })).toBeTruthy();
    expect(screen.queryByText("未发现 Windows 托盘图标")).toBeNull();
  });

  it("托盘部分读取展示真实项，旧后端数组不执行不安全的序号动作", async () => {
    const fixed = { id: "lock", group: "system" as const, label: "锁定", icon: "lock", confirm: false };
    const observed = { id: "explorer_tray:v:12:42,6:436c617368", group: "explorer" as const, label: "Clash", icon: "tray", confirm: false };
    trayItemsMock.mockResolvedValueOnce({ visible: "read", overflow: "unavailable", items: [fixed, observed] });
    const first = render(<TrayPanelList />);
    expect(await screen.findByText(/仅显示已读取的 Windows 托盘项/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clash" })).toBeTruthy();
    first.unmount();
    trayItemsMock.mockResolvedValueOnce([fixed, { ...observed, id: "explorer_tray:v:0" }]);
    render(<TrayPanelList />);
    expect(await screen.findByText(/Windows 托盘暂不可读取/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clash" })).toBeNull();
  });

  it("托盘面板提供快捷入口、Windows 托盘镜像、真实系统项与原生任务栏预览", async () => {
    const user = userEvent.setup();
    render(<TrayPanelList />);
    expect(await screen.findByText("Clash Verge")).toBeTruthy();
    expect(screen.getByText(/Windows 托盘 · 1/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clash Verge" }));
    await waitFor(() => expect(trayActionMock).toHaveBeenCalledWith("explorer_tray:o:12:42,6:436c617368"));
    await user.click(screen.getByRole("button", { name: "系统资源" }));
    await waitFor(() => expect(toggleMock).toHaveBeenCalledWith("sysmon"));
    await user.click(await screen.findByRole("button", { name: "锁定" }));
    await waitFor(() => expect(trayActionMock).toHaveBeenCalledWith("lock"));
    await user.click(screen.getByRole("button", { name: /临时显示原生任务栏与托盘/ }));
    await waitFor(() => expect(previewMock).toHaveBeenCalledWith(true));
  });
});

describe("真实蓝牙连接快照（不以配对或电量节点冒充连接）", () => {
  it("快速设置忽略旧电量设备，显示无电量 BLE，断开刷新后不再显示", async () => {
    const user = userEvent.setup();
    btActiveMock.mockResolvedValueOnce({ coverage: "complete", devices: [
      { id: "real-ble", name: "当前连接手环", connected: true, transport: "ble", battery: null },
    ], message: null });
    render(<QuickPanel />);
    await user.click(screen.getByRole("button", { name: "查看蓝牙设备列表" }));
    expect(await screen.findByText("当前连接手环")).toBeTruthy();
    expect(screen.getByText("暂无可核实电量")).toBeTruthy();
    expect(screen.queryByText("Keychron K3")).toBeNull();
    expect(screen.queryByText("AirPods Pro")).toBeNull();
    expect(btListedMock).not.toHaveBeenCalled();
    btActiveMock.mockResolvedValueOnce({ coverage: "complete", devices: [], message: null });
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText("无已连接蓝牙设备")).toBeTruthy();
    expect(screen.queryByText("当前连接手环")).toBeNull();
  });

  it("独立蓝牙面板不把已配对未连接设备列为实际连接，部分读取保留明确提示", async () => {
    btActiveMock.mockResolvedValueOnce({ coverage: "partial", message: "部分蓝牙连接状态无法核实", devices: [
      { id: "real-connected", name: "实际连接鼠标", connected: true, transport: "classic", battery: 0 },
    ] });
    render(<BluetoothPanel />);
    expect(await screen.findByText("实际连接鼠标")).toBeTruthy();
    expect(screen.getByText("0%")).toBeTruthy();
    expect(screen.getByText("部分蓝牙连接状态无法核实")).toBeTruthy();
    const list = screen.getByLabelText("已确认连接的蓝牙设备");
    expect(list.textContent).not.toContain("WH-1000XM5");
    expect(list.textContent).not.toContain("Keychron K3");
    expect(await screen.findByText("WH-1000XM5")).toBeTruthy(); // original pairing management, separate region
    expect(btListedMock).toHaveBeenCalledWith(false);
  });
});
