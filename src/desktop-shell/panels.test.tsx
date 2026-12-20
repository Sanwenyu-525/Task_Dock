/**
 * @vitest-environment jsdom
 */
//! 共享浮层各面板冒烟测试：真实数据渲染、系统设置动作调用、通知清除。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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
    desktopShellTrayItems: vi.fn(async () => [
      { id: "task_view", group: "system", label: "任务视图", icon: "taskview", confirm: false },
      { id: "lock", group: "system", label: "锁定", icon: "lock", confirm: false },
      { id: "explorer_tray:o:0", group: "explorer", label: "Clash Verge", icon: "tray", confirm: false },
      { id: "taskdock_workspace", group: "taskdock", label: "Task Dock 工作台", icon: "spark", confirm: false },
      { id: "taskdock_quit", group: "taskdock", label: "退出 Task Dock", icon: "power", confirm: true },
    ]),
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
  };
});

import QuickPanel from "./panels/QuickPanel";
import CalendarPanel from "./panels/CalendarPanel";
import TrayPanelList from "./panels/TrayPanelList";
import BluetoothPanel from "./panels/BluetoothPanel";
import SysmonPanel from "./panels/SysmonPanel";
import WeatherPanel from "./panels/WeatherPanel";
import {
  desktopShellClearNotifications,
  desktopShellMedia,
  desktopShellMediaAction,
  desktopShellSetRadio,
  desktopShellSetNativePreview,
  desktopShellSystemAction,
  desktopShellTogglePanel,
  desktopShellTrayAction,
} from "../lib/bridge";

const actionMock = vi.mocked(desktopShellSystemAction);
const mediaMock = vi.mocked(desktopShellMedia);
const mediaActionMock = vi.mocked(desktopShellMediaAction);
const clearMock = vi.mocked(desktopShellClearNotifications);
const radioMock = vi.mocked(desktopShellSetRadio);
const toggleMock = vi.mocked(desktopShellTogglePanel);
const trayActionMock = vi.mocked(desktopShellTrayAction);
const previewMock = vi.mocked(desktopShellSetNativePreview);

beforeEach(() => {
  actionMock.mockClear();
  mediaMock.mockClear();
  mediaActionMock.mockClear();
  clearMock.mockClear();
  radioMock.mockClear();
  toggleMock.mockClear();
  trayActionMock.mockClear();
  previewMock.mockClear();
});

afterEach(() => cleanup());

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

  it("托盘面板提供快捷入口、Windows 托盘镜像、真实系统项与原生任务栏预览", async () => {
    const user = userEvent.setup();
    render(<TrayPanelList />);
    expect(await screen.findByText("Clash Verge")).toBeTruthy();
    expect(screen.getByText(/Windows 托盘 · 1/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clash Verge" }));
    await waitFor(() => expect(trayActionMock).toHaveBeenCalledWith("explorer_tray:o:0"));
    await user.click(screen.getByRole("button", { name: "系统资源" }));
    await waitFor(() => expect(toggleMock).toHaveBeenCalledWith("sysmon"));
    await user.click(await screen.findByRole("button", { name: "锁定" }));
    await waitFor(() => expect(trayActionMock).toHaveBeenCalledWith("lock"));
    await user.click(screen.getByRole("button", { name: /临时显示原生任务栏与托盘/ }));
    await waitFor(() => expect(previewMock).toHaveBeenCalledWith(true));
  });
});