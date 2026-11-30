// @vitest-environment jsdom
//! 上下文面板 × 工作台真实事件回调：事件 -> 本地失效 -> 固定 intervention 查询。

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  actionsFeed: vi.fn(),
  agentSnapshot: vi.fn(),
  agentCb: null as ((payload: unknown) => void) | null,
  reminderCb: null as (() => void) | null,
  notificationCb: null as (() => void) | null,
  unlisten: vi.fn(),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    actionsFeed: bridge.actionsFeed,
    agentSnapshot: bridge.agentSnapshot,
    actionsOpenSession: vi.fn(),
    fetchTask: vi.fn(),
    onAgentChanged: (cb: (payload: unknown) => void) => {
      bridge.agentCb = cb;
      return Promise.resolve(bridge.unlisten);
    },
    onReminderFired: (cb: () => void) => {
      bridge.reminderCb = cb;
      return Promise.resolve(bridge.unlisten);
    },
    onNotification: (cb: () => void) => {
      bridge.notificationCb = cb;
      return Promise.resolve(bridge.unlisten);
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

import type { ActionFeed, ActionItem, AgentSnapshot } from "../lib/bridge";
import { useActionsStore } from "../store/useActionsStore";
import { useAgentsStore } from "../store/useAgentsStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useTasksStore } from "../store/useTasksStore";
import WorkbenchContextPane from "./WorkbenchContextPane";
import { installWorkbenchLiveSync } from "./workbenchLiveSync";

const feedMock = vi.mocked(bridge.actionsFeed);

function actionItem(id: string, title: string): ActionItem {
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

const snapshot: AgentSnapshot = {
  sources: [],
  instances: [],
  sessions: [],
  runs: [],
  live_summary: {
    active_session_total: 0,
    session_total: 0,
    run_total: 0,
    running: 0,
    waiting: 1,
    failed: 0,
    disconnected: 0,
    sessions_truncated: false,
    runs_truncated: false,
    next_cursor: null,
  },
} as AgentSnapshot;

const props = {
  project: null,
  onOpenProject: vi.fn(),
  onOpenProjectSettings: vi.fn(),
  onOpenDevWorkbench: vi.fn(),
  onOpenTask: vi.fn(),
  onOpenActions: vi.fn(),
  onNotice: vi.fn(),
};

async function settleInitial() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  bridge.agentCb = null;
  bridge.reminderCb = null;
  bridge.notificationCb = null;
  bridge.agentSnapshot.mockResolvedValue(snapshot);
  useSettingsStore.setState({ settings: { workbench_current_task: "" } as never, loadError: null });
  useTasksStore.setState({ tasks: [], loading: false, error: null });
  useAgentsStore.setState({ snapshot: null, snapshotError: null });
  useActionsStore.setState({
    feed: null,
    loading: false,
    error: null,
    lastLoadedAt: 0,
    externalRevision: 0,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("WorkbenchContextPane · 真实窗口事件", () => {
  it("Agent 事件触发固定 intervention 重查，不读行动中心全局 feed", async () => {
    feedMock
      .mockResolvedValueOnce(feed([]))
      .mockResolvedValueOnce(feed([actionItem("intervention:2", "Agent 事件后的待处理")]));
    useActionsStore.setState({ feed: feed([actionItem("run:9", "全局 Feed 旧条目")]) });

    render(<WorkbenchContextPane {...props} />);
    await settleInitial();
    expect(screen.getByText("暂无待处理事件。")).toBeTruthy();

    const live = installWorkbenchLiveSync();
    await live.ready;
    bridge.agentCb?.({ changed: true, states: { waiting: 1 } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(screen.getByText("Agent 事件后的待处理")).toBeTruthy();
    expect(screen.queryByText("全局 Feed 旧条目")).toBeNull();
    expect(feedMock).toHaveBeenCalledTimes(2);
    for (const call of feedMock.mock.calls) {
      expect(call[0]).toEqual({ category: "intervention", include_acked: false, limit: 4 });
    }
    // 同一事件也刷新本地 Agent 快照，不单独建第二条 Store。
    expect(useAgentsStore.getState().snapshot).toEqual(snapshot);
    live.dispose();
  });

  it("Reminder / Notification / 跨窗口确认事件分别触发刷新，且仍查 intervention", async () => {
    feedMock
      .mockResolvedValueOnce(feed([]))
      .mockResolvedValue(feed([actionItem("intervention:3", "事件触发的待处理")]));

    render(<WorkbenchContextPane {...props} />);
    await settleInitial();
    const live = installWorkbenchLiveSync();
    await live.ready;

    bridge.reminderCb?.();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(140);
    });
    expect(feedMock).toHaveBeenCalledTimes(2);

    bridge.notificationCb?.();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(140);
    });
    expect(feedMock).toHaveBeenCalledTimes(3);

    actionEvents.cb?.({ operation: "ack", changed: 1 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(140);
    });
    // 跨窗口失效会先刷新本窗口行动列表（store 自己的 filter），
    // 再由上下文固定查询刷新 intervention；两者都走本地 Store，不共享主窗口内存。
    const fixedCalls = feedMock.mock.calls.filter((call) => call[0]?.limit === 4);
    expect(fixedCalls).toHaveLength(4);
    for (const call of fixedCalls) {
      expect(call[0]).toEqual({ category: "intervention", include_acked: false, limit: 4 });
    }
    expect(screen.getByText("事件触发的待处理")).toBeTruthy();
    live.dispose();
  });

  it("多事件合并只产生一次固定查询，不形成请求风暴", async () => {
    feedMock
      .mockResolvedValueOnce(feed([]))
      .mockResolvedValueOnce(feed([actionItem("intervention:4", "合并后的待处理")]));

    render(<WorkbenchContextPane {...props} />);
    await settleInitial();
    const live = installWorkbenchLiveSync();
    await live.ready;

    act(() => {
      bridge.agentCb?.({ changed: true, states: { waiting: 1 } });
      bridge.reminderCb?.();
      bridge.notificationCb?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(feedMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("合并后的待处理")).toBeTruthy();
    live.dispose();
  });

  it("组件卸载后事件不会继续发起查询", async () => {
    feedMock.mockResolvedValue(feed([]));
    const { unmount } = render(<WorkbenchContextPane {...props} />);
    await settleInitial();
    const live = installWorkbenchLiveSync();
    await live.ready;
    const calls = feedMock.mock.calls.length;

    unmount();
    bridge.reminderCb?.();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(feedMock).toHaveBeenCalledTimes(calls);
    live.dispose();
  });
});
