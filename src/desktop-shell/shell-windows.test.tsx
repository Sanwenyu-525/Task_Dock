/**
 * @vitest-environment jsdom
 */
//! 壳层窗口（Dock / 开始菜单）冒烟测试：mock IPC 与事件，验证默认视图、
//! 过滤、键盘导航、Enter 启动、Esc 收起与 Dock 按钮调用。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
        { target_id: "wechat", display_name: "微信", category: "即时通信", favorite: true, search_keys: ["微信", "wechat", "wx"], last_used_at: null, use_count: 2, running: true, is_foreground: true },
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
    desktopShellSystemAction: vi.fn(async () => undefined),
    desktopShellSetIslandMetrics: vi.fn(async () => true),
    onDesktopShellAppsChanged: vi.fn(async () => () => {}),
    onDesktopShellMenuVisibility: vi.fn(async (cb: (payload: { open: boolean; reason?: string; focusSearch?: boolean }) => void) => {
      handlers.menu = cb;
      return () => {};
    }),
    desktopShellCloseMenu: vi.fn(async () => ({})),
    desktopShellOpenMenu: vi.fn(async () => ({})),
    desktopShellLaunch: vi.fn(async () => ({ success: true })),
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
  desktopShellCloseMenu,
  desktopShellLaunch,
  desktopShellOpenMenu,
  desktopShellRestoreNative,
  desktopShellSetVolume,
  desktopShellSystemAction,
} from "../lib/bridge";
import { navAppIcon } from "../lib/navigation";

const launchMock = vi.mocked(desktopShellLaunch);
const openMock = vi.mocked(desktopShellOpenMenu);
const closeMock = vi.mocked(desktopShellCloseMenu);
const restoreMock = vi.mocked(desktopShellRestoreNative);
const setVolumeMock = vi.mocked(desktopShellSetVolume);
const actionMock = vi.mocked(desktopShellSystemAction);
const iconMock = vi.mocked(navAppIcon);

beforeEach(() => {
  launchMock.mockClear();
  openMock.mockClear();
  closeMock.mockClear();
  restoreMock.mockClear();
  setVolumeMock.mockClear();
  actionMock.mockClear();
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
    expect(screen.getAllByRole("button", { name: "微信" })).toHaveLength(1);
    await user.click(notesButton);
    await waitFor(() =>
      expect(launchMock).toHaveBeenCalledWith("running:C:\\Windows\\System32\\notepad.exe"),
    );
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