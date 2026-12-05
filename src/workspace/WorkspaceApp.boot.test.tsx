/**
 * @vitest-environment jsdom
 */
//! 工作台窗口启动占位交接（WorkspaceApp）：
//! 此层只记录设置成功阶段，不提前移除静态占位；完整交接归 WorkbenchShell，
//! 由它等待路由与项目恢复，或交给已有 React 恢复卡。

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../workbench/WorkbenchShell", () => ({
  default: () => <div data-testid="workbench-shell" />,
}));

vi.mock("../boot/bootProtocol", async () => {
  const actual = await vi.importActual<typeof import("../boot/bootProtocol")>(
    "../boot/bootProtocol",
  );
  return { ...actual, bootStage: vi.fn(), bootReady: vi.fn() };
});

import { bootReady, bootStage } from "../boot/bootProtocol";
import { useSettingsStore } from "../store/useSettingsStore";
import WorkspaceApp from "./WorkspaceApp";

describe("WorkspaceApp 启动占位交接", () => {
  beforeEach(() => {
    useSettingsStore.setState({ settings: null, loadError: null });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    useSettingsStore.setState({ settings: null, loadError: null });
  });

  it("设置尚未落定时不移除启动占位", () => {
    render(<WorkspaceApp />);
    expect(bootReady).not.toHaveBeenCalled();
  });

  it("设置读取成功后记录 settings 阶段，继续等待外壳恢复", () => {
    render(<WorkspaceApp />);
    act(() => {
      useSettingsStore.setState({ settings: { theme: "dark" } as never });
    });
    expect(bootReady).not.toHaveBeenCalled();
    expect(bootStage).toHaveBeenCalledWith("settings");
  });

  it("设置读取失败不记录成功阶段，恢复卡交接归外壳", () => {
    render(<WorkspaceApp />);
    act(() => {
      useSettingsStore.setState({ loadError: "读取设置失败" });
    });
    expect(bootReady).not.toHaveBeenCalled();
    expect(bootStage).not.toHaveBeenCalled();
  });

  it("保留旧设置快照但读取失败时不记录 settings 成功阶段", () => {
    useSettingsStore.setState({
      settings: { theme: "dark" } as never,
      loadError: "读取设置失败",
    });
    render(<WorkspaceApp />);
    expect(bootStage).not.toHaveBeenCalled();
    expect(bootReady).not.toHaveBeenCalled();
  });
});
