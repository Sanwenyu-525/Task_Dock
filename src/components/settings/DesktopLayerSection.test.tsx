/**
 * @vitest-environment jsdom
 */
//! 桌面层设置区：退化形态显示「未挂载」，提供「打开桌面舱 / 关闭桌面层」入口，不伪造已挂载。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    desktopLayerStatus: vi.fn(),
    desktopLayerSetEnabled: vi.fn(),
    desktopLayerSetHidden: vi.fn(),
    desktopLayerSetTakeOverIcons: vi.fn(),
    desktopLayerOpenCabin: vi.fn(),
  };
});

vi.mock("../../lib/errorReport", () => ({ reportError: vi.fn() }));

import DesktopLayerSection from "./DesktopLayerSection";
import {
  desktopLayerOpenCabin,
  desktopLayerSetEnabled,
  desktopLayerSetHidden,
  desktopLayerSetTakeOverIcons,
  desktopLayerStatus,
  type DesktopLayerStatus,
} from "../../lib/bridge";
import { useSettingsStore } from "../../store/useSettingsStore";

const statusMock = vi.mocked(desktopLayerStatus);
const setEnabledMock = vi.mocked(desktopLayerSetEnabled);
const setHiddenMock = vi.mocked(desktopLayerSetHidden);
const setTakeOverMock = vi.mocked(desktopLayerSetTakeOverIcons);
const openCabinMock = vi.mocked(desktopLayerOpenCabin);

function makeStatus(overrides: Partial<DesktopLayerStatus> = {}): DesktopLayerStatus {
  return {
    supported: true,
    enabled: false,
    desired: false,
    hidden: false,
    desktop_foreground: false,
    watcher_active: false,
    work_area: [0, 0, 1920, 1040],
    scene: "daily",
    cabin_open: false,
    take_over_icons: false,
    icons_last_error: null,
    last_error: null,
    ...overrides,
  };
}

const loadMock = vi.fn(async () => {});

beforeEach(() => {
  statusMock.mockReset();
  setEnabledMock.mockReset();
  setHiddenMock.mockReset();
  setTakeOverMock.mockReset();
  openCabinMock.mockReset();
  loadMock.mockClear();
  useSettingsStore.setState({
    settings: { desktop_layer_enabled: false } as unknown as never,
    load: loadMock,
  });
});

afterEach(() => cleanup());

describe("DesktopLayerSection 退化形态", () => {
  it("desired=true 且未挂载时显示未挂载原因与桌面舱入口，并能打开桌面舱", async () => {
    const degraded = makeStatus({
      enabled: false,
      desired: true,
      last_error: "挂到桌面壁纸层失败：Progman window not found",
    });
    const opened = makeStatus({
      enabled: false,
      desired: true,
      cabin_open: true,
      last_error: degraded.last_error,
    });
    statusMock.mockResolvedValue(degraded);
    openCabinMock.mockResolvedValue(opened);
    const user = userEvent.setup();
    render(<DesktopLayerSection />);

    await waitFor(() =>
      expect(screen.getByTestId("desktop-layer-status").textContent).toContain("未挂载"),
    );
    expect(screen.getByTestId("desktop-layer-status").textContent).toContain("Progman");
    expect(screen.getByTestId("desktop-layer-degraded").textContent).toContain("桌面舱仍可使用");

    await user.click(screen.getByTestId("desktop-layer-open-cabin"));
    await waitFor(() => expect(openCabinMock).toHaveBeenCalledWith(false));
  });

  it("退化形态可关闭桌面层（清除期望值并销毁舱窗口）", async () => {
    statusMock.mockResolvedValue(
      makeStatus({ enabled: false, desired: true, last_error: "挂到桌面壁纸层失败：Progman window not found" }),
    );
    setEnabledMock.mockResolvedValue(makeStatus());
    const user = userEvent.setup();
    render(<DesktopLayerSection />);

    await user.click(await screen.findByTestId("desktop-layer-turn-off"));
    await waitFor(() => expect(setEnabledMock).toHaveBeenCalledWith(false));
    await waitFor(() => expect(loadMock).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId("desktop-layer-status").textContent).toContain("未启用"),
    );
    expect(screen.queryByTestId("desktop-layer-degraded")).toBeNull();
  });

  it("接管原生图标需要确认，确认后调用接管命令并展示已接管状态", async () => {
    const running = makeStatus({ enabled: true, desired: true });
    statusMock.mockResolvedValue(running);
    setTakeOverMock.mockResolvedValue({ ...running, take_over_icons: true });
    const user = userEvent.setup();
    render(<DesktopLayerSection />);

    const takeoverSwitch = await screen.findByRole("switch", { name: "接管原生桌面图标" });
    await user.click(takeoverSwitch);
    expect(screen.getByText("接管原生桌面图标？")).toBeTruthy();
    expect(setTakeOverMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "接管图标" }));
    await waitFor(() => expect(setTakeOverMock).toHaveBeenCalledWith(true));
    await waitFor(() =>
      expect(screen.getByTestId("desktop-layer-takeover-status").textContent).toContain("已接管"),
    );
  });

  it("桌面层未挂载时禁用图标接管开关并说明原因", async () => {
    statusMock.mockResolvedValue(makeStatus());
    render(<DesktopLayerSection />);
    const takeoverSwitch = await screen.findByRole("switch", { name: "接管原生桌面图标" });
    expect((takeoverSwitch as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("desktop-layer-takeover-need-layer").textContent).toContain("先启用");
  });
});

describe("DesktopLayerSection native icon recovery", () => {
  const recovery = makeStatus({ icons_last_error: "恢复读回失败", icons_recovery: { kind: "v2_pending" } });
  const fingerprint = "a".repeat(64);
  const legacyReady = makeStatus({ icons_last_error: "需要人工核对", icons_recovery: { kind: "legacy_ready", fingerprint } });

  it("offers verified retry even with desktop layer disabled and blocks duplicate actions", async () => {
    statusMock.mockResolvedValue(recovery);
    let resolve!: (value: DesktopLayerStatus) => void;
    setTakeOverMock.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const user = userEvent.setup();
    render(<DesktopLayerSection />);
    const retry = await screen.findByRole("button", { name: "重试恢复" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    expect(screen.queryByTestId("desktop-layer-takeover-need-layer")).toBeNull();
    expect(screen.queryByTestId("desktop-layer-takeover-pending")).toBeNull();
    expect(screen.getByRole("status").classList.contains("settings-error")).toBe(true);
    expect((screen.getByRole("switch", { name: "接管原生桌面图标" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(retry);
    expect(retry.disabled).toBe(true);
    await user.click(retry);
    expect(setTakeOverMock).toHaveBeenCalledTimes(1);
    expect(setTakeOverMock).toHaveBeenCalledWith(false);
    resolve(makeStatus());
    await waitFor(() => expect(screen.queryByRole("button", { name: "重试恢复" })).toBeNull());
    expect(screen.getByTestId("desktop-layer-takeover-status").textContent).toContain("未接管");
  });

  it("preserves pending recovery and no false success after failed retry", async () => {
    statusMock.mockResolvedValue(recovery);
    setTakeOverMock.mockRejectedValue(new Error("fixture restoration still unresolved"));
    const user = userEvent.setup();
    render(<DesktopLayerSection />);
    await user.click(await screen.findByRole("button", { name: "重试恢复" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "重试恢复" }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId("desktop-layer-takeover-status").textContent).toContain("恢复待核对");
    expect(statusMock).toHaveBeenCalledTimes(2);
    expect(setTakeOverMock).toHaveBeenCalledWith(false);
  });

  it("legacy blocked only checks again and cannot archive or takeover", async () => {
    const blocked = makeStatus({ enabled: true, icons_last_error: "旧进程未退出", icons_recovery: { kind: "legacy_blocked" } });
    statusMock.mockResolvedValueOnce(blocked).mockResolvedValue(legacyReady);
    setTakeOverMock.mockRejectedValue(new Error("manual check required"));
    const user = userEvent.setup();
    render(<DesktopLayerSection />);
    expect(await screen.findByRole("button", { name: "重新检查" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "我已核对" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "重新检查" }));
    expect(await screen.findByRole("button", { name: "我已核对" })).toBeTruthy();
    expect(setTakeOverMock).toHaveBeenCalledWith(false);
  });

  it("legacy archive requires explicit confirmation with the displayed exact fingerprint", async () => {
    statusMock.mockResolvedValue(legacyReady);
    setTakeOverMock.mockResolvedValue(makeStatus());
    const user = userEvent.setup();
    render(<DesktopLayerSection />);
    await user.click(await screen.findByRole("button", { name: "我已核对" }));
    expect(screen.getByText("归档旧版图标恢复记录？")).toBeTruthy();
    expect(setTakeOverMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(setTakeOverMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "我已核对" }));
    await user.click(screen.getByRole("button", { name: "确认归档" }));
    await waitFor(() => expect(setTakeOverMock).toHaveBeenCalledWith(false, fingerprint));
    expect(setTakeOverMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("button", { name: "我已核对" })).toBeNull());
    expect((screen.getByRole("switch", { name: "接管原生桌面图标" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
