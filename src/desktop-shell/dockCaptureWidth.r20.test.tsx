/** @vitest-environment jsdom */
// R20: actual Dock + budget + backdrop loading; controlled native/image fixtures only.
// Geometry here is supplied by the fixture; it does not prove Windows native layout.
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopShellApp, DesktopShellApps } from "../lib/bridge";

const m = vi.hoisted(() => ({
  data: null as DesktopShellApps | null,
  budgetChanged: null as ((reason: string | undefined) => void) | null,
  status: vi.fn(), metrics: vi.fn(async () => true), backdrop: vi.fn(),
  images: new Map<string, {width: number; height: number}>(), position: "center" as "center" | "left" | "right",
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
  desktopShellBackdrop: m.backdrop,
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
  useShellAppearance: () => ({ radius: 20, clarity: 82, blur: 38, wave_enabled: false, wave_gain: 46, dock_position: m.position }),
}));
vi.mock("./ShellAppIcon", () => ({ default: () => <span className="ds-icon" aria-hidden="true" /> }));

import Dock from "./Dock";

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

class FixtureImage {
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(url: string) {
    queueMicrotask(() => {
      const image = m.images.get(url);
      if (!image) { this.onerror?.(); return; }
      this.naturalWidth = image.width; this.naturalHeight = image.height;
      this.onload?.();
    });
  }
}
function sample(width: number, height: number, name = "wide") {
  const url = `data:image/png;base64,${name}`;
  m.images.set(url, {width,height});
  m.backdrop.mockResolvedValue(url);
  return url;
}
const refraction = (container: HTMLElement) => container.querySelector<HTMLElement>(".ds-island-refract-bg--dock");

beforeEach(() => {
  m.backdrop.mockReset().mockResolvedValue(null);
  m.images.clear(); m.position = "center";
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("Image", FixtureImage);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: () => {}, getImageData: () => ({data: new Uint8ClampedArray(24*12*4).fill(180)}),
    createImageData: (width: number, height: number) => ({data: new Uint8ClampedArray(width*height*4), width,height}),
    putImageData: () => {},
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,lens-map");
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
  sheet.textContent = ".ds-dock-window{padding:24px 24px 8px}.ds-dock-pill{padding:5px 8px;gap:3px}.ds-dock-apps{gap:3px}.ds-start{margin:0 2px 0 1px}.ds-divider{margin:0 4px}.ds-island-refract-bg--dock{width:800px;height:56px}";
  document.head.appendChild(sheet);
});
afterEach(() => {
  cleanup();
  document.getElementById("r14-dock-geometry-fixture")?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("R20 actual Dock capture capacity and no-stretch contract", () => {
  it("center at 2048 with real native 1020 budget and decoded 1200 pixel strip reveals all fifteen pins", async () => {
    sample(1200,56); m.status.mockResolvedValue({dock_width_budget_css:1020});
    const {container,queryByRole}=render(<Dock/>);
    await waitFor(() => expect(ids(container)).toHaveLength(15));
    expect(ids(container)).toEqual(Array.from({length:15},(_,i)=>`pin${i+1}`));
    expect(queryByRole("button",{name:/更多固定应用/})).toBeNull();
    expect(getComputedStyle(refraction(container)!).width).toBe("1200px");
    expect(getComputedStyle(refraction(container)!).height).toBe("56px");
  });
  it("125% raw 1500×70 sample keeps 1200×56 CSS dimensions, no stretching by DPR", async () => {
    vi.stubGlobal("devicePixelRatio",1.25); sample(1500,70); m.status.mockResolvedValue({dock_width_budget_css:1020});
    const {container}=render(<Dock/>);
    await waitFor(() => expect(ids(container)).toHaveLength(15));
    expect(getComputedStyle(refraction(container)!).width).toBe("1200px");
    expect(getComputedStyle(refraction(container)!).height).toBe("56px");
  });
  it("old 800 strip never claims 1200 even with wider native budget", async () => {
    sample(800,56,"old");m.status.mockResolvedValue({dock_width_budget_css:1200});
    const {container,getByRole}=render(<Dock/>);
    await waitFor(() => expect(refraction(container)).not.toBeNull());
    expect(ids(container)).toHaveLength(10);
    expect(getComputedStyle(refraction(container)!).width).toBe("800px");
    expect(getByRole("button",{name:"更多固定应用（5 个）"})).toBeTruthy();
  });
  it("DPR-mismatched old screenshot cannot expand or continue rendering stretched glass", async () => {
    vi.stubGlobal("devicePixelRatio",1.25);sample(1200,56,"wrong-dpi");m.status.mockResolvedValue({dock_width_budget_css:1200});
    const {container}=render(<Dock/>);
    await waitFor(() => expect(ids(container)).toHaveLength(10));
    await act(async()=>{});
    expect(refraction(container)).toBeNull();
  });
  it("missing sample with high budget stays in existing 800 fallback", async () => {
    m.status.mockResolvedValue({dock_width_budget_css:1200});
    const {container}=render(<Dock/>);
    await waitFor(()=>expect(ids(container)).toHaveLength(10));
    expect(refraction(container)).toBeNull();
  });
  it("failed refresh after confirmed wide budget falls to 800 without keeping stale sample", async () => {
    sample(1200,56);m.status.mockResolvedValue({dock_width_budget_css:1020});
    const {container}=render(<Dock/>);
    await waitFor(()=>expect(ids(container)).toHaveLength(15));
    m.status.mockResolvedValue({dock_width_budget_css:null});m.backdrop.mockRejectedValue(new Error("fixture read failed"));
    await act(async()=>m.budgetChanged?.("dock-width-budget"));
    await waitFor(()=>expect(ids(container)).toHaveLength(10));
    await waitFor(()=>expect(refraction(container)).toBeNull());
    expect(container.querySelector(".ds-dock-pill")?.getAttribute("data-budget-state")).toBe("unverified");
  });
  it("side position must remain in the 800 ceiling even with wider center sample", async () => {
    m.position="left";sample(1200,56);m.status.mockResolvedValue({dock_width_budget_css:1200});
    const {container}=render(<Dock/>);
    await waitFor(()=>expect(ids(container)).toHaveLength(10));
    expect(ids(container)).toEqual(Array.from({length:10},(_,i)=>`pin${i+1}`));
  });
  it("narrow confirmed corridor prioritizes running entries; fixed and running overflow remain visible", async () => {
    sample(1200,56);m.data=data(15,3);m.status.mockResolvedValue({dock_width_budget_css:322});
    const {container,getByRole}=render(<Dock/>);
    await waitFor(()=>expect(ids(container)).toEqual(["run1"]));
    expect(getByRole("button",{name:"更多应用（17 个）"})).toBeTruthy();
  });
  it("late old backdrop IPC cannot overwrite current failed/smaller authority", async () => {
    let resolveOld!: (value: string)=>void;
    const late=new Promise<string>((resolve)=>{resolveOld=resolve;});
    m.backdrop.mockImplementation(()=>late);
    m.status.mockResolvedValue({dock_width_budget_css:1020});
    const {container}=render(<Dock/>);
    await waitFor(()=>expect(m.backdrop).toHaveBeenCalled());
    await act(async()=>{});
    const oldUrl="data:image/png;base64,expired-wide";m.images.set(oldUrl,{width:1200,height:56});
    m.backdrop.mockResolvedValue(null);m.status.mockResolvedValue({dock_width_budget_css:596});
    await act(async()=>m.budgetChanged?.("dock-width-budget"));
    await waitFor(()=>expect(ids(container)).toHaveLength(6));
    await act(async()=>resolveOld(oldUrl));
    expect(refraction(container)).toBeNull();
    expect(ids(container)).toHaveLength(6);
  });
});
