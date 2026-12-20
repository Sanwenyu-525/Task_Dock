/**
 * @vitest-environment jsdom
 */
//! 副屏任务栏组件冒烟测试：应用清单、开始/搜索、应用启动、面板切换与系统动作。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const bridgeMocks = vi.hoisted(() => ({
  desktopShellApps: vi.fn(async () => ({
    dock: [
      {
        target_id: "wechat",
        display_name: "微信",
        category: "即时通信",
        favorite: true,
        search_keys: ["微信"],
        last_used_at: null,
        use_count: 2,
        running: true,
        is_foreground: true,
      },
      {
        target_id: "vscode",
        display_name: "VS Code",
        category: "开发工具",
        favorite: true,
        search_keys: ["vscode"],
        last_used_at: null,
        use_count: 5,
        running: false,
        is_foreground: false,
      },
    ],
    pinned: [],
    recent: [],
    all: [],
    total_apps: 2,
  })),
  desktopShellOpenMenu: vi.fn(async () => ({})),
  desktopShellCloseMenu: vi.fn(async () => ({})),
  desktopShellTogglePanel: vi.fn(async () => ({})),
  desktopShellLaunch: vi.fn(async () => ({ ok: true })),
  desktopShellSystemAction: vi.fn(async () => true),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    getSettings: vi.fn(async () => ({ theme: "dark", visual_preset: "frosted" })),
    onSettingsChanged: vi.fn(async () => () => {}),
    onDesktopShellAppsChanged: vi.fn(async () => () => {}),
    onDesktopShellMenuVisibility: vi.fn(async () => () => {}),
    desktopShellApps: bridgeMocks.desktopShellApps,
    desktopShellOpenMenu: bridgeMocks.desktopShellOpenMenu,
    desktopShellCloseMenu: bridgeMocks.desktopShellCloseMenu,
    desktopShellTogglePanel: bridgeMocks.desktopShellTogglePanel,
    desktopShellLaunch: bridgeMocks.desktopShellLaunch,
    desktopShellSystemAction: bridgeMocks.desktopShellSystemAction,
  };
});

import SecondaryTaskbar from "./SecondaryTaskbar";

describe("SecondaryTaskbar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders pinned/running apps and wires taskbar actions", async () => {
    const user = userEvent.setup();
    render(<SecondaryTaskbar />);

    const wechat = await screen.findByRole("button", { name: "微信" });
    expect(screen.getByRole("button", { name: "VS Code" })).toBeTruthy();
    expect(wechat.className).toContain("is-running");
    expect(wechat.className).toContain("is-active");

    await user.click(screen.getByRole("button", { name: "开始菜单" }));
    expect(bridgeMocks.desktopShellOpenMenu).toHaveBeenCalledWith(false);

    await user.click(wechat);
    expect(bridgeMocks.desktopShellLaunch).toHaveBeenCalledWith("wechat");

    await user.click(screen.getByRole("button", { name: "任务视图" }));
    expect(bridgeMocks.desktopShellSystemAction).toHaveBeenCalledWith("task_view");

    await user.click(screen.getByRole("button", { name: "显示桌面" }));
    expect(bridgeMocks.desktopShellSystemAction).toHaveBeenCalledWith("show_desktop");

    await user.click(screen.getByRole("button", { name: "快速设置" }));
    expect(bridgeMocks.desktopShellTogglePanel).toHaveBeenCalledWith("quick");

    await user.click(screen.getByRole("button", { name: "托盘面板" }));
    expect(bridgeMocks.desktopShellTogglePanel).toHaveBeenCalledWith("tray");

    await user.click(screen.getByRole("button", { name: "日历与通知" }));
    expect(bridgeMocks.desktopShellTogglePanel).toHaveBeenCalledWith("cal");

    await waitFor(() => expect(bridgeMocks.desktopShellApps).toHaveBeenCalled());
  });
});