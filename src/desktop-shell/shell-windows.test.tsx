/**
 * @vitest-environment jsdom
 */
//! 壳层窗口（Dock / 开始菜单）冒烟测试：mock IPC 与事件，验证默认视图、
//! 过滤、键盘导航、Enter 启动、Esc 收起与 Dock 按钮调用。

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
        {
          target_id: "running:C:\\Windows\\System32\\notepad.exe",
          display_name: "记事本",
          exe_path: "C:\\Windows\\System32\\notepad.exe",
          category: "运行中",
          favorite: false,
          search_keys: ["记事本", "notepad"],
          last_used_at: null,
          use_count: 0,
          running: true,
          is_foreground: false,
          is_pinned: false,
          windows: [{ hwnd: 201, title: "未命名 - 记事本", is_foreground: false, is_minimized: false }],
        },
      ],
      pinned: [
        { target_id: "wechat", display_name: "微信", category: "即时通信", favorite: true, search_keys: ["微信", "wechat", "wx"], last_used_at: null, use_count: 2, running: true, is_foreground: true },
        { target_id: "vscode", display_name: "VS Code", category: "开发工具", favorite: true, search_keys: ["vs code", "vscode", "code"], last_used_at: null, use_count: 5, running: false, is_foreground: false },
      ],
      recent: [
        { target_id: "vscode", display_name: "VS Code", category: "开发工具", favorite: true, search_keys: ["vs code", "vscode", "code"], last_used_at: new Date().toISOString(), use_count: 5, running: false, is_foreground: false },
      ],
      all: [
        { target_id: "wechat", display_name: "微信", category: "即时通信", favorite: true, search_keys: ["微信", "wechat", "wx"], last_used_at: null, use_count: 2, running: true, is_foreground: true },
        { target_id: "vscode", display_name: "VS Code", category: "开发工具", favorite: true, search_keys: ["vs code", "vscode", "code"], last_used_at: null, use_count: 5, running: false, is_foreground: false },
      ],
      total_apps: 2,
    })),
    desktopShellInstalledApps: vi.fn(async () => [
      {
        target_id: "installed:calc",
        app_key: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
        display_name: "计算器",
        exe_path: "",
        category: "uwp",
        source: "uwp",
        favorite: false,
        search_keys: ["计算器", "jsq", "calculator"],
        last_used_at: null,
        use_count: 0,
        running: false,
        is_foreground: false,
      },
      {
        target_id: "installed:code",
        app_key: "c:\\apps\\code.exe",
        display_name: "VS Code",
        exe_path: "C:\\Apps\\Code.exe",
        category: "dev",
        source: "startmenu",
        favorite: false,
        search_keys: ["vs code", "code"],
        last_used_at: null,
        use_count: 0,
        running: false,
        is_foreground: false,
      },
      {
        target_id: "installed:notes",
        app_key: "notes",
        display_name: "记事本",
        exe_path: "C:\\Windows\\System32\\notepad.exe",
        category: "工具",
        source: "startmenu",
        favorite: false,
        search_keys: ["记事本", "bjs", "notepad"],
        last_used_at: null,
        use_count: 0,
        running: false,
        is_foreground: false,
      },
    ]),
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

vi.mock("../lib/globalSearchBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/globalSearchBridge")>();
  return {
    ...actual,
    globalSearch: vi.fn(async (query: string) => ({ query, groups: [], total_returned: 0 })),
  };
});

import Dock from "./Dock";
import StartMenuApp from "./StartMenuApp";
import TrayIsland from "./TrayIsland";
import {
  desktopShellApps,
  desktopShellCloseAppWindows,
  desktopShellCloseMenu,
  desktopShellLaunch,
  desktopShellMetrics,
  desktopShellOpenMenu,
  desktopShellOpenPanel,
  desktopShellRestoreNative,
  desktopShellSetDockOrder,
  desktopShellSetNativePreview,
  desktopShellSetVolume,
  desktopShellSystemAction,
  desktopShellTogglePanel,
} from "../lib/bridge";
import { navAppIcon } from "../lib/navigation";

const launchMock = vi.mocked(desktopShellLaunch);
const openMock = vi.mocked(desktopShellOpenMenu);
const closeMock = vi.mocked(desktopShellCloseMenu);
const restoreMock = vi.mocked(desktopShellRestoreNative);
const setVolumeMock = vi.mocked(desktopShellSetVolume);
const actionMock = vi.mocked(desktopShellSystemAction);
const setDockOrderMock = vi.mocked(desktopShellSetDockOrder);
const closeAppWindowsMock = vi.mocked(desktopShellCloseAppWindows);
const togglePanelMock = vi.mocked(desktopShellTogglePanel);
const openPanelMock = vi.mocked(desktopShellOpenPanel);
const nativePreviewMock = vi.mocked(desktopShellSetNativePreview);
const metricsMock = vi.mocked(desktopShellMetrics);
const appsMock = vi.mocked(desktopShellApps);
const iconMock = vi.mocked(navAppIcon);

beforeEach(() => {
  launchMock.mockClear();
  openMock.mockClear();
  closeMock.mockClear();
  restoreMock.mockClear();
  setVolumeMock.mockClear();
  actionMock.mockClear();
  setDockOrderMock.mockClear();
  closeAppWindowsMock.mockClear();
  togglePanelMock.mockClear();
  openPanelMock.mockClear();
  nativePreviewMock.mockClear();
  localStorage.clear();
  iconMock.mockClear();
  handlers.menu = undefined;
});

afterEach(() => {
  cleanup();
});

describe("Dock", () => {
  it("展示开始钮、固定应用与搜索钮；点击分别打开菜单/启动应用", async () => {
    const user = userEvent.setup();
    render(<Dock />);
    const start = screen.getByRole("button", { name: "开始菜单" });
    expect(start.getAttribute("aria-expanded")).toBe("false");
    await user.click(start);
    await waitFor(() => expect(openMock).toHaveBeenCalledWith(false));

    const appButton = await screen.findByRole("button", { name: "微信" });
    await user.click(appButton);
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("wechat"));

    await user.click(screen.getByRole("button", { name: /搜索应用/ }));
    await waitFor(() => expect(openMock).toHaveBeenCalledWith(true));
  });

  it("任务视图按钮发送 task_view 系统动作；运行中应用带运行标记", async () => {
    const user = userEvent.setup();
    render(<Dock />);
    const appButton = await screen.findByRole("button", { name: "微信" });
    expect(appButton.className).toContain("is-running");
    expect(appButton.className).toContain("is-active");
    await user.click(screen.getByRole("button", { name: "任务视图" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("task_view"));
  });

  it("追加未固定的运行中应用并与固定项去重，点击聚焦运行窗口", async () => {
    const user = userEvent.setup();
    render(<Dock />);
    const notesButton = await screen.findByRole("button", { name: "记事本" });
    expect(notesButton.className).toContain("is-running");
    expect(notesButton.getAttribute("data-pinned")).toBe("false");
    expect(screen.getAllByRole("button", { name: "微信" })).toHaveLength(1);
    await user.click(notesButton);
    await waitFor(() =>
      expect(launchMock).toHaveBeenCalledWith("running:C:\\Windows\\System32\\notepad.exe"),
    );
  });

  it("悬停固定应用展示运行窗口预览，点击窗口精确切换到对应句柄", async () => {
    render(<Dock />);
    const wechat = await screen.findByRole("button", { name: "微信" });
    fireEvent.pointerEnter(wechat);
    const preview = await screen.findByRole("dialog", { name: "微信 窗口预览" });
    expect(preview.textContent).toContain("运行中 · 2 个窗口");
    expect(preview.textContent).toContain("项目群");
    expect(preview.textContent).toContain("文件传输助手");
    expect(preview.textContent).toContain("已最小化");
    fireEvent.click(screen.getByRole("button", { name: /文件传输助手/ }));
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("running:hwnd:102"));
    expect(screen.queryByRole("dialog", { name: "微信 窗口预览" })).toBeNull();
  });

  it("右键固定应用打开跳转列表：单窗口关闭、切换窗口与关闭全部窗口", async () => {
    const user = userEvent.setup();
    render(<Dock />);
    const wechat = await screen.findByRole("button", { name: "微信" });
    fireEvent.contextMenu(wechat);
    expect(await screen.findByRole("menu", { name: "微信 跳转列表" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "关闭 项目群" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "关闭 项目群" }));
    await waitFor(() => expect(closeAppWindowsMock).toHaveBeenCalledWith("wechat", 101));
    expect(launchMock).not.toHaveBeenCalled();

    fireEvent.contextMenu(wechat);
    const menu = await screen.findByRole("menu", { name: "微信 跳转列表" });
    await user.click(within(menu).getByRole("menuitem", { name: /关闭所有窗口/ }));
    await waitFor(() => expect(closeAppWindowsMock).toHaveBeenCalledWith("wechat", null));

    fireEvent.contextMenu(wechat);
    const menuAgain = await screen.findByRole("menu", { name: "微信 跳转列表" });
    await user.click(within(menuAgain).getByRole("menuitem", { name: /项目群/ }));
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("running:hwnd:101"));
  });

  it("拖拽固定项提交新的 Dock 顺序，只重排固定项", async () => {
    const pinned = [
      { target_id: "p1", display_name: "应用一", exe_path: "C:\\Apps\\One.exe", category: "工具", favorite: true, search_keys: [], last_used_at: null, use_count: 1, running: false, is_foreground: false, is_pinned: true },
      { target_id: "p2", display_name: "应用二", exe_path: "C:\\Apps\\Two.exe", category: "工具", favorite: true, search_keys: [], last_used_at: null, use_count: 1, running: false, is_foreground: false, is_pinned: true },
      { target_id: "p3", display_name: "应用三", exe_path: "C:\\Apps\\Three.exe", category: "工具", favorite: true, search_keys: [], last_used_at: null, use_count: 1, running: false, is_foreground: false, is_pinned: true },
    ];
    const running = { target_id: "running:C:\\Apps\\Run.exe", display_name: "运行中应用", exe_path: "C:\\Apps\\Run.exe", category: "运行中", favorite: false, search_keys: [], last_used_at: null, use_count: 0, running: true, is_foreground: false, is_pinned: false };
    appsMock.mockResolvedValueOnce({ dock: [...pinned, running], pinned, recent: [], all: pinned, total_apps: 3 });
    render(<Dock />);
    const first = await screen.findByRole("button", { name: "应用一" });
    fireEvent.pointerDown(first, { button: 0, pointerId: 7, clientX: 100 });
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 260 });
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 260 });
    await waitFor(() => expect(setDockOrderMock).toHaveBeenCalledWith(["p2", "p3", "p1"]));
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("固定项超过 8 个收进更多固定应用溢出菜单，点击启动并支持 Esc 关闭", async () => {
    const user = userEvent.setup();
    const pinned = Array.from({ length: 10 }, (_, index) => ({
      target_id: `p${index + 1}`,
      display_name: `应用${index + 1}`,
      exe_path: `C:\\Apps\\App${index + 1}.exe`,
      category: "工具",
      favorite: true,
      search_keys: [],
      last_used_at: null,
      use_count: 1,
      running: false,
      is_foreground: false,
      is_pinned: true,
    }));
    appsMock.mockResolvedValueOnce({ dock: pinned, pinned, recent: [], all: pinned, total_apps: 10 });
    render(<Dock />);
    expect(await screen.findByRole("button", { name: "应用8" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "应用9" })).toBeNull();
    const more = screen.getByRole("button", { name: "更多固定应用（2 个）" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await user.click(more);
    const overflow = await screen.findByRole("dialog", { name: "更多固定应用" });
    expect(within(overflow).getByRole("button", { name: "应用9" })).toBeTruthy();
    expect(within(overflow).getByRole("button", { name: "应用10" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "更多固定应用" })).toBeNull());

    await user.click(more);
    const reopened = await screen.findByRole("dialog", { name: "更多固定应用" });
    await user.click(within(reopened).getByRole("button", { name: "应用9" }));
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("p9"));
    expect(screen.queryByRole("dialog", { name: "更多固定应用" })).toBeNull();
  });

  it("溢出菜单内右键打开跳转列表并启动应用", async () => {
    const user = userEvent.setup();
    const pinned = Array.from({ length: 10 }, (_, index) => ({
      target_id: `p${index + 1}`,
      display_name: `应用${index + 1}`,
      exe_path: `C:\\Apps\\App${index + 1}.exe`,
      category: "工具",
      favorite: true,
      search_keys: [],
      last_used_at: null,
      use_count: 1,
      running: false,
      is_foreground: false,
      is_pinned: true,
      windows: index === 8 ? [{ hwnd: 901, title: "溢出应用窗口", is_foreground: false }] : [],
    }));
    appsMock.mockResolvedValueOnce({ dock: pinned, pinned, recent: [], all: pinned, total_apps: 10 });
    appsMock.mockResolvedValueOnce({ dock: pinned, pinned, recent: [], all: pinned, total_apps: 10 });
    render(<Dock />);
    await user.click(await screen.findByRole("button", { name: "更多固定应用（2 个）" }));
    const overflow = await screen.findByRole("dialog", { name: "更多固定应用" });
    fireEvent.contextMenu(within(overflow).getByRole("button", { name: "应用9" }));
    const menu = await screen.findByRole("menu", { name: "应用9 跳转列表" });
    expect(menu.textContent).toContain("溢出应用窗口");
    await user.click(within(menu).getByRole("menuitem", { name: /溢出应用窗口/ }));
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("running:hwnd:901"));
  });

  it("溢出存在时拖拽仍保存包含溢出项的完整固定顺序", async () => {
    const pinned = Array.from({ length: 10 }, (_, index) => ({
      target_id: `p${index + 1}`,
      display_name: `应用${index + 1}`,
      exe_path: `C:\\Apps\\App${index + 1}.exe`,
      category: "工具",
      favorite: true,
      search_keys: [],
      last_used_at: null,
      use_count: 1,
      running: false,
      is_foreground: false,
      is_pinned: true,
    }));
    appsMock.mockResolvedValueOnce({ dock: pinned, pinned, recent: [], all: pinned, total_apps: 10 });
    render(<Dock />);
    const first = await screen.findByRole("button", { name: "应用1" });
    fireEvent.pointerDown(first, { button: 0, pointerId: 9, clientX: 100 });
    fireEvent.pointerMove(window, { pointerId: 9, clientX: 260 });
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 260 });
    await waitFor(() =>
      expect(setDockOrderMock).toHaveBeenCalledWith([
        "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p1", "p9", "p10",
      ]),
    );
    expect(launchMock).not.toHaveBeenCalled();
  });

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

describe("TrayIsland", () => {
  it("展示真实蓝牙电量/磁盘内存并支持切回原生任务栏", async () => {
    const user = userEvent.setup();
    render(<TrayIsland />);
    expect(await screen.findByText("92%")).toBeTruthy();
    expect(screen.getByText("61%")).toBeTruthy();
    expect(screen.getByText("69%")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "切回原生任务栏" }));
    await waitFor(() => expect(restoreMock).toHaveBeenCalledTimes(1));
  });

  it("输入法按钮打开独立输入法面板", async () => {
    const user = userEvent.setup();
    render(<TrayIsland />);
    const imeButton = await screen.findByRole("button", { name: "输入法：中" });
    await user.click(imeButton);
    await waitFor(() => expect(togglePanelMock).toHaveBeenCalledWith("ime"));
  });

  it("音量图标支持滚轮调节并调用真实系统音量接口", async () => {
    render(<TrayIsland />);
    const volumeBtn = await screen.findByRole("button", { name: /音量 62%/ });
    fireEvent.wheel(volumeBtn, { deltaY: -100 });
    expect(volumeBtn.getAttribute("aria-label")).toContain("音量 67%");
    await waitFor(() => expect(setVolumeMock).toHaveBeenCalledWith(67));
    fireEvent.wheel(volumeBtn, { deltaY: 100 });
    expect(volumeBtn.getAttribute("aria-label")).toContain("音量 62%");
    await waitFor(() => expect(setVolumeMock).toHaveBeenLastCalledWith(62));
  });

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

describe("StartMenuApp", () => {
  it("默认视图展示已固定与最近使用", async () => {
    render(<StartMenuApp />);
    expect(await screen.findByText("已固定")).toBeTruthy();
    expect(screen.getByText("最近使用")).toBeTruthy();
    expect((await screen.findAllByRole("button", { name: /VS Code/ })).length).toBeGreaterThan(0);
  });

  it("支持拼音首字母过滤、Enter 启动与 Esc 收起", async () => {
    const user = userEvent.setup();
    render(<StartMenuApp />);
    const input = screen.getByRole("textbox", { name: /搜索应用/ });
    await screen.findByText("已固定");
    await user.type(input, "wx");
    const option = await screen.findByRole("option", { name: /微信/ });
    expect((option as HTMLElement).getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("wechat"));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(closeMock).toHaveBeenCalled());
  });

  it("无结果时展示空态提示", async () => {
    const user = userEvent.setup();
    render(<StartMenuApp />);
    const input = screen.getByRole("textbox", { name: /搜索应用/ });
    await user.type(input, "zzzz");
    expect(await screen.findByText("没有找到匹配的应用")).toBeTruthy();
  });

  it("已安装应用图标通过 appKey 请求真实图标", async () => {
    const user = userEvent.setup();
    render(<StartMenuApp />);
    await screen.findByText("已固定");
    await user.click(screen.getByRole("button", { name: /全部应用/ }));
    await screen.findByText("记事本");
    await waitFor(() =>
      expect(iconMock).toHaveBeenCalledWith(expect.objectContaining({ appKey: "notes" })),
    );
  });

  it("全量搜索覆盖已安装应用索引并支持启动", async () => {
    const user = userEvent.setup();
    render(<StartMenuApp />);
    const input = screen.getByRole("textbox", { name: /搜索应用/ });
    await screen.findByText("已固定");
    await user.type(input, "jsq");
    const option = await screen.findByRole("option", { name: /计算器/ });
    expect(option.textContent).toContain("已安装");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("installed:calc"));
  });

  it("全部应用视图展示合并去重后的应用并可返回", async () => {
    const user = userEvent.setup();
    render(<StartMenuApp />);
    await screen.findByText("已固定");
    await user.click(screen.getByRole("button", { name: /全部应用/ }));
    expect(await screen.findByText("计算器")).toBeTruthy();
    expect(screen.queryByText("已固定")).toBeNull();
    await user.click(screen.getByRole("button", { name: /返回/ }));
    expect(screen.getByText("已固定")).toBeTruthy();
  });

  it("底部账户区显示真实用户名，电源菜单提供锁定/睡眠/关机/重启", async () => {
    const user = userEvent.setup();
    render(<StartMenuApp />);
    await screen.findByText("已固定");
    expect(await screen.findByText("沈文源")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "电源选项" }));
    expect(screen.getByRole("menuitem", { name: "锁定" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "睡眠" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "关机" })).toBeTruthy();
    await user.click(screen.getByRole("menuitem", { name: "重启" }));
    await waitFor(() => expect(actionMock).toHaveBeenCalledWith("restart"));
  });

  it("打开事件重置查询并聚焦搜索框", async () => {
    render(<StartMenuApp />);
    await waitFor(() => expect(handlers.menu).toBeTruthy());
    const input = screen.getByRole("textbox", { name: /搜索应用/ });
    const user = userEvent.setup();
    await user.click(input);
    await user.type(input, "vs");
    expect((input as HTMLInputElement).value).toBe("vs");
    handlers.menu?.({ open: true, reason: "win-key", focusSearch: true });
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));
  });
});