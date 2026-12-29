/**
 * @vitest-environment jsdom
 */
//! 共享浮层首次状态同步：真实面板事件优先于过期初始化快照。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FlyoutApp from "./FlyoutApp";

const bridge = vi.hoisted(() => ({
  status: vi.fn(),
  listen: vi.fn(),
  close: vi.fn(async () => undefined),
  metrics: vi.fn(async () => undefined),
}));

vi.mock("../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/bridge")>(),
  desktopShellStatus: bridge.status,
  onDesktopShellPanel: bridge.listen,
  desktopShellCloseMenu: bridge.close,
  desktopShellSetFlyoutMetrics: bridge.metrics,
}));
vi.mock("./useShellTheme", () => ({ useShellTheme: () => {} }));
vi.mock("./FloatingTooltip", () => ({
  useFloatingTooltip: () => ({}),
  FloatingTooltip: () => null,
}));
vi.mock("./StartMenuApp", () => ({
  default: ({ focusSearchOnMount }: { focusSearchOnMount?: boolean }) => (
    <output data-testid="menu-panel" data-focus-search={String(focusSearchOnMount)} />
  ),
}));
vi.mock("./panels/SearchPanel", () => ({
  default: ({ focusSearchOnMount }: { focusSearchOnMount?: boolean }) => (
    <output data-testid="search-panel" data-focus-search={String(focusSearchOnMount)} />
  ),
}));
vi.mock("./panels/QuickPanel", () => ({ default: () => <output data-testid="quick-panel" /> }));
vi.mock("./panels/CalendarPanel", () => ({ default: () => null }));
vi.mock("./panels/TrayPanelList", () => ({ default: () => null }));
vi.mock("./panels/BluetoothPanel", () => ({ default: () => null }));
vi.mock("./panels/SysmonPanel", () => ({ default: () => null }));
vi.mock("./panels/WeatherPanel", () => ({ default: () => null }));
vi.mock("./panels/ImePanel", () => ({ default: () => null }));

function delayedStatus() {
  let resolve: (value: { active_panel: string | null }) => void = () => {};
  bridge.status.mockImplementationOnce(() => new Promise<{ active_panel: string | null }>((complete) => {
    resolve = complete;
  }));
  return (active: string | null) => resolve({ active_panel: active });
}

async function panelEvent(panel: string | null, focusSearch = false) {
  const handler = bridge.listen.mock.calls[0][0];
  await act(async () => { handler({ panel, open: panel !== null, focusSearch }); });
}

beforeEach(() => {
  vi.clearAllMocks();
  bridge.status.mockResolvedValue({ active_panel: null });
  bridge.listen.mockResolvedValue(() => {});
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("FlyoutApp initial panel snapshot", () => {
  it("restores an already open menu when there is no newer event", async () => {
    bridge.status.mockResolvedValueOnce({ active_panel: "menu" });
    render(<FlyoutApp />);
    expect((await screen.findByTestId("menu-panel")).getAttribute("data-focus-search")).toBe("true");
  });

  it("does not override the menu's preferred content height with the clipped flyout height", async () => {
    const box = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, width: 620, height: 400, right: 620, bottom: 400,
      toJSON: () => ({}),
    });
    try {
      bridge.status.mockResolvedValueOnce({ active_panel: "menu" });
      render(<FlyoutApp />);
      await screen.findByTestId("menu-panel");
      expect(bridge.metrics).not.toHaveBeenCalled();
      await panelEvent("quick");
      expect(screen.getByTestId("quick-panel")).toBeTruthy();
      expect(bridge.metrics).toHaveBeenCalledWith(620, 400);
    } finally {
      box.mockRestore();
    }
  });

  it("does not replace a newer search panel with the delayed menu snapshot", async () => {
    const finish = delayedStatus();
    render(<FlyoutApp />);
    await waitFor(() => expect(bridge.status).toHaveBeenCalledTimes(1));
    await panelEvent("search", true);
    expect(screen.getByTestId("search-panel").getAttribute("data-focus-search")).toBe("true");

    await act(async () => { finish("menu"); });
    expect(screen.queryByTestId("menu-panel")).toBeNull();
    expect(screen.getByTestId("search-panel")).toBeTruthy();

    await panelEvent("quick");
    expect(screen.queryByTestId("search-panel")).toBeNull();
    expect(screen.getByTestId("quick-panel")).toBeTruthy();
  });

  it("cannot resurrect a closed panel from a delayed initial snapshot", async () => {
    const finish = delayedStatus();
    const { container } = render(<FlyoutApp />);
    await waitFor(() => expect(bridge.status).toHaveBeenCalledTimes(1));
    await panelEvent("menu");
    expect(screen.getByTestId("menu-panel")).toBeTruthy();

    await panelEvent(null);
    await act(async () => { finish("quick"); });
    expect(container.querySelector(".ds-flyout-root")?.classList.contains("has-panel")).toBe(false);
    expect(screen.queryByTestId("quick-panel")).toBeNull();
  });
});

it("原生超安全整型序号精确比较，忽略旧关闭、重放及旧版无序事件", async () => {
  bridge.status.mockResolvedValueOnce({active_panel:"menu",active_panel_session:"A",panel_transition_seq:"9007199254740992"});
  render(<FlyoutApp />);
  await screen.findByTestId("menu-panel");
  const send = (payload: unknown) => act(async () => bridge.listen.mock.calls[0][0](payload));
  await send({panel:"search",open:true,sessionId:"B",transitionSeq:"9007199254740993"});
  const newView = screen.getByTestId("search-panel");
  await send({panel:"menu",open:false,sessionId:"A",transitionSeq:"9007199254740992"});
  await send({panel:"search",open:true,sessionId:"B",transitionSeq:"9007199254740993"});
  await send({panel:null,open:false});
  expect(screen.getByTestId("search-panel")).toBe(newView);
  fireEvent.keyDown(window,{key:"Escape"});
  expect(bridge.close).toHaveBeenCalledWith("B");
});

it("初始status真实序号新于已到较早事件时，以新status权威恢复", async () => {
  let finish!: (value: unknown) => void;
  bridge.status.mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
  render(<FlyoutApp />);
  await waitFor(() => expect(bridge.status).toHaveBeenCalledTimes(1));
  await act(async () => bridge.listen.mock.calls[0][0]({panel:"menu",open:true,sessionId:"A",transitionSeq:"20"}));
  expect(screen.getByTestId("menu-panel")).toBeTruthy();
  await act(async () => finish({active_panel:"search",active_panel_session:"B",panel_transition_seq:"21"}));
  expect(screen.getByTestId("search-panel")).toBeTruthy();
  expect(screen.queryByTestId("menu-panel")).toBeNull();
});
