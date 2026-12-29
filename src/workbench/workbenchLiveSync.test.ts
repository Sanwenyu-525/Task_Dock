// @vitest-environment jsdom
//! 工作台窗口级实时订阅：真实事件回调 -> 本地 Agent/行动刷新，不建第二套 Store。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nativeWindow = vi.hoisted(() => ({
  minimized: false,
  visible: true,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMinimized: () => Promise.resolve(nativeWindow.minimized),
    isVisible: () => Promise.resolve(nativeWindow.visible),
  }),
}));

const bridge = vi.hoisted(() => ({
  agentSnapshot: vi.fn(),
  actionsFeed: vi.fn(),
  unlisten: vi.fn(),
  agentCb: null as ((payload: unknown) => void) | null,
  reminderCb: null as (() => void) | null,
  notificationCb: null as (() => void) | null,
  agentSubscribeFails: false,
}));

vi.mock("../lib/bridge", async () => {
  // Exercise the real production payload parser, without loading the complete
  // application IPC barrel into the first timed event-delivery test.
  const { normalizeAgentChangedPayload } = await import("../lib/bridge/agents");
  return {
    normalizeAgentChangedPayload,
    agentSnapshot: bridge.agentSnapshot,
    actionsFeed: bridge.actionsFeed,
    onAgentChanged: (cb: (payload: unknown) => void) => {
      bridge.agentCb = cb;
      return bridge.agentSubscribeFails
        ? Promise.reject(new Error("agent listen failed"))
        : Promise.resolve(bridge.unlisten);
    },
    onReminderFired: (cb: () => void) => {
      bridge.reminderCb = cb;
      return Promise.resolve(() => bridge.unlisten());
    },
    onNotification: (cb: () => void) => {
      bridge.notificationCb = cb;
      return Promise.resolve(() => bridge.unlisten());
    },
  };
});

const actionEvents = vi.hoisted(() => ({
  cb: null as ((payload: { operation: "ack" | "unack"; changed: number }) => void) | null,
  unlisten: vi.fn(),
}));

vi.mock("../lib/actionDataEvents", () => ({
  onActionsDataInvalidated: (
    cb: (payload: { operation: "ack" | "unack"; changed: number }) => void,
  ) => {
    actionEvents.cb = cb;
    return Promise.resolve(actionEvents.unlisten);
  },
}));

const OLD_SNAPSHOT = { sources: [], instances: [], sessions: [], runs: [] } as never;
const NEW_SNAPSHOT = { sources: [{ id: "new" }], instances: [], sessions: [], runs: [] } as never;

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
}

function feed(items: Array<Record<string, unknown>> = []) {
  return {
    items,
    counts: { total: items.length, intervention: items.length },
    coverage: [],
    generated_at: "2026-11-30T00:00:00Z",
    category: "intervention",
    db_total: items.length,
    filtered_total: items.length,
    loaded: items.length,
    has_more: false,
    next_cursor: null,
    enabled: true,
  };
}

async function boot() {
  const agentsModule = await import("../store/useAgentsStore");
  const actionsModule = await import("../store/useActionsStore");
  const liveModule = await import("./workbenchLiveSync");
  agentsModule.useAgentsStore.setState({ snapshot: OLD_SNAPSHOT, snapshotError: null });
  actionsModule.useActionsStore.setState({
    feed: null,
    loading: false,
    error: null,
    lastLoadedAt: 0,
    externalRevision: 0,
  });
  return { ...agentsModule, ...actionsModule, liveModule };
}

let fixture: Awaited<ReturnType<typeof boot>>;
let detachTestListeners: () => void;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  bridge.agentSnapshot.mockReset();
  bridge.actionsFeed.mockReset();
  bridge.unlisten.mockReset();
  actionEvents.unlisten.mockReset();
  bridge.agentCb = null;
  bridge.reminderCb = null;
  bridge.notificationCb = null;
  bridge.agentSubscribeFails = false;
  bridge.agentSnapshot.mockResolvedValue(NEW_SNAPSHOT);
  bridge.actionsFeed.mockResolvedValue(feed());
  nativeWindow.minimized = false;
  nativeWindow.visible = true;
  setVisibility("visible");
  // resetModules gives every test a new store. Its module-lifetime visibility
  // listener belongs to THIS jsdom fixture and must not survive into the next.
  const registrations = vi.spyOn(document, "addEventListener");
  detachTestListeners = () => {
    for (const [name, listener, options] of registrations.mock.calls) {
      if (name === "visibilitychange") document.removeEventListener(name, listener, options);
    }
    registrations.mockRestore();
  };
  fixture = await boot();
});

afterEach(() => {
  detachTestListeners();
  vi.clearAllTimers();
  vi.useRealTimers();
  setVisibility("visible");
});

describe("workbenchLiveSync · Agent 事件", () => {
  it("真实 agent-changed 回调触发本地快照重读并替换旧快照", async () => {
    const { useAgentsStore, liveModule } = fixture;
    const live = liveModule.installWorkbenchLiveSync();
    await live.ready;

    bridge.agentCb?.({ changed: true, states: { waiting: 1 } });
    await vi.advanceTimersByTimeAsync(120);

    expect(bridge.agentSnapshot).toHaveBeenCalledTimes(1);
    expect(useAgentsStore.getState().snapshot).toEqual(NEW_SNAPSHOT);
    expect(useAgentsStore.getState().snapshotError).toBeNull();
    live.dispose();
  });

  it("多个 Agent 事件只安排一次快照，不产生请求风暴", async () => {
    const { getAgentRefreshMetrics, liveModule } = fixture;
    const live = liveModule.installWorkbenchLiveSync();
    await live.ready;

    for (let i = 0; i < 100; i += 1) {
      bridge.agentCb?.({ changed: true, states: { waiting: 1 } });
    }
    await vi.advanceTimersByTimeAsync(120);

    expect(bridge.agentSnapshot).toHaveBeenCalledTimes(1);
    expect(getAgentRefreshMetrics().coalesced).toBe(99);
    live.dispose();
  });

  it("读取失败保留旧快照并提示过期，恢复后重读并清除错误", async () => {
    bridge.agentSnapshot
      .mockRejectedValueOnce(new Error("agent snapshot timeout"))
      .mockResolvedValueOnce(NEW_SNAPSHOT);
    const { useAgentsStore, liveModule } = fixture;
    const live = liveModule.installWorkbenchLiveSync();
    await live.ready;

    bridge.agentCb?.({ changed: true, states: { failed: 1 } });
    await vi.advanceTimersByTimeAsync(120);
    expect(useAgentsStore.getState().snapshot).toEqual(OLD_SNAPSHOT);
    expect(useAgentsStore.getState().snapshotError).toBe("agent snapshot timeout");

    // 失败退避 1s 后重读；成功必须换新快照并清除错误。
    await vi.advanceTimersByTimeAsync(1200);
    expect(bridge.agentSnapshot).toHaveBeenCalledTimes(2);
    expect(useAgentsStore.getState().snapshot).toEqual(NEW_SNAPSHOT);
    expect(useAgentsStore.getState().snapshotError).toBeNull();
    live.dispose();
  });

  it("监听初始化失败可见，其余订阅继续；卸载释放全部监听", async () => {
    bridge.agentSubscribeFails = true;
    const errors: Array<[string, string]> = [];
    const { useActionsStore, liveModule } = fixture;
    const live = liveModule.installWorkbenchLiveSync({
      onError: (channel, message) => errors.push([channel, message]),
    });
    await live.ready;

    expect(errors).toEqual([["agent-changed", "agent listen failed"]]);
    // Agent 订阅失败不影响 Reminder/Notification 与行动失效订阅。
    bridge.reminderCb?.();
    bridge.notificationCb?.();
    actionEvents.cb?.({ operation: "ack", changed: 1 });
    await vi.advanceTimersByTimeAsync(10);
    expect(useActionsStore.getState().externalRevision).toBe(3);

    live.dispose();
    // 2 个成功订阅 + 1 个失败订阅（未返回 unlisten）；dispose 只释放成功注册的监听。
    expect(bridge.unlisten).toHaveBeenCalledTimes(2);
    expect(actionEvents.unlisten).toHaveBeenCalledTimes(1);

    bridge.reminderCb?.();
    expect(useActionsStore.getState().externalRevision).toBe(3);
  });
});

describe("workbenchLiveSync · 行动与可见性", () => {
  it("Reminder / Notification / 跨窗口失效都会推进本地行动版本", async () => {
    const { useActionsStore, liveModule } = fixture;
    const live = liveModule.installWorkbenchLiveSync();
    await live.ready;

    bridge.reminderCb?.();
    bridge.notificationCb?.();
    actionEvents.cb?.({ operation: "unack", changed: 1 });
    await vi.advanceTimersByTimeAsync(10);
    expect(useActionsStore.getState().externalRevision).toBe(3);
    // 跨窗口 ack/unack 失效要求完整列表刷新，而不是只更新计数。
    expect(bridge.actionsFeed).toHaveBeenCalled();
    for (const call of bridge.actionsFeed.mock.calls) {
      expect(call[0]).toMatchObject({ category: "intervention", include_acked: false });
    }
    live.dispose();
  });

  it("窗口隐藏时只记脏，恢复可见后补一次刷新", async () => {
    const { useAgentsStore, useActionsStore, liveModule } = fixture;
    const live = liveModule.installWorkbenchLiveSync();
    await live.ready;

    setVisibility("hidden");
    bridge.agentCb?.({ changed: true, states: { waiting: 1 } });
    bridge.reminderCb?.();
    actionEvents.cb?.({ operation: "ack", changed: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(useActionsStore.getState().externalRevision).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(bridge.agentSnapshot).not.toHaveBeenCalled();

    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(useActionsStore.getState().externalRevision).toBe(1);
    await vi.advanceTimersByTimeAsync(120);
    expect(bridge.agentSnapshot).toHaveBeenCalledTimes(1);
    expect(useAgentsStore.getState().snapshot).toEqual(NEW_SNAPSHOT);
    live.dispose();
  });

  it("原生窗口最小化时暂停，恢复后只补刷一次", async () => {
    const { useAgentsStore, useActionsStore, liveModule } = fixture;
    const live = liveModule.installWorkbenchLiveSync();
    await live.ready;

    nativeWindow.minimized = true;
    bridge.agentCb?.({ changed: true, states: { waiting: 1 } });
    bridge.reminderCb?.();
    actionEvents.cb?.({ operation: "ack", changed: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(useActionsStore.getState().externalRevision).toBe(0);

    // 隐藏期间最多每秒探测窗口状态，不读取业务数据。
    await vi.advanceTimersByTimeAsync(5000);
    expect(bridge.agentSnapshot).not.toHaveBeenCalled();
    expect(bridge.actionsFeed).not.toHaveBeenCalled();

    nativeWindow.minimized = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(useActionsStore.getState().externalRevision).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(bridge.agentSnapshot).toHaveBeenCalledTimes(1);
    expect(useAgentsStore.getState().snapshot).toEqual(NEW_SNAPSHOT);
    live.dispose();
  });
});
