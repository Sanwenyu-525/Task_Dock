/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  metrics: vi.fn(async () => true),
  wire: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("../lib/bridge", async original => ({
  ...await original<typeof import("../lib/bridge")>(),
  desktopShellSetIslandMetrics: fixture.metrics,
}));
vi.mock("../hooks/useLocale", () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock("./useShellMetrics", () => ({
  useShellMetrics: () => ({ metrics: null, refresh: async () => null }),
  useShellBackdrop: () => null,
}));
vi.mock("./useActivePanel", () => ({ useActivePanel: () => null }));
vi.mock("./useShellTheme", () => ({ useShellTheme: () => {} }));
vi.mock("./useGlassSpotlight", () => ({ useGlassSpotlight: () => {} }));
vi.mock("./IslandGlass", () => ({ IslandGlass: () => null }));
vi.mock("../lib/errors", async original => ({
  ...await original<typeof import("../lib/errors")>(),
  invokeCommand: fixture.wire,
}));
vi.mock("@tauri-apps/api/event", async original => ({
  ...await original<typeof import("@tauri-apps/api/event")>(),
  listen: fixture.listen,
}));
import TrayIsland from "./TrayIsland";
import { TIP_DELAY_MS } from "./useIslandTooltip";

beforeEach(() => {
  vi.useFakeTimers();
  fixture.metrics.mockClear(); fixture.wire.mockReset(); fixture.listen.mockReset();
  fixture.listen.mockResolvedValue(() => {});
  fixture.wire.mockResolvedValue({ epoch: 1, seq: 0, active: true, spec: null });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    let width = 32, height = 32, left = 20, top = 64;
    if (this.classList.contains("ds-tray")) { width = 432; height = 56; left = 0; top = 44; }
    if (this.classList.contains("ds-tray-stage")) { width = 432; height = 56; left = 0; top = 44; }
    if (this.classList.contains("ds-island-tip")) { width = 150; height = 24; left = 0; top = 0; }
    if (this.classList.contains("ds-shell-ctx")) { width = 180; height = 120; left = 0; top = 0; }
    return { x: left, y: top, left, top, width, height, right: left+width, bottom: top+height, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

async function openTray() {
  await act(async () => { render(<TrayIsland />); await Promise.resolve(); });
  expect(fixture.metrics).toHaveBeenCalledWith(432, 56);
  fixture.metrics.mockClear(); fixture.wire.mockClear();
}

it("实际托盘悬停提示不会再改变透明主窗口尺寸，离开清除独立提示", async () => {
  await openTray();
  const trigger = screen.getByRole("button", { name: "托盘面板" });
  act(() => { trigger.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })); });
  await act(async () => { vi.advanceTimersByTime(TIP_DELAY_MS); await Promise.resolve(); });
  // This is the old real bug: the original TrayIsland computes extraH on
  // hovering and sends a larger native island frame. No new helper is needed
  // to fail this business assertion on the old implementation.
  expect(fixture.metrics).not.toHaveBeenCalled();
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(fixture.wire).toHaveBeenCalledWith("desktop_shell_tray_tooltip", {
    request: { action: "sourceUpdate", epoch: 1, seq: expect.any(Number),
      spec: { text: "显示托盘面板", anchorRight: 396, above: 46 } },
  });
  act(() => { trigger.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body })); });
  expect(fixture.metrics).not.toHaveBeenCalled();
  expect(fixture.wire).toHaveBeenLastCalledWith("desktop_shell_tray_tooltip", {
    request: { action: "sourceUpdate", epoch: 1, seq: expect.any(Number), spec: null },
  });
});

it("原交互右键菜单仍能拓展托盘舞台，关闭后恢复原尺寸（正控）", async () => {
  await openTray();
  fireEvent.contextMenu(screen.getByRole("button", { name: "托盘面板" }));
  await act(async () => { await Promise.resolve(); });
  expect(fixture.metrics).toHaveBeenCalledWith(432, 188);
  fireEvent.keyDown(window, { key: "Escape" });
  await act(async () => { await Promise.resolve(); });
  expect(fixture.metrics).toHaveBeenLastCalledWith(432, 56);
});
