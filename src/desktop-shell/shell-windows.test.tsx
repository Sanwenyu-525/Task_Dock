/**
 * @vitest-environment jsdom
 */
//! 壳层窗口（Dock / 开始菜单）冒烟测试：mock IPC 与事件，验证默认视图、
//! 过滤、键盘导航、Enter 启动、Esc 收起与 Dock 按钮调用。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const handlers: {
  menu?: (payload: { open: boolean; reason?: string; focusSearch?: boolean; sessionId?: string | null; transitionSeq?: string }) => void;
  popSpec?: (spec: unknown) => void;
  popHover?: (payload: { hovering: boolean }) => void;
  popDismiss?: () => void;
  cabin?: (payload: { open: boolean; reason?: string }) => void;
} = {};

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
            { hwnd: 101, pid: 301, class_name: "WeChatWnd", title: "项目群", is_foreground: true, is_minimized: false },
            { hwnd: 102, pid: 301, class_name: "WeChatWnd", title: "文件传输助手", is_foreground: false, is_minimized: true },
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
          windows: [{ hwnd: 201, pid: 401, class_name: "Notepad", title: "未命名 - 记事本", is_foreground: false, is_minimized: false }],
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
    onDesktopShellMenuVisibility: vi.fn(async (cb: (payload: { open: boolean; reason?: string; focusSearch?: boolean; sessionId?: string | null; transitionSeq?: string }) => void) => {
      handlers.menu = cb;
      return () => {};
    }),
    desktopShellCloseMenu: vi.fn(async () => ({})),
    desktopShellOpenMenu: vi.fn(async () => ({})),
    desktopShellLaunch: vi.fn(async () => ({ success: true })),
    desktopLayerStatus: vi.fn(async () => ({ cabin_open: false })),
    desktopLayerOpenCabin: vi.fn(async () => ({ cabin_open: true })),
    desktopLayerCloseCabin: vi.fn(async () => ({ cabin_open: false })),
    onDesktopLayerCabin: vi.fn(async (cb: (payload: { open: boolean; reason?: string }) => void) => {
      handlers.cabin = cb;
      return () => {};
    }),
    shelfStats: vi.fn(async () => ({ total: 2 })),
    desktopShellSetDockOrder: vi.fn(async (order, snapshot) => ({ order, snapshot: { ...snapshot, revision: "next" } })),
    desktopShellCloseAppWindows: vi.fn(async () => 1),
    desktopShellSetDockMetrics: vi.fn(async () => true),
    desktopShellSetDockPopInteractive: vi.fn(async () => true),
    emitDesktopShellDockPopSpec: vi.fn(async (spec: unknown) => {
      queueMicrotask(() => handlers.popSpec?.(spec));
    }),
    onDesktopShellDockPopSpec: vi.fn(async (cb: (spec: unknown) => void) => {
      handlers.popSpec = cb;
      return () => {};
    }),
    emitDesktopShellDockPopHover: vi.fn(async (hovering: boolean) => {
      queueMicrotask(() => handlers.popHover?.({ hovering }));
    }),
    onDesktopShellDockPopHover: vi.fn(async (cb: (payload: { hovering: boolean }) => void) => {
      handlers.popHover = cb;
      return () => {};
    }),
    emitDesktopShellDockPopDismiss: vi.fn(async () => {
      queueMicrotask(() => handlers.popDismiss?.());
    }),
    onDesktopShellDockPopDismiss: vi.fn(async (cb: () => void) => {
      handlers.popDismiss = cb;
      return () => {};
    }),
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
import DockPop from "./DockPop";
import TrayIsland from "./TrayIsland";
import {
  desktopLayerCloseCabin,
  desktopLayerOpenCabin,
  desktopLayerStatus,
  desktopShellApps,
  desktopShellCloseAppWindows,
  desktopShellCloseMenu,
  desktopShellLaunch,
  desktopShellOpenMenu,
  desktopShellOpenPanel,
  desktopShellRestoreNative,
  desktopShellSetDockMetrics,
  desktopShellSetDockOrder,
  desktopShellSetDockPopInteractive,
  desktopShellSetVolume,
  desktopShellSystemAction,
  desktopShellTogglePanel,
} from "../lib/bridge";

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
const appsMock = vi.mocked(desktopShellApps);
const setDockMetricsMock = vi.mocked(desktopShellSetDockMetrics);
const setDockPopInteractiveMock = vi.mocked(desktopShellSetDockPopInteractive);
const layerStatusMock = vi.mocked(desktopLayerStatus);
const layerOpenCabinMock = vi.mocked(desktopLayerOpenCabin);
const layerCloseCabinMock = vi.mocked(desktopLayerCloseCabin);

beforeEach(() => {
  launchMock.mockClear();
  openMock.mockClear();
  closeMock.mockClear();
  restoreMock.mockClear();
  setVolumeMock.mockClear();
  actionMock.mockClear();
  setDockOrderMock.mockReset();
  appsMock.mockReset();
  closeAppWindowsMock.mockClear();
  togglePanelMock.mockClear();
  openPanelMock.mockClear();
  layerStatusMock.mockClear();
  layerOpenCabinMock.mockClear();
  layerCloseCabinMock.mockClear();
  setDockMetricsMock.mockClear();
  setDockPopInteractiveMock.mockClear();
  localStorage.clear();
  handlers.menu = undefined;
  handlers.popSpec = undefined;
  handlers.popHover = undefined;
  handlers.popDismiss = undefined;
  handlers.cabin = undefined;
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
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("wechat", undefined, {running: true, windows: [expect.objectContaining({hwnd:101,pid:301,class_name:"WeChatWnd"}),expect.objectContaining({hwnd:102,pid:301,class_name:"WeChatWnd"})]}));

    await user.click(screen.getByRole("button", { name: /搜索应用/ }));
    await waitFor(() => expect(openPanelMock).toHaveBeenCalledWith("search"));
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

  it("Dock 桌面舱入口显示暂存徽标，点击开舱/收舱并与全局事件同步", async () => {
    const user = userEvent.setup();
    render(<Dock />);
    const button = await screen.findByTestId("desktop-shell-cabin-btn");
    expect((await screen.findByTestId("desktop-shell-cabin-badge")).textContent).toBe("2");
    await waitFor(() => expect(layerStatusMock).toHaveBeenCalled());
    expect(button.getAttribute("aria-pressed")).toBe("false");

    await user.click(button);
    await waitFor(() => expect(layerOpenCabinMock).toHaveBeenCalledWith(false));
    handlers.cabin?.({ open: true, reason: "dock" });
    await waitFor(() => expect(button.getAttribute("aria-pressed")).toBe("true"));
    expect(button.className).toContain("is-open");

    await user.click(button);
    await waitFor(() => expect(layerCloseCabinMock).toHaveBeenCalled());
    handlers.cabin?.({ open: false, reason: "ui" });
    await waitFor(() => expect(button.getAttribute("aria-pressed")).toBe("false"));
    expect(button.className).not.toContain("is-open");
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
      expect(launchMock).toHaveBeenCalledWith("running:C:\\Windows\\System32\\notepad.exe", undefined, {running:true, windows:[expect.objectContaining({hwnd:201,pid:401,class_name:"Notepad"})]}),
    );
  });

  it("悬停运行应用在 dockpop 展示窗口预览，点击窗口精确切换到对应句柄，且不扩高 Dock 舞台", async () => {
    const { container } = render(<><Dock /><DockPop /></>);
    const wechat = await screen.findByRole("button", { name: "微信" });
    fireEvent.pointerEnter(wechat);
    const preview = await screen.findByRole("dialog", { name: "微信 窗口预览" });
    expect(preview.textContent).toContain("运行中 · 2 个窗口");
    expect(preview.textContent).toContain("项目群");
    expect(preview.textContent).toContain("文件传输助手");
    expect(preview.textContent).toContain("已最小化");
    // 预览迁至独立固定尺寸弹层窗：Dock 主窗本地不渲染预览卡，舞台宽高不被预览 / 气泡扩高。
    expect(container.querySelector(".ds-dock-window .ds-dock-preview")).toBeNull();
    expect(container.querySelector(".ds-dockpop-window .ds-dock-preview")).not.toBeNull();
    // 预览卡属于可交互弹层：放开弹层窗鼠标事件并参与自动隐藏判定。
    expect(setDockPopInteractiveMock).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: /文件传输助手/ }));
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("running:hwnd:102"));
    expect(screen.queryByRole("dialog", { name: "微信 窗口预览" })).toBeNull();
  });

  it("dockpop 收到工具气泡视图时保持鼠标穿透，不放开窗口交互", async () => {
    const { container } = render(<><Dock /><DockPop /></>);
    await waitFor(() => expect(handlers.popSpec).toBeTruthy());
    handlers.popSpec?.({
      kind: "tooltip",
      text: "任务视图",
      anchorDx: 0,
      stageW: 400,
      bottom: 0,
    });
    await waitFor(() => {
      const tip = container.querySelector(".ds-dockpop-window .ds-island-tip");
      expect(tip).not.toBeNull();
      expect(tip?.textContent).toBe("任务视图");
    });
    // 气泡视图维持鼠标穿透：不得把弹层窗放开为可交互（初始即为穿透，无需重复下发 false）。
    expect(setDockPopInteractiveMock).not.toHaveBeenCalledWith(true);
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

  it("旧菜单关闭事件不能回滚新版Dock展开状态，用户当前手动关闭仍生效", async () => {
    render(<Dock />);
    await waitFor(() => expect(handlers.menu).toBeTruthy());
    const start = screen.getByRole("button",{name:"开始菜单"});
    await act(async () => handlers.menu?.({open:true,sessionId:"B",transitionSeq:"102"}));
    expect(start.getAttribute("aria-expanded")).toBe("true");
    await act(async () => handlers.menu?.({open:false,sessionId:"A",transitionSeq:"101"}));
    expect(start.getAttribute("aria-expanded")).toBe("true");
    await act(async () => { fireEvent.click(start); });
    expect(closeMock).toHaveBeenCalledWith("B");
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it("拖拽固定项提交新的 Dock 顺序，只重排固定项", async () => {
    const pinned = [
      { target_id: "p1", display_name: "应用一", exe_path: "C:\\Apps\\One.exe", category: "工具", favorite: true, search_keys: [], last_used_at: null, use_count: 1, running: false, is_foreground: false, is_pinned: true },
      { target_id: "p2", display_name: "应用二", exe_path: "C:\\Apps\\Two.exe", category: "工具", favorite: true, search_keys: [], last_used_at: null, use_count: 1, running: false, is_foreground: false, is_pinned: true },
      { target_id: "p3", display_name: "应用三", exe_path: "C:\\Apps\\Three.exe", category: "工具", favorite: true, search_keys: [], last_used_at: null, use_count: 1, running: false, is_foreground: false, is_pinned: true },
    ];
    const running = { target_id: "running:C:\\Apps\\Run.exe", display_name: "运行中应用", exe_path: "C:\\Apps\\Run.exe", category: "运行中", favorite: false, search_keys: [], last_used_at: null, use_count: 0, running: true, is_foreground: false, is_pinned: false };
    appsMock.mockResolvedValueOnce({ dock: [...pinned, running], pinned, recent: [], all: pinned, total_apps: 3, pin_source: "shell_complete", dock_order_snapshot: { source: "shell_complete", active_ids: pinned.map(app => app.target_id).sort(), revision: "base", can_reorder: true } });
    render(<Dock />);
    const first = await screen.findByRole("button", { name: "应用一" });
    fireEvent.pointerDown(first, { button: 0, pointerId: 7, clientX: 100 });
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 260 });
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 260 });
    await waitFor(() => expect(setDockOrderMock).toHaveBeenCalledWith(["p2", "p3", "p1"], expect.objectContaining({source:"shell_complete", revision:"base", active_ids:["p1","p2","p3"]})));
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
    render(<><Dock /><DockPop /></>);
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
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("p9", undefined, {running:false, windows:[]}));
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
    render(<><Dock /><DockPop /></>);
    await user.click(await screen.findByRole("button", { name: "更多固定应用（2 个）" }));
    const overflow = await screen.findByRole("dialog", { name: "更多固定应用" });
    fireEvent.contextMenu(within(overflow).getByRole("button", { name: "应用9" }));
    const menu = await screen.findByRole("menu", { name: "应用9 跳转列表" });
    expect(menu.textContent).toContain("溢出应用窗口");
    await user.click(within(menu).getByRole("menuitem", { name: /溢出应用窗口/ }));
    await waitFor(() => expect(launchMock).toHaveBeenCalledWith("running:hwnd:901"));
  });

  it("Dock 连续松手只串行写入，第一笔确认不覆盖第二笔，后续失败回到真实确认", async () => {
    const ids = ["p1", "p2", "p3"];
    const pinned = ids.map(id => ({ target_id: id, display_name: id, category: "工具", favorite: true,
      search_keys: [], last_used_at: null, use_count: 1, running: false, is_foreground: false, is_pinned: true }));
    let saved = [...ids];
    let revision = 0;
    const snapshot = () => ({ source: "shell_complete" as const, active_ids: [...ids], revision: String(revision), can_reorder: true });
    appsMock.mockImplementation(async () => {
      const ordered = saved.map(id => pinned.find(app => app.target_id === id)!);
      return { dock: ordered, pinned, recent: [], all: pinned, total_apps: 3, pin_source: "shell_complete", dock_order_snapshot: snapshot() };
    });
    let releaseA!: () => void;
    let rejectB!: (error: Error) => void;
    const a = new Promise<void>(resolve => { releaseA = resolve; });
    const b = new Promise<void>((_resolve, reject) => { rejectB = reject; });
    setDockOrderMock.mockImplementationOnce(async (order, ticket) => {
      expect(ticket.revision).toBe("0");
      await a;
      saved = order;
      revision++;
      return { order, snapshot: snapshot() };
    }).mockImplementationOnce(async (order, ticket) => {
      expect(ticket.revision).toBe("1");
      await b;
      return { order, snapshot: snapshot() };
    });
    render(<Dock />);
    await screen.findByRole("button", { name: "p1" });
    const current = () => Array.from(document.querySelectorAll<HTMLElement>("[data-dock-id]")).map(el => el.dataset.dockId);
    const moveFirst = async (id: string, pointerId: number) => {
      fireEvent.pointerDown(screen.getByRole("button", { name: id }), { button: 0, pointerId, clientX: 100 });
      await act(async () => {
        fireEvent.pointerMove(window, { pointerId, clientX: 260 });
        fireEvent.pointerUp(window, { pointerId, clientX: 260 });
      });
    };
    await moveFirst("p1", 77);
    expect(current()).toEqual(["p2","p3","p1"]);
    await moveFirst("p2", 78);
    expect(current()).toEqual(["p3","p1","p2"]);
    expect(setDockOrderMock).toHaveBeenCalledTimes(1);
    await act(async () => releaseA());
    expect(setDockOrderMock).toHaveBeenNthCalledWith(2, ["p3","p1","p2"], expect.objectContaining({revision:"1"}));
    expect(current()).toEqual(["p3","p1","p2"]);
    await act(async () => rejectB(new Error("save failed")));
    expect(current()).toEqual(["p2","p3","p1"]);
    expect(screen.getByRole("alert").textContent).toContain("排序未保存");
    expect(launchMock).not.toHaveBeenCalled();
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
    appsMock.mockResolvedValueOnce({ dock: pinned, pinned, recent: [], all: pinned, total_apps: 10, pin_source: "shell_complete", dock_order_snapshot: { source: "shell_complete", active_ids: pinned.map(app => app.target_id).sort(), revision: "base", can_reorder: true } });
    render(<Dock />);
    const first = await screen.findByRole("button", { name: "应用1" });
    fireEvent.pointerDown(first, { button: 0, pointerId: 9, clientX: 100 });
    fireEvent.pointerMove(window, { pointerId: 9, clientX: 260 });
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 260 });
    await waitFor(() =>
      expect(setDockOrderMock).toHaveBeenCalledWith([
        "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p1", "p9", "p10",
      ], expect.objectContaining({source:"shell_complete", revision:"base", active_ids:pinned.map(app => app.target_id).sort()})),
    );
    expect(launchMock).not.toHaveBeenCalled();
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

});
