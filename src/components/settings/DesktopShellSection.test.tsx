/**
 * @vitest-environment jsdom
 */
//! 桌面壳层设置区：确认框才启用、取消不调用、禁用直接调用、状态渲染、错误展示、恢复按钮。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const settingsChangedHandlers: Array<
  (payload: { keys: string[]; origin?: string; revision?: number }) => void
> = [];

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    desktopShellStatus: vi.fn(),
    desktopShellSetEnabled: vi.fn(),
    desktopShellRestoreNative: vi.fn(),
    desktopShellIntegrationsStatus: vi.fn(),
    desktopShellRequestPermission: vi.fn(),
    desktopShellWeatherSettings: vi.fn(),
    desktopShellSetWeatherCity: vi.fn(),
    desktopShellAutoHideGet: vi.fn(async () => false),
    desktopShellSetAutoHide: vi.fn(async () => true),
    onDesktopShellIntegrationsChanged: vi.fn(async () => () => {}),
    onDesktopShellAppearance: vi.fn(async () => () => {}),
    onSettingsChanged: vi.fn(async (cb: (payload: { keys: string[] }) => void) => {
      settingsChangedHandlers.push(cb);
      return () => {
        const index = settingsChangedHandlers.indexOf(cb);
        if (index >= 0) settingsChangedHandlers.splice(index, 1);
      };
    }),
  };
});

vi.mock("../../lib/errorReport", () => ({
  reportError: vi.fn(),
}));

// 外观子区块直接从 bridge/desktopShell 引入，独立 mock 避免落到真实 Tauri 事件监听。
vi.mock("../../lib/bridge/desktopShell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge/desktopShell")>();
  return {
    ...actual,
    desktopShellAppearanceGet: vi.fn(async () => ({
      version: 1,
      clarity: 82,
      blur: 38,
      radius: 20,
      wave_enabled: true,
      wave_gain: 46,
      dock_position: "center",
    })),
    desktopShellSetAppearance: vi.fn(async (next: unknown) => next),
    onDesktopShellAppearance: vi.fn(async () => () => {}),
  };
});

import DesktopShellSection from "./DesktopShellSection";
import {
  desktopShellAutoHideGet,
  desktopShellIntegrationsStatus,
  desktopShellRestoreNative,
  desktopShellSetAutoHide,
  desktopShellSetEnabled,
  desktopShellStatus,
  desktopShellWeatherSettings,
  type DesktopShellStatus,
} from "../../lib/bridge";
import { useSettingsStore } from "../../store/useSettingsStore";

const statusMock = vi.mocked(desktopShellStatus);
const setEnabledMock = vi.mocked(desktopShellSetEnabled);
const restoreMock = vi.mocked(desktopShellRestoreNative);
const integrationsMock = vi.mocked(desktopShellIntegrationsStatus);
const weatherSettingsMock = vi.mocked(desktopShellWeatherSettings);
const autoHideGetMock = vi.mocked(desktopShellAutoHideGet);
const setAutoHideMock = vi.mocked(desktopShellSetAutoHide);

function makeStatus(overrides: Partial<DesktopShellStatus> = {}): DesktopShellStatus {
  return {
    supported: true,
    enabled: false,
    desired: false,
    appbar_registered: false,
    taskbar_hidden: false,
    reserved_height_px: 80,
    hook_active: false,
    menu_open: false,
    active_panel: null,
    win_key_enabled: true,
    last_error: null,
    crash_recovered: false,
    native_preview: false,
    ...overrides,
  };
}

const loadMock = vi.fn(async () => {});
const updateMock = vi.fn(async () => {});

beforeEach(() => {
  settingsChangedHandlers.length = 0;
  statusMock.mockReset();
  setEnabledMock.mockReset();
  restoreMock.mockReset();
  integrationsMock.mockReset();
  integrationsMock.mockResolvedValue({
    packaged: false,
    package_name: null,
    notifications: "unavailable",
    calendar: "unavailable",
    location: "unavailable",
    radios: "unavailable",
  });
  weatherSettingsMock.mockReset();
  weatherSettingsMock.mockResolvedValue({
    city: null,
    location_status: "unavailable",
    packaged: false,
  });
  autoHideGetMock.mockReset();
  autoHideGetMock.mockResolvedValue(false);
  setAutoHideMock.mockReset();
  setAutoHideMock.mockResolvedValue(true);
  loadMock.mockClear();
  updateMock.mockClear();
  useSettingsStore.setState({
    settings: {
      desktop_shell_enabled: false,
      desktop_shell_win_key: true,
    } as unknown as never,
    load: loadMock,
    update: updateMock,
  });
});

afterEach(() => {
  cleanup();
});

describe("DesktopShellSection", () => {
  it("关闭状态展示「未启用」，不显示恢复按钮，也不渲染空的「应急恢复」行", async () => {
    statusMock.mockResolvedValue(makeStatus());
    render(<DesktopShellSection />);
    await waitFor(() => expect(screen.getByTestId("desktop-shell-status").textContent).toContain("未启用"));
    expect(screen.queryByTestId("desktop-shell-restore")).toBeNull();
    expect(screen.queryByText("应急恢复")).toBeNull();
  });

  it("点击开关先弹确认框，取消不调用启用", async () => {
    statusMock.mockResolvedValue(makeStatus());
    const user = userEvent.setup();
    render(<DesktopShellSection />);
    await user.click(screen.getByRole("switch", { name: "启用桌面壳层" }));
    expect(await screen.findByText("启用桌面壳层？")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(setEnabledMock).not.toHaveBeenCalled();
  });

  it("确认后调用 desktopShellSetEnabled(true) 并刷新设置", async () => {
    statusMock.mockResolvedValueOnce(makeStatus());
    setEnabledMock.mockResolvedValueOnce(
      makeStatus({ enabled: true, desired: true, appbar_registered: true, taskbar_hidden: true, hook_active: true }),
    );
    statusMock.mockResolvedValue(
      makeStatus({ enabled: true, desired: true, appbar_registered: true, taskbar_hidden: true, hook_active: true }),
    );
    const user = userEvent.setup();
    render(<DesktopShellSection />);
    await user.click(screen.getByRole("switch", { name: "启用桌面壳层" }));
    await user.click(await screen.findByRole("button", { name: "启用" }));
    await waitFor(() => expect(setEnabledMock).toHaveBeenCalledWith(true));
    await waitFor(() => expect(loadMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("desktop-shell-status").textContent).toContain("80px"));
  });

  it("关闭开关直接调用禁用（无确认框）", async () => {
    useSettingsStore.setState({
      settings: { desktop_shell_enabled: true, desktop_shell_win_key: true } as unknown as never,
    });
    statusMock.mockResolvedValue(
      makeStatus({ enabled: true, desired: true, appbar_registered: true, taskbar_hidden: true, hook_active: true }),
    );
    setEnabledMock.mockResolvedValue(makeStatus());
    const user = userEvent.setup();
    render(<DesktopShellSection />);
    await waitFor(() => expect(screen.getByTestId("desktop-shell-status").textContent).toContain("运行中"));
    await user.click(screen.getByRole("switch", { name: "启用桌面壳层" }));
    await waitFor(() => expect(setEnabledMock).toHaveBeenCalledWith(false));
    expect(screen.queryByText("启用桌面壳层？")).toBeNull();
  });

  it("展示上次错误与异常恢复提示", async () => {
    statusMock.mockResolvedValue(
      makeStatus({ last_error: "安装键盘钩子失败", crash_recovered: true, desired: true }),
    );
    render(<DesktopShellSection />);
    await waitFor(() => expect(screen.getByTestId("desktop-shell-error").textContent).toContain("安装键盘钩子失败"));
    expect(screen.getByTestId("desktop-shell-recovered")).toBeTruthy();
    expect(screen.getByTestId("desktop-shell-restore")).toBeTruthy();
  });

  it("点击恢复按钮调用 desktopShellRestoreNative", async () => {
    useSettingsStore.setState({
      settings: { desktop_shell_enabled: true, desktop_shell_win_key: true } as unknown as never,
    });
    statusMock.mockResolvedValue(makeStatus({ enabled: true, desired: true, hook_active: false }));
    restoreMock.mockResolvedValue(makeStatus());
    const user = userEvent.setup();
    render(<DesktopShellSection />);
    const restoreButton = await screen.findByTestId("desktop-shell-restore");
    expect(screen.getByText("应急恢复")).toBeTruthy();
    await user.click(restoreButton);
    await waitFor(() => expect(restoreMock).toHaveBeenCalledTimes(1));
  });

  it("收到 settings-changed（如 Dock 切回原生任务栏）后重新拉取状态", async () => {
    useSettingsStore.setState({
      settings: { desktop_shell_enabled: true, desktop_shell_win_key: true } as unknown as never,
    });
    statusMock.mockResolvedValueOnce(makeStatus({ enabled: true, desired: true, hook_active: true }));
    statusMock.mockResolvedValueOnce(makeStatus({ enabled: false, desired: false }));
    render(<DesktopShellSection />);
    await waitFor(() => expect(screen.getByTestId("desktop-shell-status").textContent).toContain("运行中"));
    await waitFor(() => expect(settingsChangedHandlers.length).toBeGreaterThan(0));
    settingsChangedHandlers.forEach((cb) => cb({ keys: ["desktop_shell_enabled"] }));
    await waitFor(() => expect(screen.getByTestId("desktop-shell-status").textContent).toContain("未启用"));
    expect(statusMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("非 Windows 显示不支持并禁用开关", async () => {
    statusMock.mockResolvedValue(makeStatus({ supported: false }));
    render(<DesktopShellSection />);
    await waitFor(() => expect(screen.getByTestId("desktop-shell-unsupported")).toBeTruthy());
    expect((screen.getByRole("switch", { name: "启用桌面壳层" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("自动隐藏开关回读状态，切换调用设置命令", async () => {
    statusMock.mockResolvedValue(makeStatus({ enabled: true, auto_hide_enabled: true }));
    const user = userEvent.setup();
    render(<DesktopShellSection />);
    const autoHideSwitch = await screen.findByRole("switch", { name: "自动隐藏任务栏" });
    expect((autoHideSwitch as HTMLInputElement).checked).toBe(true);
    await user.click(autoHideSwitch);
    await waitFor(() => expect(setAutoHideMock).toHaveBeenCalledWith(false));
  });
});