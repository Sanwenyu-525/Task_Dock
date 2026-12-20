/**
 * @vitest-environment jsdom
 */
//! 胶囊 · 桌面面板行为测试：真实状态回读、启用前确认、恢复原生任务栏、Win 键开关、
//! 桌面层隐身/显示、降级与错误提示、跨窗设置变更刷新与打开完整设置。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const settingsChangedHandlers: Array<(payload: { keys: string[] }) => void> = [];
const layerHiddenHandlers: Array<(hidden: boolean) => void> = [];
const nativePreviewHandlers: Array<(payload: { active: boolean }) => void> = [];
const openWorkbenchMock = vi.fn();

vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...args: unknown[]) => openWorkbenchMock(...args),
  openWorkbenchHome: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    desktopShellStatus: vi.fn(),
    desktopShellSetEnabled: vi.fn(),
    desktopShellRestoreNative: vi.fn(),
    desktopLayerStatus: vi.fn(),
    desktopLayerSetEnabled: vi.fn(),
    desktopLayerSetHidden: vi.fn(),
    onSettingsChanged: vi.fn(async (cb: (payload: { keys: string[] }) => void) => {
      settingsChangedHandlers.push(cb);
      return () => {
        const index = settingsChangedHandlers.indexOf(cb);
        if (index >= 0) settingsChangedHandlers.splice(index, 1);
      };
    }),
    onDesktopLayerHidden: vi.fn(async (cb: (hidden: boolean) => void) => {
      layerHiddenHandlers.push(cb);
      return () => {
        const index = layerHiddenHandlers.indexOf(cb);
        if (index >= 0) layerHiddenHandlers.splice(index, 1);
      };
    }),
    onDesktopShellNativePreview: vi.fn(
      async (cb: (payload: { active: boolean }) => void) => {
        nativePreviewHandlers.push(cb);
        return () => {
          const index = nativePreviewHandlers.indexOf(cb);
          if (index >= 0) nativePreviewHandlers.splice(index, 1);
        };
      },
    ),
  };
});

vi.mock("../../lib/errorReport", () => ({
  reportError: vi.fn(),
}));

import DesktopLite from "./DesktopLite";
import {
  desktopLayerSetEnabled,
  desktopLayerSetHidden,
  desktopLayerStatus,
  desktopShellRestoreNative,
  desktopShellSetEnabled,
  desktopShellStatus,
  type DesktopLayerStatus,
  type DesktopShellStatus,
} from "../../lib/bridge";
import { useSettingsStore } from "../../store/useSettingsStore";

const shellStatusMock = vi.mocked(desktopShellStatus);
const shellSetEnabledMock = vi.mocked(desktopShellSetEnabled);
const shellRestoreMock = vi.mocked(desktopShellRestoreNative);
const layerStatusMock = vi.mocked(desktopLayerStatus);
const layerSetEnabledMock = vi.mocked(desktopLayerSetEnabled);
const layerSetHiddenMock = vi.mocked(desktopLayerSetHidden);

function makeShellStatus(overrides: Partial<DesktopShellStatus> = {}): DesktopShellStatus {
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

function makeLayerStatus(overrides: Partial<DesktopLayerStatus> = {}): DesktopLayerStatus {
  return {
    supported: true,
    enabled: false,
    desired: false,
    hidden: false,
    desktop_foreground: true,
    watcher_active: true,
    work_area: [0, 0, 2560, 1380],
    scene: "daily",
    cabin_open: false,
    take_over_icons: false,
    icons_last_error: null,
    last_error: null,
    ...overrides,
  };
}

const loadMock = vi.fn(async () => {});
const updateMock = vi.fn(async () => {});

beforeEach(() => {
  settingsChangedHandlers.length = 0;
  layerHiddenHandlers.length = 0;
  nativePreviewHandlers.length = 0;
  openWorkbenchMock.mockReset();
  openWorkbenchMock.mockResolvedValue({ ok: true, status: "succeeded", pending: false });
  shellStatusMock.mockReset();
  shellSetEnabledMock.mockReset();
  shellRestoreMock.mockReset();
  layerStatusMock.mockReset();
  layerSetEnabledMock.mockReset();
  layerSetHiddenMock.mockReset();
  loadMock.mockClear();
  updateMock.mockClear();
  useSettingsStore.setState({
    settings: {
      desktop_shell_enabled: false,
      desktop_shell_win_key: true,
      desktop_layer_enabled: false,
    } as unknown as never,
    load: loadMock,
    update: updateMock,
  });
});

afterEach(() => {
  cleanup();
});

describe("胶囊桌面面板", () => {
  it("回读真实状态：默认未启用、不伪造运行态，也不自动调用启停", async () => {
    shellStatusMock.mockResolvedValue(makeShellStatus());
    layerStatusMock.mockResolvedValue(makeLayerStatus());
    render(<DesktopLite />);

    const shellCard = screen.getByTestId("capsule-desktop-shell");
    const layerCard = screen.getByTestId("capsule-desktop-layer");
    await waitFor(() =>
      expect(within(shellCard).getByTestId("capsule-desktop-shell-state").textContent).toBe("未启用"),
    );
    await waitFor(() =>
      expect(within(layerCard).getByTestId("capsule-desktop-layer-state").textContent).toBe("未启用"),
    );
    expect(shellSetEnabledMock).not.toHaveBeenCalled();
    expect(layerSetEnabledMock).not.toHaveBeenCalled();
    // 未启用时不出现恢复 / 隐身动作
    expect(within(shellCard).queryByTestId("capsule-desktop-shell-restore")).toBeNull();
    expect(within(layerCard).queryByTestId("capsule-desktop-layer-hidden")).toBeNull();
  });

  it("启用桌面壳层先弹面板内确认：取消不调用，确认后调用并显示运行态", async () => {
    shellStatusMock.mockResolvedValue(makeShellStatus());
    layerStatusMock.mockResolvedValue(makeLayerStatus());
    shellSetEnabledMock.mockResolvedValueOnce(
      makeShellStatus({
        enabled: true,
        desired: true,
        appbar_registered: true,
        taskbar_hidden: true,
        hook_active: true,
      }),
    );
    const user = userEvent.setup();
    render(<DesktopLite />);

    await user.click(screen.getByRole("switch", { name: "启用桌面壳层" }));
    expect(screen.getByTestId("capsule-desktop-confirm").textContent).toContain("启用桌面壳层？");
    await user.click(screen.getByTestId("capsule-desktop-confirm-cancel"));
    expect(shellSetEnabledMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("capsule-desktop-confirm")).toBeNull();

    await user.click(screen.getByRole("switch", { name: "启用桌面壳层" }));
    await user.click(screen.getByTestId("capsule-desktop-confirm-ok"));
    await waitFor(() => expect(shellSetEnabledMock).toHaveBeenCalledWith(true));
    await waitFor(() => expect(loadMock).toHaveBeenCalled());
    const state = screen.getByTestId("capsule-desktop-shell-state");
    await waitFor(() => expect(state.textContent).toBe("运行中"));
    const meta = screen.getByTestId("capsule-desktop-shell-meta").textContent ?? "";
    expect(meta).toContain("80px");
    expect(meta).toContain("Win 键 / Ctrl+Esc 唤起已生效");
    expect(screen.getByTestId("capsule-desktop-shell-restore")).toBeTruthy();
  });

  it("关闭桌面壳层直接调用禁用（无确认框）", async () => {
    useSettingsStore.setState({
      settings: {
        desktop_shell_enabled: true,
        desktop_shell_win_key: true,
        desktop_layer_enabled: false,
      } as unknown as never,
    });
    shellStatusMock.mockResolvedValue(
      makeShellStatus({
        enabled: true,
        desired: true,
        appbar_registered: true,
        taskbar_hidden: true,
        hook_active: true,
      }),
    );
    layerStatusMock.mockResolvedValue(makeLayerStatus());
    shellSetEnabledMock.mockResolvedValue(makeShellStatus());
    const user = userEvent.setup();
    render(<DesktopLite />);
    await waitFor(() =>
      expect(screen.getByTestId("capsule-desktop-shell-state").textContent).toBe("运行中"),
    );
    await user.click(screen.getByRole("switch", { name: "启用桌面壳层" }));
    await waitFor(() => expect(shellSetEnabledMock).toHaveBeenCalledWith(false));
    expect(screen.queryByTestId("capsule-desktop-confirm")).toBeNull();
  });

  it("应急恢复原生任务栏与 Win 键唤起开关", async () => {
    useSettingsStore.setState({
      settings: {
        desktop_shell_enabled: true,
        desktop_shell_win_key: true,
        desktop_layer_enabled: false,
      } as unknown as never,
    });
    shellStatusMock.mockResolvedValue(
      makeShellStatus({
        enabled: true,
        desired: true,
        appbar_registered: true,
        taskbar_hidden: true,
        hook_active: true,
      }),
    );
    layerStatusMock.mockResolvedValue(makeLayerStatus());
    shellRestoreMock.mockResolvedValue(makeShellStatus());
    const user = userEvent.setup();
    render(<DesktopLite />);
    await waitFor(() => expect(shellStatusMock).toHaveBeenCalled());

    await user.click(screen.getByRole("switch", { name: "Win 键唤起开始菜单" }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith({ desktop_shell_win_key: false }));

    await user.click(screen.getByTestId("capsule-desktop-shell-restore"));
    await waitFor(() => expect(shellRestoreMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("capsule-desktop-shell-state").textContent).toBe("未启用"),
    );
  });

  it("桌面层启用确认后支持隐身与恢复显示", async () => {
    shellStatusMock.mockResolvedValue(makeShellStatus());
    layerStatusMock.mockResolvedValue(makeLayerStatus());
    layerSetEnabledMock.mockResolvedValueOnce(
      makeLayerStatus({ enabled: true, desired: true, desktop_foreground: true, watcher_active: true }),
    );
    layerSetHiddenMock
      .mockResolvedValueOnce(makeLayerStatus({ enabled: true, desired: true, hidden: true }))
      .mockResolvedValueOnce(makeLayerStatus({ enabled: true, desired: true, hidden: false }));
    const user = userEvent.setup();
    render(<DesktopLite />);

    await user.click(screen.getByRole("switch", { name: "启用桌面层" }));
    expect(screen.getByTestId("capsule-desktop-confirm").textContent).toContain("启用桌面层？");
    await user.click(screen.getByTestId("capsule-desktop-confirm-ok"));
    await waitFor(() => expect(layerSetEnabledMock).toHaveBeenCalledWith(true));
    const layerCard = screen.getByTestId("capsule-desktop-layer");
    await waitFor(() =>
      expect(within(layerCard).getByTestId("capsule-desktop-layer-state").textContent).toBe("运行中"),
    );
    expect(within(layerCard).getByTestId("capsule-desktop-layer-meta").textContent).toContain("已挂载");

    await user.click(within(layerCard).getByRole("button", { name: "隐身桌面层" }));
    await waitFor(() => expect(layerSetHiddenMock).toHaveBeenCalledWith(true));
    await waitFor(() =>
      expect(within(layerCard).getByTestId("capsule-desktop-layer-state").textContent).toBe("已隐身"),
    );
    await user.click(within(layerCard).getByRole("button", { name: "显示桌面层" }));
    await waitFor(() => expect(layerSetHiddenMock).toHaveBeenCalledWith(false));
    await waitFor(() =>
      expect(within(layerCard).getByTestId("capsule-desktop-layer-state").textContent).toBe("运行中"),
    );
  });

  it("失败与降级如实提示：上次错误、异常恢复、未挂载原因与不支持平台", async () => {
    useSettingsStore.setState({
      settings: {
        desktop_shell_enabled: false,
        desktop_shell_win_key: true,
        desktop_layer_enabled: true,
      } as unknown as never,
    });
    shellStatusMock.mockResolvedValue(
      makeShellStatus({
        desired: true,
        crash_recovered: true,
        last_error: "安装键盘钩子失败",
      }),
    );
    layerStatusMock.mockResolvedValue(
      makeLayerStatus({
        desired: true,
        enabled: false,
        last_error: "挂到桌面壁纸层失败：Progman window not found",
      }),
    );
    render(<DesktopLite />);

    await waitFor(() =>
      expect(screen.getByTestId("capsule-desktop-shell-error").textContent).toContain("安装键盘钩子失败"),
    );
    expect(screen.getByTestId("capsule-desktop-shell-recovered").textContent).toContain("异常退出");
    expect(screen.getByTestId("capsule-desktop-shell-restore")).toBeTruthy();
    expect(screen.getByTestId("capsule-desktop-layer-state").textContent).toBe("未挂载");
    expect(screen.getByTestId("capsule-desktop-layer-degraded").textContent).toContain("Progman window not found");
    expect((screen.getByRole("switch", { name: "启用桌面层" }) as HTMLInputElement).checked).toBe(false);
  });

  it("非 Windows：显示不支持并禁用两个开关", async () => {
    shellStatusMock.mockResolvedValue(makeShellStatus({ supported: false }));
    layerStatusMock.mockResolvedValue(makeLayerStatus({ supported: false }));
    render(<DesktopLite />);
    await waitFor(() =>
      expect(screen.getByTestId("capsule-desktop-shell-state").textContent).toBe("不支持"),
    );
    expect(screen.getByText("桌面壳层仅支持 Windows 10/11")).toBeTruthy();
    expect(screen.getByText("桌面层仅支持 Windows")).toBeTruthy();
    expect((screen.getByRole("switch", { name: "启用桌面壳层" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("switch", { name: "启用桌面层" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("跨入口设置变更与桌面层/预览事件都会同步回读后的真实状态", async () => {
    shellStatusMock.mockResolvedValueOnce(makeShellStatus());
    shellStatusMock.mockResolvedValueOnce(makeShellStatus({ enabled: true, desired: true, hook_active: true }));
    layerStatusMock.mockResolvedValueOnce(makeLayerStatus());
    render(<DesktopLite />);
    await waitFor(() => expect(settingsChangedHandlers.length).toBeGreaterThan(0));

    settingsChangedHandlers.forEach((cb) => cb({ keys: ["desktop_shell_enabled"] }));
    await waitFor(() =>
      expect(screen.getByTestId("capsule-desktop-shell-state").textContent).toBe("运行中"),
    );

    nativePreviewHandlers.forEach((cb) => cb({ active: true }));
    await waitFor(() =>
      expect(screen.getByTestId("capsule-desktop-shell-preview").textContent).toContain("预览原生任务栏"),
    );

    // 桌面层窗口隐身/恢复事件直接同步 hidden，不额外依赖重新挂载
    layerHiddenHandlers.forEach((cb) => {
      cb(true);
    });
    // 未启用态收到 hidden 事件不会伪造「已隐身」：状态仍为未启用
    expect(screen.getByTestId("capsule-desktop-layer-state").textContent).toBe("未启用");
  });

  it("底栏入口打开工作台设置并定位「窗口与快捷键」", async () => {
    shellStatusMock.mockResolvedValue(makeShellStatus());
    layerStatusMock.mockResolvedValue(makeLayerStatus());
    const user = userEvent.setup();
    render(<DesktopLite />);
    await user.click(screen.getByRole("button", { name: "窗口与快捷键" }));
    await waitFor(() =>
      expect(openWorkbenchMock).toHaveBeenCalledWith({ tab: "settings", projectId: null }),
    );
  });
});