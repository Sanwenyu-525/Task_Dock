/**
 * @vitest-environment jsdom
 */
//! 关闭探测应答：收到 `workbench-close-probe` 用同一 seq 回执；非法载荷忽略；
//! 回执失败静默（窗口销毁期间 IPC 失败是预期，不写诊断不报错）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listenMock = vi.fn();
const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { installWorkbenchCloseProbe, WORKBENCH_CLOSE_PROBE_EVENT } from "./workbenchCloseProbe";

let handler: ((event: { payload: unknown }) => void) | null = null;

beforeEach(() => {
  handler = null;
  listenMock.mockReset().mockImplementation(
    async (event: string, cb: (e: { payload: unknown }) => void) => {
      expect(event).toBe(WORKBENCH_CLOSE_PROBE_EVENT);
      handler = cb;
      return () => {};
    },
  );
  invokeMock.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("workbenchCloseProbe", () => {
  it("收到探测后按 seq 回执 workbench_close_probe_ack", async () => {
    const stop = await installWorkbenchCloseProbe();
    expect(typeof stop).toBe("function");
    handler?.({ payload: { seq: 7 } });
    expect(invokeMock).toHaveBeenCalledWith("workbench_close_probe_ack", { seq: 7 });
  });

  it("非法载荷不回执", async () => {
    await installWorkbenchCloseProbe();
    handler?.({ payload: null });
    handler?.({ payload: { seq: "x" } });
    handler?.({ payload: {} });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("回执失败不抛出（窗口销毁期间 IPC 失败是预期）", async () => {
    invokeMock.mockRejectedValue(new Error("ipc gone"));
    await installWorkbenchCloseProbe();
    expect(() => handler?.({ payload: { seq: 3 } })).not.toThrow();
    await Promise.resolve();
  });
});