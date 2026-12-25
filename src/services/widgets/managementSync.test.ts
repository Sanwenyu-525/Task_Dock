// @vitest-environment jsdom
import { createStore } from "zustand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WidgetManagementCommand, WidgetManagementState } from "../../lib/widgets/desktopBridge";

const bus = vi.hoisted(() => ({
  commands: new Set<(payload: WidgetManagementCommand) => void>(),
  states: new Set<(payload: WidgetManagementState) => void>(),
  sendCommand: vi.fn(),
  publishState: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../lib/widgets/desktopBridge", () => ({
  sendWidgetManagementCommand: async (payload: WidgetManagementCommand) => {
    bus.sendCommand(payload);
    for (const listener of bus.commands) listener(JSON.parse(JSON.stringify(payload)));
  },
  publishWidgetManagementState: async (payload: WidgetManagementState) => {
    bus.publishState(payload);
    for (const listener of bus.states) listener(JSON.parse(JSON.stringify(payload)));
  },
  onWidgetManagementCommand: async (listener: (payload: WidgetManagementCommand) => void) => {
    bus.commands.add(listener);
    return () => { bus.commands.delete(listener); };
  },
  onWidgetManagementState: async (listener: (payload: WidgetManagementState) => void) => {
    bus.states.add(listener);
    return () => { bus.states.delete(listener); };
  },
}));
vi.mock("../../lib/widgets/storage", () => ({ persistLayout: vi.fn(() => true), onLayoutReplaced: vi.fn(), readStoredLayout: vi.fn(() => null) }));
vi.mock("../../lib/diagnostics", () => ({ logEvent: vi.fn() }));
import { useWidgetsStore, type WidgetsState } from "../../store/useWidgetsStore";
import { defaultWidgetItems } from "../../lib/widgets/model";
import { persistLayout } from "../../lib/widgets/storage";
import { connectWidgetManagement } from "./managementSync";

function makeStore(hydrated = true) {
  const store = createStore<WidgetsState>(() => ({
    ...useWidgetsStore.getInitialState(), widgets: defaultWidgetItems(), hydrated,
    desktopRuntime: {}, desktopResetSeq: {}, desktopRetrySeq: {},
  }));
  store.setState({
    hydrate: () => { if (!store.getState().hydrated) store.setState({ hydrated: true }); },
    setDesktop: (id, patch) => store.setState((s) => ({ widgets: s.widgets.map((item) => item.widget_id === id ? { ...item, desktop: { ...item.desktop, ...patch } } : item) })),
    retryDesktop: vi.fn((id: string) => store.setState((s) => ({ desktopRetrySeq: { ...s.desktopRetrySeq, [id]: (s.desktopRetrySeq[id] ?? 0) + 1 } }))),
    resetDesktopPosition: vi.fn((id: string) => {
      store.getState().setDesktop(id, { nx: undefined, ny: undefined, monitor: undefined });
      store.setState((s) => ({ desktopResetSeq: { ...s.desktopResetSeq, [id]: (s.desktopResetSeq[id] ?? 0) + 1 } }));
    }),
  });
  return store;
}
const stops: (() => void)[] = [];
const connect = (role: "main" | "workspace", store: ReturnType<typeof makeStore>) => { stops.push(connectWidgetManagement(role, store)); };
async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }

beforeEach(() => { vi.clearAllMocks(); bus.commands.clear(); bus.states.clear(); });
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

describe("微件管理页与唯一 main 桥跨窗同步", () => {
  it("main 已就绪：工作台显示意图进入 main，实际 phase 与窗口几何返回工作台", async () => {
    const main = makeStore(), workspace = makeStore();
    connect("main", main); await flush();
    main.setState({ desktopRuntime: { "quick-actions": { phase: "failed", error: "创建失败" } } });
    connect("workspace", workspace); await flush();
    expect(workspace.getState().desktopRuntime["quick-actions"]).toEqual({ phase: "failed", error: "创建失败" });
    workspace.getState().setDesktop("quick-actions", { visible: true }); await flush();
    expect(main.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.visible).toBe(true);
    expect(persistLayout).toHaveBeenCalled();
    main.setState({ desktopRuntime: { "quick-actions": { phase: "shown" } } });
    main.getState().setDesktop("quick-actions", { nx: 0.4, ny: 0.7 }); await flush();
    expect(workspace.getState().desktopRuntime["quick-actions"].phase).toBe("shown");
    expect(workspace.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.nx).toBe(0.4);
  });

  it("工作台先挂载：main 后订阅仍交付显示意图，未水合的默认布局不覆盖工作台", async () => {
    const main = makeStore(false), workspace = makeStore();
    connect("workspace", workspace); await flush();
    workspace.getState().setDesktop("quick-actions", { visible: true }); await flush();
    connect("main", main); await flush();
    expect(bus.publishState).not.toHaveBeenCalled();
    main.setState({ hydrated: true }); await flush();
    expect(main.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.visible).toBe(true);
    expect(workspace.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.visible).toBe(true);
  });

  it("工作台晚挂载：首次请求补回主窗已有状态，且不会镜像回环", async () => {
    const main = makeStore(), workspace = makeStore();
    main.getState().setDesktop("quick-actions", { visible: true });
    main.setState({ desktopRuntime: { "quick-actions": { phase: "shown" } } });
    connect("main", main); await flush();
    connect("workspace", workspace); await flush();
    expect(workspace.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.visible).toBe(true);
    expect(workspace.getState().desktopRuntime["quick-actions"].phase).toBe("shown");
    expect(bus.sendCommand.mock.calls.map(([c]) => c.kind)).toEqual(["request"]);
  });

  it("工作台首次 hydrate 默认布局只读，不覆盖 main 已恢复的桌面微件", async () => {
    const main = makeStore(), workspace = makeStore(false);
    main.getState().setDesktop("quick-actions", { visible: true });
    connect("main", main); await flush();
    connect("workspace", workspace);
    workspace.setState({ widgets: defaultWidgetItems(), hydrated: true });
    await flush();
    expect(main.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.visible).toBe(true);
    expect(workspace.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.visible).toBe(true);
    expect(bus.sendCommand.mock.calls.map(([c]) => c.kind)).toEqual(["request"]);
  });

  it("只合并实际修改字段，不覆盖 main 新几何或其他微件；位置清除可跨序列化传递", async () => {
    const main = makeStore(), workspace = makeStore();
    connect("main", main); connect("workspace", workspace); await flush();
    // main 的几何回报还在发送队列，工作台同时操作自己的旧快照。
    main.getState().setDesktop("quick-actions", { nx: 0.8, ny: 0.2 });
    main.getState().setDesktop("today-tasks", { visible: true, nx: 0.6 });
    workspace.getState().setDesktop("quick-actions", { visible: true });
    await flush();
    expect(main.getState().widgets.find((w) => w.type === "quick-actions")!.desktop).toMatchObject({ visible: true, nx: 0.8, ny: 0.2 });
    expect(main.getState().widgets.find((w) => w.type === "today-tasks")!.desktop).toMatchObject({ visible: true, nx: 0.6 });
    expect(workspace.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.nx).toBe(0.8);
    workspace.getState().resetDesktopPosition("quick-actions"); await flush();
    const update = bus.sendCommand.mock.calls.at(-1)![0];
    expect(JSON.parse(JSON.stringify(update)).patches[0].desktop).toMatchObject({ nx: null, ny: null });
    expect(main.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.nx).toBeUndefined();
  });

  it("重试与重置位置转交 main，清位置和 resetSeq 合为一份意图", async () => {
    const main = makeStore(), workspace = makeStore();
    connect("main", main); connect("workspace", workspace); await flush();
    workspace.getState().retryDesktop("quick-actions"); await flush();
    expect(main.getState().retryDesktop).toHaveBeenCalledWith("quick-actions");
    main.getState().setDesktop("quick-actions", { nx: 0.5 }); await flush();
    bus.sendCommand.mockClear();
    workspace.getState().resetDesktopPosition("quick-actions"); await flush();
    expect(main.getState().resetDesktopPosition).toHaveBeenCalledWith("quick-actions");
    expect(main.getState().desktopResetSeq["quick-actions"]).toBe(1);
    expect(bus.sendCommand).toHaveBeenCalledTimes(1);
    expect(bus.sendCommand.mock.calls[0][0]).toMatchObject({ kind: "update", resetPositionIds: ["quick-actions"] });
    expect(workspace.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.nx).toBeUndefined();
  });

  it("旧回执不覆盖尚待交付的最新布局；卸载释放两个方向的订阅", async () => {
    const workspace = makeStore();
    connect("workspace", workspace); await flush();
    for (const listener of bus.states) listener({ widgets: defaultWidgetItems(), desktopRuntime: {}, persistError: null });
    workspace.getState().setDesktop("quick-actions", { visible: true }); await flush();
    for (const listener of bus.states) listener({ widgets: defaultWidgetItems(), desktopRuntime: {}, persistError: null, requestId: "old" });
    expect(workspace.getState().widgets.find((w) => w.type === "quick-actions")!.desktop.visible).toBe(true);
    connect("main", makeStore()); await flush();
    for (const stop of stops.splice(0)) stop();
    expect(bus.commands.size).toBe(0); expect(bus.states.size).toBe(0);
  });
});
