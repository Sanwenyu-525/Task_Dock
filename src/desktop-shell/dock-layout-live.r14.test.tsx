/** @vitest-environment jsdom */
// R14: test actual Dock/DockPop, with a simulated native viewport and a read-only status budget.
// Geometry here is supplied by the fixture; it does not prove Windows native layout.
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopShellApp, DesktopShellApps } from "../lib/bridge";

const m = vi.hoisted(() => ({
  data: null as DesktopShellApps | null,
  budgetChanged: null as ((reason: string | undefined) => void) | null,
  status: vi.fn(), metrics: vi.fn(async () => true),
  refresh: vi.fn(async () => {}),
  popSpec: null as ((spec: unknown) => void) | null,
  popDismiss: null as (() => void) | null,
  launch: vi.fn(async () => ({ success: true })),
}));

vi.mock("../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/bridge")>(),
  desktopShellStatus: m.status,
  onDesktopShellStatusChanged: vi.fn(async (fn: (reason: string | undefined) => void) => { m.budgetChanged = fn; return () => {}; }),
  desktopShellSetDockMetrics: m.metrics,
  desktopShellAutoHideGet: vi.fn(async () => false),
  desktopLayerStatus: vi.fn(async () => ({ cabin_open: false })),
  shelfStats: vi.fn(async () => ({ total: 0 })),
  desktopShellBackdrop: vi.fn(async () => null),
  onDesktopShellMenuVisibility: vi.fn(async () => () => {}),
  onDesktopLayerCabin: vi.fn(async () => () => {}),
  onDesktopShellDockPopHover: vi.fn(async () => () => {}),
  onDesktopShellDockPopDismiss: vi.fn(async (fn: () => void) => { m.popDismiss = fn; return () => {}; }),
  onDesktopShellDockPopSpec: vi.fn(async (fn: (spec: unknown) => void) => { m.popSpec = fn; return () => {}; }),
  emitDesktopShellDockPopSpec: vi.fn(async (spec: unknown) => { queueMicrotask(() => m.popSpec?.(spec)); }),
  emitDesktopShellDockPopDismiss: vi.fn(async () => { queueMicrotask(() => m.popDismiss?.()); }),
  emitDesktopShellDockPopHover: vi.fn(async () => {}),
  desktopShellSetDockPopInteractive: vi.fn(async () => true),
  desktopShellLaunch: m.launch,
}));
vi.mock("./useShellData", () => ({
  useShellData: () => ({ data: m.data, loading: false, error: null, refresh: m.refresh }),
}));
vi.mock("./usePinnedOrder", () => ({
  usePinnedOrder: () => ({
    order: null, enabled: true, scope: "fixture", failed: false, readFailed: false,
    dismissError: vi.fn(), submit: vi.fn(),
  }),
}));
vi.mock("./pinOrderHints", () => ({ pinOrderHint: () => null }));
vi.mock("./useShellTheme", () => ({ useShellTheme: () => {} }));
vi.mock("./useShellAppearance", () => ({
  useShellAppearance: () => ({ radius: 20, clarity: 82, blur: 38, wave_enabled: false, wave_gain: 46, dock_position: "center" }),
}));
vi.mock("./ShellAppIcon", () => ({ default: () => <span className="ds-icon" aria-hidden="true" /> }));

import Dock from "./Dock";
import DockPop from "./DockPop";

function app(id: string, pinned: boolean): DesktopShellApp {
  return {
    target_id: id, display_name: id,
    category: pinned ? "工具" : "运行中", favorite: pinned,
    search_keys: [], last_used_at: null, use_count: 1,
    running: !pinned, is_foreground: false, is_pinned: pinned,
  };
}
function data(pinned: number, running = 0): DesktopShellApps {
  const pins = Array.from({ length: pinned }, (_, i) => app(`pin${i+1}`, true));
  const runs = Array.from({ length: running }, (_, i) => app(`run${i+1}`, false));
  const dock = [...pins, ...runs];
  return { dock, pinned: pins, recent: [], all: dock, total_apps: dock.length };
}
function setViewport(width: number, height = 88) {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
}
function ids(container: HTMLElement, selector = ".ds-dock-apps [data-dock-id]") {
  return [...container.querySelectorAll(selector)].map((node) => node.getAttribute("data-dock-id"));
}
function box(width: number, height: number) {
  return new DOMRect(0, 0, width, height);
}

beforeEach(() => {
  m.metrics.mockReset().mockResolvedValue(true);
  m.status.mockReset().mockResolvedValue({ dock_width_budget_css: 800 });
  m.launch.mockClear();
  m.popSpec = null; m.popDismiss = null; m.budgetChanged = null;
  m.data = data(15);
  setViewport(1400);
  // Control measured boxes to exercise REAL Dock layout code, not the OS or Chromium CSS engine.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    if (this.matches(".ds-dock-stage, .ds-dock-pill")) return box(600,56);
    if (this.matches(".ds-dock-more-btn")) return box(34,46);
    if (this.matches(".ds-dock-btn")) return box(46,46);
    if (this.matches(".ds-start")) return box(42,42);
    if (this.matches(".ds-cabin-btn")) return box(40,44);
    if (this.matches(".ds-island-btn")) return box(44,44);
    if (this.matches(".ds-divider")) return box(1,24);
    if (this.matches(".ds-dockpop-stage")) return box(600,400);
    if (this.matches(".ds-dock-overflow")) return box(244,240);
    return box(0,0);
  });
  // Real values normally come from the installed stylesheet, which jsdom doesn't lay out.
  const sheet = document.createElement("style");
  sheet.id = "r14-dock-geometry-fixture";
  sheet.textContent = ".ds-dock-window{padding:24px 24px 8px}.ds-dock-pill{padding:5px 8px;gap:3px}.ds-dock-apps{gap:3px}.ds-start{margin:0 2px 0 1px}.ds-divider{margin:0 4px}";
  document.head.appendChild(sheet);
});
afterEach(() => {
  cleanup();
  document.getElementById("r14-dock-geometry-fixture")?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("R14 real Dock layout and pinned capacity", () => {
  it("first visible frame cannot be cut by the native window's transparent paddings", async () => {
    m.status.mockResolvedValue({}); // old native: isolate frame logic from capacity
    setViewport(608);
    const { container } = render(<Dock/>);
    const stage = container.querySelector<HTMLElement>(".ds-dock-stage")!;
    await waitFor(() => expect(m.metrics).toHaveBeenCalledWith(600,56));
    expect(stage.style.visibility).toBe("hidden");
    setViewport(648);
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(stage.style.visibility).not.toBe("hidden"));
  });

  it("uses a verified 800 DIP budget: shows ten slots plus overflow, not a fixed cap of eight", async () => {
    const { container, getByRole } = render(<Dock/>);
    await waitFor(() => expect(ids(container).length).toBe(10));
    expect(ids(container)).toEqual(Array.from({ length: 10 }, (_, i) => `pin${i+1}`));
    expect(getByRole("button", { name: "更多固定应用（5 个）" })).toBeTruthy();
  });

  it("does not reserve the overflow button when eleven entries fit the verified lens width", async () => {
    m.data = data(11);
    const { container, queryByRole } = render(<Dock/>);
    await waitFor(() => expect(ids(container).length).toBe(11));
    expect(queryByRole("button", { name: /更多固定应用/ })).toBeNull();
  });

  it("running apps consume slots first and overflow entries remain available under distinct semantics", async () => {
    m.data = data(15, 3);
    m.status.mockResolvedValue({ dock_width_budget_css: 322 });
    const { container, getByRole } = render(<><Dock/><DockPop/></>);
    await waitFor(() => expect(ids(container)).toEqual(["run1"]));
    await act(async () => { fireEvent.click(getByRole("button", { name: "更多应用（17 个）" })); });
    const popup = await waitFor(() => getByRole("dialog", { name: "更多应用" }));
    expect(within(popup).getByText("更多运行应用")).toBeTruthy();
    expect(within(popup).getByText("更多固定应用")).toBeTruthy();
    const expected = [...Array.from({ length: 15 }, (_, i) => `pin${i+1}`), "run2","run3"];
    expect(ids(popup, "[data-dock-id]")).toEqual(expected);
    await act(async () => { fireEvent.click(within(popup).getByRole("button", { name: "run2" })); });
    expect(m.launch).toHaveBeenCalledWith("run2", undefined, { running:true, windows:[] });
  });

  it("older backend without the budget field retains the legacy eight-pin fallback", async () => {
    m.status.mockResolvedValue({});
    const { container, getByRole } = render(<Dock/>);
    await waitFor(() => expect(ids(container).length).toBe(8));
    expect(getByRole("button", { name: "更多固定应用（7 个）" })).toBeTruthy();
  });

  it("native budget invalidation discards an older in-flight wider read and re-reads only once", async () => {
    m.status.mockResolvedValue({ dock_width_budget_css: 596 });
    const { container } = render(<Dock/>);
    await waitFor(() => expect(ids(container).length).toBe(6));
    await act(async () => {});
    let finish!: (value: unknown) => void;
    const stale = new Promise((resolve) => { finish = resolve; });
    m.status.mockImplementationOnce(() => stale);
    await act(async () => { m.budgetChanged?.("dock-width-budget"); });
    const reads = m.status.mock.calls.length;
    m.status.mockResolvedValue({ dock_width_budget_css: 322 });
    await act(async () => {
      m.budgetChanged?.("dock-width-budget");
      m.budgetChanged?.("dock-width-budget");
    });
    expect(m.status.mock.calls.length).toBe(reads);
    await act(async () => { finish({ dock_width_budget_css: 800 }); });
    await waitFor(() => expect(ids(container).length).toBe(1));
    expect(m.status.mock.calls.length).toBe(reads+1);
    expect(container.querySelector(".ds-dock-pill")?.getAttribute("data-budget-state")).toBe("confirmed");
  });

  it("an explicit zero budget remains compact-required with every app and core control accessible", async () => {
    m.data = data(4, 2);
    m.status.mockResolvedValue({ dock_width_budget_css: 0 });
    const { container, getByRole } = render(<><Dock/><DockPop/></>);
    await waitFor(() => expect(container.querySelector(".ds-dock-pill")?.getAttribute("data-capacity-mode")).toBe("compact-required"));
    expect(ids(container)).toEqual([]);
    expect(getByRole("button", { name: "开始菜单" })).toBeTruthy();
    expect(getByRole("button", { name: "任务视图" })).toBeTruthy();
    expect(getByRole("button", { name: "打开桌面舱" })).toBeTruthy();
    await act(async () => fireEvent.click(getByRole("button", { name: "更多应用（6 个）" })));
    const popup = await waitFor(() => getByRole("dialog", { name: "更多应用" }));
    expect(ids(popup, "[data-dock-id]")).toEqual(["pin1","pin2","pin3","pin4","run1","run2"]);
  });

  it("a later null budget cannot promote a previously constrained capacity back to the old default", async () => {
    m.status.mockResolvedValue({ dock_width_budget_css: 596 });
    const { container } = render(<Dock/>);
    await waitFor(() => expect(ids(container).length).toBe(6));
    m.status.mockResolvedValue({ dock_width_budget_css: null });
    fireEvent(window,new Event("resize"));
    await waitFor(() => expect(m.status.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(ids(container).length).toBeLessThanOrEqual(6);
  });
});
