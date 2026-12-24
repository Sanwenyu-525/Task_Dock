/**
 * @vitest-environment jsdom
 */
//! 任务栏 / 托盘右键菜单冒烟测试：空白右键菜单、托盘各区域菜单直达动作、Esc 关闭。
//! 从 shell-windows.test.tsx 拆出，保持壳层窗口测试单文件在规模阈值内。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const handlers: { menu?: (payload: { open: boolean; reason?: string; focusSearch?: boolean }) => void } = {};

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    getSettings: vi.fn(async () => ({ theme: "dark", visual_preset: "frosted" })),
    onSettingsChanged: vi.fn(async () => () => {}),
    desktopShellApps: vi.fn(async () => ({
      dock: [
        {
          target_id: "wechat",
          display_name: "微信",
          category: "即时通信",
          favorite: true,
          search_keys: ["微信", "wechat", "wx"],
          last_used_at: null,
          use_count: 2,
          running: true,
          is_foreground: true,
          is_pinned: true,
          windows: [
            { hwnd: 101, title: "项目群", is_foreground: true, is_minimized: false },
            { hwnd: 102, title: "文件传输助手", is_foreground: false, is_minimized: true },
          ],
        },
      ],
      pinned: [
        { target_id: "wechat", display_name: "微信", category: "即时通信", favorite: true, search_keys: ["微信", "wechat", "wx"], last_used_at: null, use_count: 2, running: true, is_foreground: true },
      ],
      recent: [],
      all: [
        { target_id: "wechat", display_name: "微信", category: "即时通信", favorite: true, search_keys: ["微信", "wechat", "wx"], last_used_at: null, use_count: 2, running: true, is_foreground: true },
      ],
      total_apps: 1,
    })),
    desktopShellInstalledApps: vi.fn(async () => []),
    desktopShellMetrics: vi.fn(async () => ({
      battery: { percent: 86, charging: false, on_ac: false, minutes_remaining: 260 },
      memory: { total_bytes: 32 * 1024 ** 3, used_bytes: 22 * 1024 ** 3, percent: 69 },
      disks: [{ letter: "C:", label: "OS", total_bytes: 512 * 1024 ** 3, free_bytes: 200 * 1024 ** 3, used_bytes: 312 * 1024 ** 3, percent: 61 }],
      bluetooth: [{ id: "bt-1", name: "Keychron K3", battery: 92 }],
      network: { connected: true, wifi_ssid: "Task Dock 5G" },
      volume: 62,
      brightness: 72,
      user_name: "沈文源",
      ime: "中",
      unread_notifications: 1,
    })),
    desktopShellStatus: vi.fn(async () => ({ active_panel: null })),
    onDesktopShellPanel: vi.fn(async () => () => {}),
    onDesktopShellDockPopSpec: vi.fn(async () => () => {}),
    onDesktopShellDockPopHover: vi.fn(async () => () => {}),
    onDesktopShellDockPopDismiss: vi.fn(async () => () => {}),
    desktopShellTogglePanel: vi.fn(async () => ({})),
    desktopShellOpenPanel: vi.fn(async () => ({})),
    desktopShellSystemAction: vi.fn(async () => undefined),
    desktopShellSetNativePreview: vi.fn(async () => ({})),
    desktopShellSetIslandMetrics: vi.fn(async () => true),
    onDesktopShellAppsChanged: vi.fn(async () => () => {}),
    onDesktopShellMenuVisibility: vi.fn(async (cb: (payload: { open: boolean; reason?: string; focusSearch?: boolean }) => void) => {
      handlers.menu = cb;
      return () => {};
    }),
    desktopShellCloseMenu: vi.fn(async () => ({})),
    desktopShellOpenMenu: vi.fn(async () => ({})),
    desktopShellLaunch: vi.fn(async () => ({ success: true })),
    desktopShellSetDockOrder: vi.fn(async () => true),
    desktopShellCloseAppWindows: vi.fn(async () => 1),
    desktopShellSetDockMetrics: vi.fn(async () => true),
    desktopShellSetMenuHeight: vi.fn(async () => true),
    desktopShellBackdrop: vi.fn(async () => null),
    desktopShellRestoreNative: vi.fn(async () => ({})),
    desktopShellSetVolume: vi.fn(async () => undefined),
    desktopShellSearchHistory: vi.fn(async () => []),
    desktopShellRecordSearch: vi.fn(async (keyword: string) => [keyword]),
    desktopShellClearSearchHistory: vi.fn(async () => []),
  };
});

vi.mock("../lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/navigation")>();
  return { ...actual, navAppIcon: vi.fn(async () => null) };
});

import Dock from "./Dock";
import TrayIsland from "./TrayIsland";
import {
  desktopShellMetrics,
  desktopShellOpenPanel,
  desktopShellSetNativePreview,
  desktopShellSystemAction,
} from "../lib/bridge";

const actionMock = vi.mocked(desktopShellSystemAction);
const openPanelMock = vi.mocked(desktopShellOpenPanel);
const nativePreviewMock = vi.mocked(desktopShellSetNativePreview);
const metricsMock = vi.mocked(desktopShellMetrics);

beforeEach(() => {
  actionMock.mockClear();
  openPanelMock.mockClear();
  nativePreviewMock.mockClear();
  metricsMock.mockClear();
  localStorage.clear();
  handlers.menu = undefined;
});

afterEach(() => {
  cleanup();
});

describe("Dock 任务栏右键菜单", () => {
  it("任务栏空白右键打开任务栏菜单，执行真实系统动作并支持 Esc 关闭", async () => {
    const user = userEvent.setup();
    render(<Dock />);
    const toolbar = await screen.findByRole("toolbar");
    fireEvent.contextMenu(toolbar, { clientX: 20, clientY: 20 });
    const menu = await screen.findByRole("menu", { name: "任务栏 右键菜单" });
    expect(within(menu).getByRole("menuitem", { name: /任务视图/ })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: /显示桌面/ })).toBeTruthy();
    await user.click(within(menu).getByRole("menuitem", { name: /任务栏设置/ }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_taskbar_settings"));
    expect(screen.queryByRole("menu", { name: "任务栏 右键菜单" })).toBeNull();

    fireEvent.contextMenu(toolbar, { clientX: 30, clientY: 20 });
    const again = await screen.findByRole("menu", { name: "任务栏 右键菜单" });
    await user.click(within(again).getByRole("menuitem", { name: /任务管理器/ }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_task_manager"));

    fireEvent.contextMenu(toolbar, { clientX: 30, clientY: 20 });
    await screen.findByRole("menu", { name: "任务栏 右键菜单" });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "任务栏 右键菜单" })).toBeNull());
  });
});

describe("TrayIsland 托盘右键菜单", () => {
  it("托盘 Wi‑Fi 右键菜单直达 Wi‑Fi 子页，音量右键直达音量混合器", async () => {
    const user = userEvent.setup();
    render(<TrayIsland />);
    const wifiBtn = await screen.findByRole("button", { name: /Wi‑Fi：Task Dock 5G/ });
    fireEvent.contextMenu(wifiBtn, { clientX: 40, clientY: 20 });
    const wifiMenu = await screen.findByRole("menu", { name: /Wi‑Fi · Task Dock 5G 右键菜单/ });
    await user.click(within(wifiMenu).getByRole("menuitem", { name: "选择 Wi‑Fi 网络" }));
    await waitFor(() => expect(openPanelMock).toHaveBeenCalledWith("quick"));
    expect(JSON.parse(localStorage.getItem("taskdock.desktopShell.quickIntent") ?? "null")).toEqual({ sub: "wifi" });

    const volumeBtn = screen.getByRole("button", { name: /音量 62%/ });
    fireEvent.contextMenu(volumeBtn, { clientX: 60, clientY: 20 });
    const volumeMenu = await screen.findByRole("menu", { name: /音量 · 62% 右键菜单/ });
    await user.click(within(volumeMenu).getByRole("menuitem", { name: "打开音量混合器" }));
    await waitFor(() => expect(openPanelMock).toHaveBeenLastCalledWith("quick"));
    expect(JSON.parse(localStorage.getItem("taskdock.desktopShell.quickIntent") ?? "null")).toEqual({ mixer: true });
  });

  it("托盘时钟与系统资源右键菜单调用真实设置动作、刷新指标及原生任务栏入口", async () => {
    const user = userEvent.setup();
    render(<TrayIsland />);
    const clockBtn = await screen.findByRole("button", { name: /时间日期：/ });
    fireEvent.contextMenu(clockBtn);
    const clockMenu = await screen.findByRole("menu", { name: "时间和日期 右键菜单" });
    await user.click(within(clockMenu).getByRole("menuitem", { name: "调整日期和时间" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("open_datetime_settings"));

    const sysmonBtn = screen.getByRole("button", { name: "磁盘与内存占用" });
    fireEvent.contextMenu(sysmonBtn);
    const sysmonMenu = await screen.findByRole("menu", { name: /系统资源 · 内存 69% 右键菜单/ });
    const callsBefore = metricsMock.mock.calls.length;
    await user.click(within(sysmonMenu).getByRole("menuitem", { name: "刷新占用" }));
    await waitFor(() => expect(metricsMock.mock.calls.length).toBeGreaterThan(callsBefore));

    const restoreBtn = screen.getByRole("button", { name: "切回原生任务栏" });
    fireEvent.contextMenu(restoreBtn);
    const nativeMenu = await screen.findByRole("menu", { name: "原生任务栏 右键菜单" });
    await user.click(within(nativeMenu).getByRole("menuitem", { name: "临时显示原生任务栏与托盘" }));
    await waitFor(() => expect(nativePreviewMock).toHaveBeenCalledWith(true));

    fireEvent.contextMenu(sysmonBtn);
    await screen.findByRole("menu", { name: /系统资源 · 内存 69% 右键菜单/ });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: /系统资源 · 内存 69% 右键菜单/ })).toBeNull());
  });
});