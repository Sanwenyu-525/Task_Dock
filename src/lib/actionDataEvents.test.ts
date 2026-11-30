// @vitest-environment jsdom
//! 行动失效事件契约：只接受带 operation/changed 的合法载荷，非法/零变更丢弃。

import { beforeEach, describe, expect, it, vi } from "vitest";

const eventApi = vi.hoisted(() => ({
  listen: vi.fn(),
  handler: null as ((event: { payload: unknown }) => void) | null,
  stop: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: eventApi.listen,
}));

import {
  ACTIONS_DATA_INVALIDATED_EVENT,
  onActionsDataInvalidated,
} from "./actionDataEvents";

beforeEach(() => {
  eventApi.handler = null;
  eventApi.stop.mockReset();
  eventApi.listen.mockReset().mockImplementation(
    async (name: string, handler: (event: { payload: unknown }) => void) => {
      expect(name).toBe(ACTIONS_DATA_INVALIDATED_EVENT);
      eventApi.handler = handler;
      return eventApi.stop;
    },
  );
});

describe("actions-data-invalidated 契约", () => {
  it("合法 ack/unack 载荷送达订阅方", async () => {
    const cb = vi.fn();
    const stop = await onActionsDataInvalidated(cb);
    eventApi.handler?.({ payload: { operation: "ack", changed: 2 } });
    eventApi.handler?.({ payload: { operation: "unack", changed: 1 } });
    expect(cb.mock.calls).toEqual([
      [{ operation: "ack", changed: 2 }],
      [{ operation: "unack", changed: 1 }],
    ]);
    expect(stop).toBe(eventApi.stop);
  });

  it("非法/零变更载荷不制造刷新", async () => {
    const cb = vi.fn();
    await onActionsDataInvalidated(cb);
    for (const payload of [
      null,
      "ack",
      {},
      { operation: "other", changed: 1 },
      { operation: "ack", changed: 0 },
      { operation: "ack", changed: -1 },
      { operation: "ack", changed: 1.5 },
    ]) {
      eventApi.handler?.({ payload });
    }
    expect(cb).not.toHaveBeenCalled();
  });
});
