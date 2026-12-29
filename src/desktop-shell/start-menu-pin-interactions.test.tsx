/**
 * @vitest-environment jsdom
 */
//! 开始菜单固定项交互：右键菜单（打开文件位置 / 以管理员身份运行）与拖拽重排持久化。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopShellInstalledApps, type DesktopShellApp, type DesktopShellOrderSnapshot, type DesktopShellPinSource } from "../lib/bridge";

const state = vi.hoisted(() => ({
  launch: vi.fn(async (_targetId: string) => ({ success: true })),
  setPinnedOrder: vi.fn(),
  order: [] as string[],
  revision: 0,
  source: "shell_complete" as DesktopShellPinSource,
  canReorder: true,
  receiveApps: undefined as (() => void) | undefined,
  appAction: vi.fn(async (_targetId: string, _action: string) => true),
  installed: [] as DesktopShellApp[],
  baseAvailable: true,
  pinRows: null as DesktopShellApp[] | null,
  allRows: null as DesktopShellApp[] | null,
  omitPinSource: false,
  readFailed: false,
  appReads: 0,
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

function snapshot(): DesktopShellOrderSnapshot {
  return { source: state.source, active_ids: [...state.order].sort(), revision: String(state.revision), can_reorder: state.canReorder };
}

function commitPins(order: string[], ticket: DesktopShellOrderSnapshot) {
  if (ticket.revision !== String(state.revision) || ticket.source !== state.source) throw new Error("stale ticket");
  state.order = [...order];
  state.revision++;
  return { snapshot: snapshot(), order };
}

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    getSettings: vi.fn(async () => ({ theme: "dark", visual_preset: "frosted" })),
    onSettingsChanged: vi.fn(async () => () => {}),
    desktopShellApps: vi.fn(async () => {
      state.appReads++;
      if (state.readFailed) throw new Error("FIXTURE_APP_READ_ERROR");
      const pinRows = state.pinRows ?? pinnedApps;
      const allRows = state.baseAvailable ? (state.allRows ?? pinRows) : [];
      return {
        dock: [],
        pin_source: state.omitPinSource ? undefined : state.source,
        start_order_snapshot: state.omitPinSource ? undefined : snapshot(),
        pinned: state.order.flatMap(id => pinRows.filter(app => app.target_id === id)),
        recent: [],
        all: allRows,
        total_apps: allRows.length,
      };
    }),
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
    onDesktopShellAppsChanged: vi.fn(async (handler: () => void) => { state.receiveApps = handler; return () => {}; }),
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
  state.order = pinnedApps.map(app => app.target_id);
  state.revision = 0;
  state.source = "shell_complete";
  state.canReorder = true;
  state.receiveApps = undefined;
  state.setPinnedOrder.mockImplementation(async (order, ticket) => commitPins(order, ticket));
  state.appAction.mockReset();
  state.appAction.mockResolvedValue(true);
  state.installed = [];
  state.baseAvailable = true;
  state.pinRows = null;
  state.allRows = null;
  state.omitPinSource = false;
  state.readFailed = false;
  state.appReads = 0;
  vi.mocked(desktopShellInstalledApps).mockReset().mockImplementation(async () => state.installed);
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

  it("完整来源下全部应用的可识别库目标仍可右键发起固定意图", async () => {
    state.allRows = [
      ...pinnedApps,
      {
        target_id: "fixture-library-new",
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
    expect(screen.getByText(/固定状态待 Windows 确认/)).toBeTruthy();
    expect(screen.queryByText(/未固定到任务栏/)).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "固定到任务栏" }));
    await waitFor(() =>
      expect(state.appAction).toHaveBeenCalledWith("fixture-library-new", "pin_taskbar"),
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
    ], expect.objectContaining({ source: "shell_complete", revision: "0", active_ids: [...originalPins].sort(), can_reorder: true }));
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

  it.each([
    ["原格内越过拖动阈值", [40]],
    ["拖过其他格又回原格", [180, 40]],
  ] as const)("%s松手不误启动、不写顺序，下一次普通点击仍可启动", async (_label, moves) => {
    const { one, two, three } = await setup();
    mockRect(one, 0, 0);
    mockRect(two, 100, 0);
    mockRect(three, 200, 0);
    fireEvent.pointerDown(one, { button: 0, pointerId: 11, clientX: 20, clientY: 20 });
    await act(async () => {
      for (const clientX of moves) {
        fireEvent.pointerMove(window, { pointerId: 11, clientX, clientY: 30 });
      }
    });
    expect(one.classList.contains("is-dragging")).toBe(true);
    await act(async () => {
      fireEvent.pointerUp(window, { pointerId: 11, clientX: 40, clientY: 30 });
    });
    expect(one.classList.contains("is-dragging")).toBe(false);
    expect(state.setPinnedOrder).not.toHaveBeenCalled();
    expect(Array.from(document.querySelectorAll<HTMLElement>("[data-pin-tile]")).map(el => el.dataset.pinTile)).toEqual([
      "winpin:One.lnk", "winpin:Two.lnk", "winpin:Three.lnk",
    ]);
    // 浏览器可能在已激活拖拽松手后继续派发 click，不能误启动固定项。
    await act(async () => { fireEvent.click(one); });
    expect(state.launch).not.toHaveBeenCalled();

    // 后续新的真实点击序列应解除本次拖拽抑制，而不是永久禁用该磁贴。
    fireEvent.pointerDown(one, { button: 0, pointerId: 12, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(window, { pointerId: 12, clientX: 20, clientY: 20 });
    fireEvent.click(one);
    await waitFor(() => expect(state.launch).toHaveBeenCalledTimes(1));
    expect(state.launch).toHaveBeenCalledWith("winpin:One.lnk");
    expect(state.setPinnedOrder).not.toHaveBeenCalled();
  });
});

function deferredSave() {
  let resolve!: (ok: boolean) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<boolean>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const originalPins = ["winpin:One.lnk", "winpin:Two.lnk", "winpin:Three.lnk"];
const firstPins = ["winpin:Two.lnk", "winpin:One.lnk", "winpin:Three.lnk"];
const latestPins = ["winpin:Three.lnk", "winpin:Two.lnk", "winpin:One.lnk"];

function shownPins() {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-pin-tile]")).map(el => el.dataset.pinTile);
}

async function movePin(from: number, to: number, pointerId: number) {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-pin-tile]"));
  buttons.forEach((button, index) => mockRect(button, index * 100, 0));
  fireEvent.pointerDown(buttons[from], { button: 0, pointerId, clientX: from * 100 + 50, clientY: 40 });
  await act(async () => {
    fireEvent.pointerMove(window, { pointerId, clientX: to * 100 + 50, clientY: 40 });
  });
  expect(buttons[from].classList.contains("is-dragging")).toBe(true);
  await act(async () => {
    fireEvent.pointerUp(window, { pointerId, clientX: to * 100 + 50, clientY: 40 });
  });
}

describe("开始菜单连续拖拽保存", () => {
  it("较旧保存失败不能回滚用户已完成的较新重排", async () => {
    const a = deferredSave();
    const b = deferredSave();
    state.setPinnedOrder.mockImplementationOnce(async (order, ticket) => { await a.promise; return commitPins(order, ticket); })
      .mockImplementationOnce(async (order, ticket) => { await b.promise; return commitPins(order, ticket); });
    await setup();
    await movePin(0, 1, 21);
    expect(shownPins()).toEqual(firstPins);
    await movePin(2, 0, 22);
    expect(shownPins()).toEqual(latestPins);
    expect(state.setPinnedOrder).toHaveBeenCalledTimes(1);
    await act(async () => a.reject(new Error("first save failed")));
    await waitFor(() => expect(state.setPinnedOrder).toHaveBeenNthCalledWith(2, latestPins, expect.objectContaining({ revision: "0", source: "shell_complete" })));
    expect({ order: shownPins(), oldError: screen.queryByRole("alert")?.textContent ?? null }).toEqual({
      order: latestPins, oldError: null,
    });
    await act(async () => b.resolve(true));
    expect(state.order).toEqual(latestPins);
    expect(shownPins()).toEqual(latestPins);
  });

  it("连续保存都失败时恢复实际确认的原顺序，而非第一次未保存顺序", async () => {
    const a = deferredSave();
    const b = deferredSave();
    state.setPinnedOrder.mockImplementationOnce(async (order, ticket) => { await a.promise; return commitPins(order, ticket); })
      .mockImplementationOnce(async (order, ticket) => { await b.promise; return commitPins(order, ticket); });
    await setup();
    await movePin(0, 1, 23);
    await movePin(2, 0, 24);
    await act(async () => a.reject(new Error("first save failed")));
    await waitFor(() => expect(state.setPinnedOrder).toHaveBeenNthCalledWith(2, latestPins, expect.objectContaining({ revision: "0", source: "shell_complete" })));
    await act(async () => b.reject(new Error("second save failed")));
    expect(shownPins()).toEqual(originalPins);
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});

describe("开始菜单固定顺序权威快照", () => {
  it("第一笔确认后第二笔用新 revision；第二笔失败只回滚到第一笔实际确认顺序", async () => {
    const a = deferredSave();
    const b = deferredSave();
    state.setPinnedOrder.mockImplementationOnce(async (order, ticket) => { await a.promise; return commitPins(order, ticket); })
      .mockImplementationOnce(async (order, ticket) => { await b.promise; return commitPins(order, ticket); });
    await setup();
    await movePin(0, 1, 31);
    await movePin(2, 0, 32);
    expect(state.setPinnedOrder).toHaveBeenCalledTimes(1);
    await act(async () => a.resolve(true));
    await waitFor(() => expect(state.setPinnedOrder).toHaveBeenNthCalledWith(2, latestPins,
      expect.objectContaining({revision:"1", source:"shell_complete"})));
    expect(shownPins()).toEqual(latestPins);
    await act(async () => b.reject(new Error("second save failed")));
    expect(shownPins()).toEqual(firstPins);
    expect(state.order).toEqual(firstPins);
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("菜单卸载重开不会丢失已松手的第二笔提交，也不误用旧错误", async () => {
    const a = deferredSave();
    const b = deferredSave();
    state.setPinnedOrder.mockImplementationOnce(async (order, ticket) => { await a.promise; return commitPins(order, ticket); })
      .mockImplementationOnce(async (order, ticket) => { await b.promise; return commitPins(order, ticket); });
    await setup();
    await movePin(0, 1, 41);
    await movePin(2, 0, 42);
    cleanup();
    await setup();
    expect(shownPins()).toEqual(latestPins);
    expect(state.setPinnedOrder).toHaveBeenCalledTimes(1);
    await act(async () => a.resolve(true));
    await waitFor(() => expect(state.setPinnedOrder).toHaveBeenNthCalledWith(2, latestPins,
      expect.objectContaining({revision:"1"})));
    expect(shownPins()).toEqual(latestPins);
    await act(async () => b.resolve(true));
    expect(shownPins()).toEqual(latestPins);
    expect(state.order).toEqual(latestPins);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Windows 来源切换到库收藏，即使ID相同也不发送旧的排队意图", async () => {
    const a = deferredSave();
    state.setPinnedOrder.mockImplementationOnce(async () => { await a.promise; throw new Error("stale native scope"); });
    await setup();
    await movePin(0, 1, 51);
    await movePin(2, 0, 52);
    state.source = "library_fallback";
    state.revision = 10;
    await act(async () => state.receiveApps?.());
    await screen.findByText("显示库收藏，排序与 Windows 固定项独立。");
    expect(shownPins()).toEqual(originalPins);
    await act(async () => a.resolve(true));
    expect(state.setPinnedOrder).toHaveBeenCalledTimes(1);
    await movePin(0, 1, 53);
    await waitFor(() => expect(state.setPinnedOrder).toHaveBeenNthCalledWith(2, firstPins,
      expect.objectContaining({source:"library_fallback", revision:"10"})));
  });

  it.each(["shell_partial", "directory_partial", "unknown"] as const)("来源%s不可拖拽，但保留正常应用启动", async (source) => {
    state.source = source;
    state.canReorder = false;
    const { one, two } = await setup();
    mockRect(one, 0, 0);
    mockRect(two, 100, 0);
    await screen.findByText(source === "unknown" ? "固定项顺序尚不可确认，暂不可排序。" : "固定项扫描不完整，暂不可排序。");
    fireEvent.pointerDown(one, { button: 0, pointerId: 61, clientX: 20, clientY: 20 });
    await act(async () => {
      fireEvent.pointerMove(window, { pointerId: 61, clientX: 180, clientY: 20 });
      fireEvent.pointerUp(window, { pointerId: 61, clientX: 180, clientY: 20 });
    });
    expect(state.setPinnedOrder).not.toHaveBeenCalled();
    expect(shownPins()).toEqual(originalPins);
    fireEvent.click(one);
    await waitFor(() => expect(state.launch).toHaveBeenCalledWith("winpin:One.lnk"));
  });
});

function indexedApp(id: string, name: string): DesktopShellApp {
  return {
    target_id: "installed:" + id, display_name: name, app_key: id, favorite: false,
    category: "工具", search_keys: [name,id], last_used_at: null, use_count: 0,
    running: false, is_foreground: false,
  };
}
function deferredIndex() {
  let resolve!: (apps: DesktopShellApp[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<DesktopShellApp[]>((yes,no) => { resolve=yes; reject=no; });
  return { promise, resolve, reject };
}
const indexOld = indexedApp("old-index", "旧索引应用");
const indexNew = indexedApp("new-index", "新索引应用");

async function triggerRealIndexRefresh() {
  const { one } = await setup();
  expect(desktopShellInstalledApps).toHaveBeenCalledTimes(1);
  fireEvent.contextMenu(one, {clientX:100,clientY:100});
  await screen.findByRole("menu",{name:"开始菜单应用菜单"});
  fireEvent.click(screen.getByRole("menuitem",{name:"打开文件位置"}));
  await waitFor(() => expect(state.appAction).toHaveBeenCalledWith("winpin:One.lnk","open_location"));
  await waitFor(() => expect(desktopShellInstalledApps).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button",{name:/全部应用/}));
}

describe("真实开始菜单索引竞争", () => {
  it("右键动作触发新索引B成功后，旧索引A不得覆盖B清单", async () => {
    const a=deferredIndex(), b=deferredIndex();
    vi.mocked(desktopShellInstalledApps).mockImplementationOnce(()=>a.promise).mockImplementationOnce(()=>b.promise);
    await triggerRealIndexRefresh();
    await act(async()=>b.resolve([indexNew]));
    expect(screen.getByRole("button",{name:/新索引应用/})).toBeTruthy();
    await act(async()=>a.resolve([indexOld]));
    expect({
      current:!!screen.queryByRole("button",{name:/新索引应用/}),
      stale:!!screen.queryByRole("button",{name:/旧索引应用/}),
    }).toEqual({current:true,stale:false});
  });

  it("右键动作触发新索引B成功后，旧A失败不得显示索引错误", async () => {
    const a=deferredIndex(), b=deferredIndex();
    vi.mocked(desktopShellInstalledApps).mockImplementationOnce(()=>a.promise).mockImplementationOnce(()=>b.promise);
    await triggerRealIndexRefresh();
    await act(async()=>b.resolve([indexNew]));
    expect(screen.getByRole("button",{name:/新索引应用/})).toBeTruthy();
    await act(async()=>a.reject(new Error("旧索引读取失败")));
    expect(screen.queryByText(/已安装应用索引失败|读取已安装应用索引失败/)).toBeNull();
    expect(screen.getByRole("button",{name:/新索引应用/})).toBeTruthy();
  });

  it("B仍在读时A完成不能提前停止索引loading并呈现旧行", async () => {
    const a=deferredIndex(), b=deferredIndex();
    vi.mocked(desktopShellInstalledApps).mockImplementationOnce(()=>a.promise).mockImplementationOnce(()=>b.promise);
    await triggerRealIndexRefresh();
    expect(screen.getByText("正在索引已安装应用…")).toBeTruthy();
    await act(async()=>a.resolve([indexOld]));
    expect({
      loading:!!screen.queryByText("正在索引已安装应用…"),
      stale:!!screen.queryByRole("button",{name:/旧索引应用/}),
    }).toEqual({loading:true,stale:false});
    await act(async()=>b.resolve([indexNew]));
    expect(screen.getByRole("button",{name:/新索引应用/})).toBeTruthy();
  });

  it("初次索引失败且无基础应用，不把未知清单说成无应用；用户能明确重试", async () => {
    state.baseAvailable=false;
    state.order=[];
    state.canReorder=false;
    vi.mocked(desktopShellInstalledApps).mockRejectedValueOnce(new Error("PRIVATE_SCAN_PATH")).mockResolvedValueOnce([indexNew]);
    render(<StartMenuApp focusSearchOnMount={false} />);
    await waitFor(()=>expect(desktopShellInstalledApps).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("正在索引已安装应用…")).toBeNull());
    const error=screen.queryByText(/读取已安装应用索引失败/);
    expect({
      failure:!!error, falseEmpty:!!screen.queryByText("还没有应用目标"),
      retry:!!screen.queryByRole("button",{name:"重试应用索引"}),
    }).toEqual({failure:true,falseEmpty:false,retry:true});
    expect(error?.textContent).not.toContain("PRIVATE_SCAN_PATH");
    fireEvent.click(screen.getByRole("button",{name:"重试应用索引"}));
    await waitFor(()=>expect(desktopShellInstalledApps).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole("button",{name:/全部应用/}));
    expect(screen.getByRole("button",{name:/新索引应用/})).toBeTruthy();
  });

  it("最新索引读取失败保留已确认列表，全部应用中重读成功才替换", async () => {
    vi.mocked(desktopShellInstalledApps).mockResolvedValueOnce([indexOld])
      .mockRejectedValueOnce(new Error("PRIVATE_SCAN_PATH")).mockResolvedValueOnce([indexNew]);
    await triggerRealIndexRefresh();
    const error=await screen.findByRole("alert");
    expect(error.textContent).toContain("读取已安装应用索引失败");
    expect(error.textContent).not.toContain("PRIVATE_SCAN_PATH");
    expect(screen.getByRole("button",{name:/旧索引应用/})).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"重试应用索引"}));
    await waitFor(()=>expect(desktopShellInstalledApps).toHaveBeenCalledTimes(3));
    expect(await screen.findByRole("button",{name:/新索引应用/})).toBeTruthy();
    expect(screen.queryByRole("button",{name:/旧索引应用/})).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("索引读取真实成功为空，仍显示已确认空态而非错误或未知", async () => {
    state.baseAvailable=false;
    state.order=[];
    state.canReorder=false;
    vi.mocked(desktopShellInstalledApps).mockResolvedValueOnce([]);
    render(<StartMenuApp focusSearchOnMount={false} />);
    expect(await screen.findByText("还没有应用目标")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"重试应用索引"})).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("当前搜索没有已安装匹配且索引读取失败，允许在原查询内重读", async () => {
    vi.mocked(desktopShellInstalledApps).mockRejectedValueOnce(new Error("scan")).mockResolvedValueOnce([indexNew]);
    await setup();
    const input=screen.getByRole("textbox");
    fireEvent.change(input,{target:{value:"新索引"}});
    expect((await screen.findByRole("alert")).textContent).toContain("读取已安装应用索引失败");
    expect(screen.queryByText("没有找到匹配的应用")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"重试应用索引"}));
    expect(await screen.findByRole("option",{name:/新索引应用/})).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe("新索引");
    expect(screen.queryByRole("alert")).toBeNull();
  });

});

const nativePinMenuNames = /^(固定到任务栏|从任务栏取消固定)$/;
const pinUnknownText = "Windows 固定状态暂无法核对";
const pinFailureText = "暂无法确认 Windows 固定操作结果";
const pinRefreshName = "刷新固定状态";
const pinPreflightText = "固定状态待 Windows 确认";

function deferredNativeAction() {
  let resolve!: (result: boolean) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<boolean>((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

async function openNativePinMenu(row: HTMLButtonElement) {
  fireEvent.contextMenu(row, {clientX:100,clientY:100});
  return await screen.findByRole("menu", {name:"开始菜单应用菜单"});
}

function expectNoNativeWrite(menu: HTMLElement) {
  const action = within(menu).queryByRole("menuitem", {name:nativePinMenuNames});
  expect(action === null || (action instanceof HTMLButtonElement && action.disabled)).toBe(true);
  if (action) fireEvent.click(action);
  expect(state.appAction.mock.calls.filter(([,name]) => name === "pin_taskbar" || name === "unpin_taskbar")).toHaveLength(0);
}

function expectNotDefinitive(menu: HTMLElement) {
  expect(within(menu).queryByText(/^(.* · )?(已固定到任务栏|未固定到任务栏)$/)).toBeNull();
}

async function actualAllRow(name: string) {
  fireEvent.click(screen.getByRole("button", {name:/全部应用/}));
  return await waitFor(() => {
    const row=document.querySelector<HTMLButtonElement>('.ds-allapps-row[data-tip="'+name+'"]');
    expect(row).not.toBeNull();
    return row!;
  });
}

describe("R13 native pin authority and confirmation on the actual StartMenu right-click route", () => {
  it("library_fallback收藏不是原生Windows任务栏固定，原生unpin不能执行，其他动作仍可执行", async () => {
    const libraryFavorite = {...pinnedApps[0], target_id:"fixture-library-favorite", category:"开发工具", favorite:true, is_pinned:true};
    state.source="library_fallback";
    state.pinRows=[libraryFavorite];
    state.allRows=[{...libraryFavorite,is_pinned:false}];
    state.order=[libraryFavorite.target_id];
    const {one}=await setup();
    const menu=await openNativePinMenu(one);
    expectNotDefinitive(menu);
    expect(menu.textContent).toContain(pinUnknownText);
    expectNoNativeWrite(menu);
    fireEvent.click(within(menu).getByRole("menuitem",{name:"打开文件位置"}));
    await waitFor(()=>expect(state.appAction).toHaveBeenCalledWith(libraryFavorite.target_id,"open_location"));
    expect(state.appAction.mock.calls).toEqual([[libraryFavorite.target_id,"open_location"]]);
  });

  it.each(["shell_partial","directory_partial","unknown"] as const)("来源%s可显示最后可读条目，但不确定Windows固定状态，也不能提交原生固定修改", async(source) => {
    state.source=source;
    state.canReorder=false;
    const {one}=await setup();
    const menu=await openNativePinMenu(one);
    expectNotDefinitive(menu);
    expect(menu.textContent).toContain(pinUnknownText);
    expectNoNativeWrite(menu);
    expect(within(menu).getByRole("menuitem",{name:"打开文件位置"})).toBeTruthy();
  });

  it("旧协议缺pin_source/快照也不把旧Boolean作为Windows权限", async()=> {
    state.omitPinSource=true;
    const {one}=await setup();
    const menu=await openNativePinMenu(one);
    expectNotDefinitive(menu);
    expect(menu.textContent).toContain(pinUnknownText);
    expectNoNativeWrite(menu);
  });

  it("当前右键菜单打开后权威来源从Complete变Partial，旧原生操作不是新的用户授权", async()=> {
    const {one}=await setup();
    const menu=await openNativePinMenu(one);
    expect(within(menu).getByRole("menuitem",{name:"从任务栏取消固定"})).toBeTruthy();
    state.source="shell_partial";
    state.canReorder=false;
    await act(async()=>state.receiveApps?.());
    await screen.findByText("固定项扫描不完整，暂不可排序。");
    const current=screen.getByRole("menu",{name:"开始菜单应用菜单"});
    expectNotDefinitive(current);
    expect(current.textContent).toContain(pinUnknownText);
    expectNoNativeWrite(current);
  });

  it("已有Complete菜单最新读取失败时，不让旧缓存继续提交原生pin", async()=> {
    const {one}=await setup();
    await openNativePinMenu(one);
    state.readFailed=true;
    await act(async()=>state.receiveApps?.());
    await screen.findByText(/FIXTURE_APP_READ_ERROR/);
    const menu=screen.getByRole("menu",{name:"开始菜单应用菜单"});
    expectNotDefinitive(menu);
    expectNoNativeWrite(menu);
  });

  it("Complete同一个应用库target_id精确存在于pinned，all的false不能把取消固定变为错误的Pin", async()=> {
    const lib={...pinnedApps[0],target_id:"fixture-native-library-row",category:"开发工具",is_pinned:false};
    state.pinRows=[{...lib,is_pinned:true}];
    state.allRows=[lib];
    state.order=[lib.target_id];
    render(<StartMenuApp focusSearchOnMount={false}/>);
    await screen.findByText("已固定");
    const row=await actualAllRow(lib.display_name);
    const menu=await openNativePinMenu(row);
    expect(menu.textContent).toContain("已固定到任务栏");
    fireEvent.click(within(menu).getByRole("menuitem",{name:"从任务栏取消固定"}));
    await waitFor(()=>expect(state.appAction.mock.calls).toEqual([[lib.target_id,"unpin_taskbar"]]));
  });

  it("Complete普通库非成员有Pin意图入口，但固定状态交后台严格预检，不伪造未固定", async()=> {
    // Real DTO identity shape from navigation target rows, unlike old app:New.exe fixture.
    const lib={...pinnedApps[0],target_id:"fixture-unmatched-library-row",display_name:"普通库应用",exe_path:"C:\\Fixture\\LibraryOnly.exe",category:"开发工具",is_pinned:false};
    state.allRows=[...pinnedApps,lib];
    render(<StartMenuApp focusSearchOnMount={false}/>);
    await screen.findByText("已固定");
    const menu=await openNativePinMenu(await actualAllRow(lib.display_name));
    expectNotDefinitive(menu);
    expect(menu.textContent).toContain(pinPreflightText);
    fireEvent.click(within(menu).getByRole("menuitem",{name:"固定到任务栏"}));
    await waitFor(()=>expect(state.appAction.mock.calls).toEqual([[lib.target_id,"pin_taskbar"]]));
  });

  it("真实索引DTO installed:app_key 无is_pinned，且当前后台无可靠动作解析，不假设未固定或给错误原生Pin", async()=> {
    const item:DesktopShellApp={target_id:"installed:c:\\fixture\\index.exe",app_key:"c:\\fixture\\index.exe",display_name:"纯索引项",exe_path:"C:\\Fixture\\Index.exe",category:"工具",source:"startmenu",favorite:false,search_keys:["纯索引项","index"],last_used_at:null,use_count:0,running:false,is_foreground:false};
    state.installed=[item];
    render(<StartMenuApp focusSearchOnMount={false}/>);
    await screen.findByText("已固定");
    const menu=await openNativePinMenu(await actualAllRow(item.display_name));
    expectNotDefinitive(menu);
    expect(menu.textContent).toContain(pinUnknownText);
    expectNoNativeWrite(menu);
  });

  it("相同菜单会话原生动作未返回前，重新打开右键也不可重复写原生pin", async()=> {
    const pending=deferredNativeAction();
    state.appAction.mockImplementationOnce(()=>pending.promise);
    const {one}=await setup();
    const menu=await openNativePinMenu(one);
    fireEvent.click(within(menu).getByRole("menuitem",{name:"从任务栏取消固定"}));
    expect(state.appAction).toHaveBeenCalledTimes(1);
    const second=await openNativePinMenu(one);
    const again=within(second).queryByRole("menuitem",{name:nativePinMenuNames});
    if(again)fireEvent.click(again);
    expect(state.appAction).toHaveBeenCalledTimes(1);
    await act(async()=>pending.resolve(true));
  });

  it.each(["false","error"] as const)("原生回执%s不是成功：反馈未确认，用户只读刷新而非重复写，且不泄露技术原始信息", async(kind)=> {
    if(kind==="false")state.appAction.mockResolvedValueOnce(false);
    else state.appAction.mockRejectedValueOnce(new Error("PRIVATE_FIXTURE_PATH"));
    const {one}=await setup();
    const menu=await openNativePinMenu(one);
    fireEvent.click(within(menu).getByRole("menuitem",{name:"从任务栏取消固定"}));
    const alert=await screen.findByRole("alert");
    expect(alert.textContent).toContain(pinFailureText);
    expect(alert.textContent).not.toContain("PRIVATE_FIXTURE_PATH");
    expect(state.appAction.mock.calls).toEqual([["winpin:One.lnk","unpin_taskbar"]]);
    const beforeRead=state.appReads;
    // Keep the readback partial initially; a click must only read.
    state.source="shell_partial";
    state.canReorder=false;
    fireEvent.click(within(alert).getByRole("button",{name:pinRefreshName}));
    await waitFor(()=>expect(state.appReads).toBeGreaterThan(beforeRead));
    await screen.findByText("固定项扫描不完整，暂不可排序。");
    expect(state.appAction.mock.calls).toEqual([["winpin:One.lnk","unpin_taskbar"]]);
    const again=await openNativePinMenu(one);
    expectNotDefinitive(again);
    const unavailable=within(again).queryByRole("menuitem",{name:nativePinMenuNames});
    if(unavailable)fireEvent.click(unavailable);
    expect(state.appAction).toHaveBeenCalledTimes(1);
  });

  it("未确认后即使旧缓存仍Complete也锁定原生动作；读取失败和Partial不能解锁，重新核实Complete才恢复", async()=> {
    state.appAction.mockResolvedValueOnce(false);
    const {one}=await setup();
    let menu=await openNativePinMenu(one);
    fireEvent.click(within(menu).getByRole("menuitem",{name:"从任务栏取消固定"}));
    const alert=await screen.findByRole("alert");
    expect(alert.textContent).toContain(pinFailureText);
    menu=await openNativePinMenu(one);
    const locked=within(menu).getByRole("menuitem",{name:"请先刷新固定状态"}) as HTMLButtonElement;
    expect(locked.disabled).toBe(true);
    fireEvent.click(locked);
    expect(state.appAction).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window,{key:"Escape"});

    state.readFailed=true;
    fireEvent.click(within(alert).getByRole("button",{name:pinRefreshName}));
    await screen.findByText(/FIXTURE_APP_READ_ERROR/);
    await waitFor(()=>expect(screen.getByRole("alert").textContent).toContain(pinFailureText));

    state.readFailed=false;
    state.source="shell_partial";
    state.canReorder=false;
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button",{name:pinRefreshName}));
    await screen.findByText("固定项扫描不完整，暂不可排序。");
    expect(screen.getByRole("alert").textContent).toContain(pinFailureText);
    expect(state.appAction).toHaveBeenCalledTimes(1);

    state.source="shell_complete";
    state.canReorder=true;
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button",{name:pinRefreshName}));
    await waitFor(()=>expect(screen.queryByRole("alert")).toBeNull());
    expect(state.appAction).toHaveBeenCalledTimes(1);
    const two=document.querySelector<HTMLButtonElement>('[data-pin-tile="winpin:Two.lnk"]')!;
    const next=await openNativePinMenu(two);
    fireEvent.click(within(next).getByRole("menuitem",{name:"从任务栏取消固定"}));
    await waitFor(()=>expect(state.appAction.mock.calls).toEqual([["winpin:One.lnk","unpin_taskbar"],["winpin:Two.lnk","unpin_taskbar"]]));
  });

  it("固定状态不可核对时禁用原生入口，键盘焦点落在首个可用的其它菜单项",async()=>{
    state.source="unknown";
    state.canReorder=false;
    render(<StartMenuApp focusSearchOnMount={false}/>);
    const one=await waitFor(()=>{
      const el=document.querySelector<HTMLButtonElement>('[data-pin-tile="winpin:One.lnk"]');
      expect(el).toBeTruthy();
      return el!;
    });
    const menu=await openNativePinMenu(one);
    const unavailable=within(menu).getByRole("menuitem",{name:pinUnknownText}) as HTMLButtonElement;
    expect(unavailable.disabled).toBe(true);
    await waitFor(()=>expect(document.activeElement).toBe(within(menu).getByRole("menuitem",{name:"打开文件位置"})));
    expect(state.appAction).not.toHaveBeenCalled();
  });

  it("旧面板已卸载后迟到的原生动作失败不得写新菜单提示或重复提交",async()=>{
    const pending=deferredNativeAction();
    state.appAction.mockImplementationOnce(()=>pending.promise);
    const old=render(<StartMenuApp focusSearchOnMount={false}/>);
    const one=await waitFor(()=>{
      const el=document.querySelector<HTMLButtonElement>('[data-pin-tile="winpin:One.lnk"]');
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(within(await openNativePinMenu(one)).getByRole("menuitem",{name:"从任务栏取消固定"}));
    old.unmount();
    render(<StartMenuApp focusSearchOnMount={false}/>);
    const two=await waitFor(()=>{
      const el=document.querySelector<HTMLButtonElement>('[data-pin-tile="winpin:Two.lnk"]');
      expect(el).toBeTruthy();
      return el!;
    });
    const current=await openNativePinMenu(two);
    await act(async()=>pending.reject(new Error("OLD_PIN_OPERATION")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(current).getByRole("menuitem",{name:"从任务栏取消固定"})).toBeTruthy();
    expect(state.appAction).toHaveBeenCalledTimes(1);
  });

  it("真实Complete正向对照：确认成功后回读，不人工更改旧数据或重复发动作", async()=> {
    const pending=deferredNativeAction();
    state.appAction.mockImplementationOnce(()=>pending.promise);
    const {one}=await setup();
    const before=state.appReads;
    const menu=await openNativePinMenu(one);
    fireEvent.click(within(menu).getByRole("menuitem",{name:"从任务栏取消固定"}));
    expect(state.appAction.mock.calls).toEqual([["winpin:One.lnk","unpin_taskbar"]]);
    state.order=state.order.filter(id=>id!=="winpin:One.lnk");
    await act(async()=>pending.resolve(true));
    await waitFor(()=>expect(state.appReads).toBeGreaterThan(before));
    await waitFor(()=>expect(document.querySelector('[data-pin-tile="winpin:One.lnk"]')).toBeNull());
    expect(state.appAction).toHaveBeenCalledTimes(1);
  });
});
