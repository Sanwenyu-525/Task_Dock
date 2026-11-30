// @vitest-environment jsdom
//! 跨窗口证据：主窗口与工作台是两个独立 Store；主窗口 ack 不会自动改工作台，
//! 只有统一失效事件到达后，工作台才按本地 Store 重新查询并移除旧条目。

import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  actionsFeed: vi.fn(),
  actionsAck: vi.fn(),
  actionsUnack: vi.fn(),
  onAgentChanged: vi.fn(() => Promise.resolve(() => {})),
  onReminderFired: vi.fn(() => Promise.resolve(() => {})),
  onNotification: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return { ...actual, ...bridge };
});

const actionEvents = vi.hoisted(() => ({
  cb: null as ((payload: { operation: "ack" | "unack"; changed: number }) => void) | null,
}));

vi.mock("../lib/actionDataEvents", () => ({
  onActionsDataInvalidated: (
    cb: (payload: { operation: "ack" | "unack"; changed: number }) => void,
  ) => {
    actionEvents.cb = cb;
    return Promise.resolve(() => {});
  },
}));

import type { ActionFeed, ActionItem } from "../lib/bridge";

function item(id: string, title: string): ActionItem {
  return {
    id,
    category: "intervention",
    kind: "failed",
    priority: 1,
    source_id: "src",
    source_name: "Agent A",
    session_external_id: "s1",
    run_row_id: null,
    run_external_id: null,
    task_id: null,
    task_title: null,
    title,
    message: "",
    occurred_at: "2026-11-30T02:00:00Z",
    acked: false,
    authorization_inferred: false,
  };
}

function feed(items: ActionItem[]): ActionFeed {
  return {
    items,
    counts: {
      reminder: 0, notification: 0, running: 0, completed: 0,
      disconnected: 0, history: 0, intervention: items.length, total: items.length,
      failed: 0, authorization: 0, waiting_input: 0,
    },
    coverage: [],
    generated_at: "2026-11-30T02:00:00Z",
    category: "intervention",
    db_total: items.length,
    filtered_total: items.length,
    loaded: items.length,
    has_more: false,
    next_cursor: null,
    enabled: true,
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  actionEvents.cb = null;
  bridge.actionsFeed.mockReset();
  bridge.actionsAck.mockReset();
  bridge.actionsUnack.mockReset();
});

describe("跨窗口 action ack", () => {
  it("主窗口 ack 只改主窗口 Store；失效事件到达后工作台本地查询才移除旧条目", async () => {
    let backendItems: ActionItem[] = [item("intervention:1", "待确认条目")];
    bridge.actionsFeed.mockImplementation(async () => feed(backendItems));

    // 主窗口 Store：旧条目已加载。
    const mainModule = await import("./useActionsStore");
    const main = mainModule.useActionsStore;
    main.setState({ feed: feed(backendItems), externalRevision: 0 });

    // 后端在本窗口 ack 中真实改库：返回 changed=1，之后数据为空。
    bridge.actionsAck.mockImplementation(async () => {
      backendItems = [];
      return 1;
    });
    await main.getState().ack(["intervention:1"]);
    expect(main.getState().feed?.items).toEqual([]);

    // 模拟独立工作台 WebView：重置模块 = 独立 Store 实例，加载的是 ack 之前的旧快照。
    vi.resetModules();
    const workbenchModule = await import("./useActionsStore");
    const workbench = workbenchModule.useActionsStore;
    const stale = feed([item("intervention:1", "待确认条目")]);
    workbench.setState({ feed: stale, externalRevision: 0 });

    // 工作台窗口级订阅：收到 Rust 统一广播后只刷新本窗口。
    const liveModule = await import("../workbench/workbenchLiveSync");
    const live = liveModule.installWorkbenchLiveSync();
    await live.ready;
    expect(workbench.getState().feed?.items).toHaveLength(1);
    expect(actionEvents.cb).toBeTypeOf("function");

    actionEvents.cb?.({ operation: "ack", changed: 1 });
    await vi.waitFor(() => {
      expect(workbench.getState().feed?.items).toEqual([]);
    });
    expect(workbench.getState().externalRevision).toBe(1);
    // 主窗口 Store 已是新结果；工作台是在收到事件后才本地查询，不共享内存。
    expect(main.getState().feed?.items).toEqual([]);
    expect(bridge.actionsFeed).toHaveBeenCalledTimes(2);
    live.dispose();
  });

  it("主窗口 unack 后失效事件让工作台从空列表恢复该条目", async () => {
    let backendItems: ActionItem[] = [];
    bridge.actionsFeed.mockImplementation(async () => feed(backendItems));

    const mainModule = await import("./useActionsStore");
    const main = mainModule.useActionsStore;
    main.setState({ feed: feed([]), externalRevision: 0 });
    bridge.actionsUnack.mockImplementation(async () => {
      backendItems = [item("intervention:1", "撤销后恢复条目")];
      return 1;
    });
    await main.getState().unack(["intervention:1"]);
    expect(main.getState().feed?.items).toHaveLength(1);

    vi.resetModules();
    const workbenchModule = await import("./useActionsStore");
    const workbench = workbenchModule.useActionsStore;
    workbench.setState({ feed: feed([]), externalRevision: 0 });

    const liveModule = await import("../workbench/workbenchLiveSync");
    const live = liveModule.installWorkbenchLiveSync();
    await live.ready;
    expect(workbench.getState().feed?.items).toHaveLength(0);

    actionEvents.cb?.({ operation: "unack", changed: 1 });
    await vi.waitFor(() => {
      expect(workbench.getState().feed?.items.map((i) => i.id)).toEqual(["intervention:1"]);
    });
    expect(workbench.getState().externalRevision).toBe(1);
    live.dispose();
  });
});
