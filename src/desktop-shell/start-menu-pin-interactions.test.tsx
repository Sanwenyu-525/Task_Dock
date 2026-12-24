/**
 * @vitest-environment jsdom
 */
//! 开始菜单固定项交互：右键菜单（打开文件位置 / 以管理员身份运行）与拖拽重排持久化。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  launch: vi.fn(async (_targetId: string) => ({ success: true })),
  setPinnedOrder: vi.fn(async (_order: string[]) => true),
  appAction: vi.fn(async (_targetId: string, _action: string) => true),
  installed: [] as Array<Record<string, unknown>>,
}));

const pinnedApps = [
  {
    target_id: "winpin:One.lnk",
    display_name: "应用一",
    exe_path: "C:\\Apps\\One.exe",
    category: "Windows 固定",
    favorite: true,
    search_keys: ["应用一", "one"],
    last_used_at: null,
    use_count: 1,
    running: false,
    is_foreground: false,
    is_pinned: true,
  },
  {
    target_id: "winpin:Two.lnk",
    display_name: "应用二",
    exe_path: "C:\\Apps\\Two.exe",
    category: "Windows 固定",
    favorite: true,
    search_keys: ["应用二", "two"],
    last_used_at: null,
    use_count: 1,
    running: false,
    is_foreground: false,
    is_pinned: true,
  },
  {
    target_id: "winpin:Three.lnk",
    display_name: "应用三",
    exe_path: "C:\\Apps\\Three.exe",
    category: "Windows 固定",
    favorite: true,
    search_keys: ["应用三", "three"],
    last_used_at: null,
    use_count: 1,
    running: false,
    is_foreground: false,
    is_pinned: true,
  },
];

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    getSettings: vi.fn(async () => ({ theme: "dark", visual_preset: "frosted" })),
    onSettingsChanged: vi.fn(async () => () => {}),
    desktopShellApps: vi.fn(async () => ({
      dock: [],
      pinned: pinnedApps,
      recent: [],
      all: pinnedApps,
      total_apps: pinnedApps.length,
    })),
    desktopShellInstalledApps: vi.fn(async () => state.installed),
    desktopShellMetrics: vi.fn(async () => ({
      battery: null,
      memory: { total_bytes: 1, used_bytes: 1, percent: 50 },
      disks: [],
      bluetooth: [],
      network: { connected: true, wifi_ssid: "Task Dock 5G" },
      volume: 62,
      brightness: 72,
      user_name: "测试用户",
      ime: "中",
      unread_notifications: 0,
    })),
    desktopShellStatus: vi.fn(async () => ({ active_panel: null })),
    onDesktopShellPanel: vi.fn(async () => () => {}),
    desktopShellTogglePanel: vi.fn(async () => ({})),
    desktopShellSystemAction: vi.fn(async () => undefined),
    desktopShellSetIslandMetrics: vi.fn(async () => true),
    onDesktopShellAppsChanged: vi.fn(async () => () => {}),
    onDesktopShellMenuVisibility: vi.fn(async () => () => {}),
    desktopShellCloseMenu: vi.fn(async () => ({})),
    desktopShellOpenMenu: vi.fn(async () => ({})),
    desktopShellLaunch: state.launch,
    desktopShellSetMenuHeight: vi.fn(async () => true),
    desktopShellSetDockOrder: vi.fn(async () => true),
    desktopShellSetStartPinnedOrder: state.setPinnedOrder,
    desktopShellAppAction: state.appAction,
    desktopShellSearchHistory: vi.fn(async () => []),
    desktopShellRecordSearch: vi.fn(async (keyword: string) => [keyword]),
    desktopShellClearSearchHistory: vi.fn(async () => []),
    desktopShellBackdrop: vi.fn(async () => null),
    desktopShellRestoreNative: vi.fn(async () => ({})),
  };
});

vi.mock("../lib/globalSearchBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/globalSearchBridge")>();
  return {
    ...actual,
    globalSearch: vi.fn(async () => ({ query: "", groups: [], total_returned: 0 })),
  };
});

vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerOpenInWorkbench: vi.fn(async () => ({ request_id: 1, created: false })),
  };
});

import StartMenuApp from "./StartMenuApp";

function mockRect(element: HTMLElement, left: number, top: number) {
  element.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + 100,
      bottom: top + 80,
      width: 100,
      height: 80,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

async function setup() {
  render(<StartMenuApp />);
  await screen.findByText("已固定");
  const tile = (name: string) => document.querySelector<HTMLButtonElement>(`.ds-tile[data-tip="${name}"]`);
  await waitFor(() => expect(tile("应用一")).toBeTruthy());
  return {
    one: tile("应用一") as HTMLButtonElement,
    two: tile("应用二") as HTMLButtonElement,
    three: tile("应用三") as HTMLButtonElement,
  };
}

beforeEach(() => {
  state.launch.mockReset();
  state.launch.mockResolvedValue({ success: true });
  state.setPinnedOrder.mockReset();
  state.setPinnedOrder.mockResolvedValue(true);
  state.appAction.mockReset();
  state.appAction.mockResolvedValue(true);
  state.installed = [];
});

afterEach(() => {
  cleanup();
});

describe("开始菜单固定项右键菜单", () => {
  it("右键固定项打开菜单并调用后端动作，执行后关闭菜单", async () => {
    const { one } = await setup();
    fireEvent.contextMenu(one, { clientX: 120, clientY: 160 });
    const menu = await screen.findByRole("menu", { name: "开始菜单应用菜单" });
    expect(menu).toBeTruthy();
    expect(screen.getByText("打开文件位置")).toBeTruthy();
    expect(screen.getByText("以管理员身份运行")).toBeTruthy();
    expect(one.classList.contains("is-dragging")).toBe(false);

    fireEvent.click(screen.getByRole("menuitem", { name: "以管理员身份运行" }));
    await waitFor(() =>
      expect(state.appAction).toHaveBeenCalledWith("winpin:One.lnk", "run_as_admin"),
    );
    await waitFor(() => expect(screen.queryByRole("menu", { name: "开始菜单应用菜单" })).toBeNull());

    fireEvent.contextMenu(one, { clientX: 120, clientY: 160 });
    await screen.findByRole("menu", { name: "开始菜单应用菜单" });
    fireEvent.click(screen.getByRole("menuitem", { name: "打开文件位置" }));
    await waitFor(() =>
      expect(state.appAction).toHaveBeenCalledWith("winpin:One.lnk", "open_location"),
    );
  });

  it("按 Esc 先关闭右键菜单而不收起开始菜单", async () => {
    const { two } = await setup();
    fireEvent.contextMenu(two, { clientX: 100, clientY: 100 });
    await screen.findByRole("menu", { name: "开始菜单应用菜单" });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "开始菜单应用菜单" })).toBeNull());
  });

  it("已固定应用可取消固定，卸载需二次确认后才调用后端", async () => {
    const { one } = await setup();
    fireEvent.contextMenu(one, { clientX: 120, clientY: 160 });
    await screen.findByRole("menu", { name: "开始菜单应用菜单" });
    expect(screen.getByText(/已固定到任务栏/)).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "从任务栏取消固定" }));
    await waitFor(() =>
      expect(state.appAction).toHaveBeenCalledWith("winpin:One.lnk", "unpin_taskbar"),
    );

    state.appAction.mockClear();
    fireEvent.contextMenu(one, { clientX: 120, clientY: 160 });
    await screen.findByRole("menu", { name: "开始菜单应用菜单" });
    fireEvent.click(screen.getByRole("menuitem", { name: "卸载" }));
    expect(state.appAction).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog", { name: "确认卸载应用" }).textContent).toContain("应用一");
    fireEvent.click(screen.getByRole("menuitem", { name: "取消" }));
    expect(screen.getByRole("menuitem", { name: "卸载" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "卸载" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "确认卸载" }));
    await waitFor(() =>
      expect(state.appAction).toHaveBeenCalledWith("winpin:One.lnk", "uninstall"),
    );
  });

  it("全部应用中的未固定应用可右键固定到任务栏", async () => {
    state.installed = [
      {
        target_id: "app:New.exe",
        display_name: "新应用",
        exe_path: "C:\\Apps\\New.exe",
        category: "工具",
        favorite: false,
        search_keys: ["新应用", "new"],
        last_used_at: null,
        use_count: 0,
        running: false,
        is_foreground: false,
        is_pinned: false,
      },
    ];
    render(<StartMenuApp />);
    await screen.findByText("已固定");
    fireEvent.click(screen.getByRole("button", { name: /全部应用/ }));
    const row = await waitFor(() => {
      const element = document.querySelector<HTMLButtonElement>('.ds-allapps-row[data-tip="新应用"]');
      expect(element).toBeTruthy();
      return element as HTMLButtonElement;
    });
    fireEvent.contextMenu(row, { clientX: 90, clientY: 120 });
    await screen.findByRole("menu", { name: "开始菜单应用菜单" });
    expect(screen.getByText(/未固定到任务栏/)).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "固定到任务栏" }));
    await waitFor(() =>
      expect(state.appAction).toHaveBeenCalledWith("app:New.exe", "pin_taskbar"),
    );
  });
});

describe("开始菜单固定项拖拽重排", () => {
  it("拖动第一项到第二格后保存新顺序并阻止误触启动", async () => {
    const { one, two, three } = await setup();
    mockRect(one, 0, 0);
    mockRect(two, 100, 0);
    mockRect(three, 200, 0);

    fireEvent.pointerDown(one, { button: 0, pointerId: 7, clientX: 20, clientY: 20 });
    await act(async () => {
      fireEvent.pointerMove(window, { pointerId: 7, clientX: 180, clientY: 30 });
    });
    expect(one.classList.contains("is-dragging")).toBe(true);
    const grid = one.closest(".ds-grid") as HTMLElement;
    expect(grid.classList.contains("is-reordering")).toBe(true);

    await act(async () => {
      fireEvent.pointerUp(window, { pointerId: 7, clientX: 180, clientY: 30 });
    });
    expect(state.setPinnedOrder).toHaveBeenCalledWith([
      "winpin:Two.lnk",
      "winpin:One.lnk",
      "winpin:Three.lnk",
    ]);
    const order = Array.from(document.querySelectorAll<HTMLElement>("[data-pin-tile]")).map(
      (element) => element.dataset.pinTile,
    );
    expect(order).toEqual(["winpin:Two.lnk", "winpin:One.lnk", "winpin:Three.lnk"]);

    // 松手后紧邻的 click 被抑制，不会误触启动。
    fireEvent.click(one);
    expect(state.launch).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 70));
    fireEvent.click(document.querySelector<HTMLButtonElement>('.ds-tile[data-tip="应用一"]') as HTMLButtonElement);
    await waitFor(() => expect(state.launch).toHaveBeenCalledWith("winpin:One.lnk"));
  });

  it("拖拽中按 Esc 取消并恢复原顺序", async () => {
    const { one, two } = await setup();
    mockRect(one, 0, 0);
    mockRect(two, 100, 0);
    fireEvent.pointerDown(one, { button: 0, pointerId: 9, clientX: 20, clientY: 20 });
    await act(async () => {
      fireEvent.pointerMove(window, { pointerId: 9, clientX: 180, clientY: 30 });
    });
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(state.setPinnedOrder).not.toHaveBeenCalled();
    expect(one.classList.contains("is-dragging")).toBe(false);
    const order = Array.from(document.querySelectorAll<HTMLElement>("[data-pin-tile]")).map(
      (element) => element.dataset.pinTile,
    );
    expect(order).toEqual(["winpin:One.lnk", "winpin:Two.lnk", "winpin:Three.lnk"]);
  });
});