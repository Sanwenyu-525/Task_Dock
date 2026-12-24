//! 任务变更跨窗同步：`tasks-changed` 监听注册、引用计数清理与 120ms 节流合并。
//! 单独成文件，避免改动既有 useTasksStore.test.ts 的在途请求竞争用例。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    listTasks: vi.fn(async () => ({ tasks: [], stats: null })),
    taskStats: vi.fn(async () => ({
      pending: 0,
      overdue: 0,
      due_today: 0,
      completed_today: 0,
      next_due_at: null,
    })),
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { listen, type Event } from "@tauri-apps/api/event";
import { listTasks } from "../lib/bridge";
import {
  acquireTaskEvents,
  resetTaskEventsForTest,
  useTasksStore,
} from "./useTasksStore";

const listenMock = vi.mocked(listen);
const listMock = vi.mocked(listTasks);

beforeEach(() => {
  resetTaskEventsForTest();
  vi.clearAllMocks();
  useTasksStore.setState({ tasks: [], loading: false, error: null });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("acquireTaskEvents 注册与清理", () => {
  it("主窗挂载注册一次监听；引用计数内重复挂载不重复注册", async () => {
    const release1 = await acquireTaskEvents();
    const release2 = await acquireTaskEvents();
    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(listenMock).toHaveBeenCalledWith(
      "tasks-changed",
      expect.any(Function),
    );
    release1();
    release2();
  });

  it("全部释放后清理监听；再次挂载重新注册", async () => {
    const release = await acquireTaskEvents();
    release();
    const releaseAgain = await acquireTaskEvents();
    expect(listenMock).toHaveBeenCalledTimes(2);
    releaseAgain();
  });
});

describe("tasks-changed 节流刷新", () => {
  it("120ms 内连续事件只触发一次 refresh", async () => {
    const handlers: Array<(payload: unknown) => void> = [];
    listenMock.mockImplementation((_channel: string, handler: (event: Event<unknown>) => void) => {
      handlers.push((payload: unknown) => handler({ payload } as Event<unknown>));
      return Promise.resolve(() => {});
    });

    await acquireTaskEvents();
    handlers.forEach((handler) => handler({ id: "t1" }));
    handlers.forEach((handler) => handler({ id: "t2" }));
    // 节流窗口内不立即刷新
    expect(listMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(130);
    expect(listMock).toHaveBeenCalledTimes(1);
  });
});
