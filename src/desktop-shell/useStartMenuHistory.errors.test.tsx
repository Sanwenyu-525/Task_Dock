/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ read: vi.fn(), record: vi.fn(), clear: vi.fn() }));
vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    desktopShellSearchHistory: state.read,
    desktopShellRecordSearch: state.record,
    desktopShellClearSearchHistory: state.clear,
  };
});
import { useStartMenuHistory } from "./useStartMenuHistory";

beforeEach(() => {
  state.read.mockReset().mockResolvedValue(["旧关键词"]);
  state.record.mockReset().mockResolvedValue(["新关键词", "旧关键词"]);
  state.clear.mockReset().mockResolvedValue([]);
});
afterEach(cleanup);

describe("搜索历史读取与记录失败", () => {
  it("首次无法核实任何历史时显示读取失败，显式重读成功才能确认历史", async () => {
    state.read.mockRejectedValueOnce(new Error("fixture read error"));
    const hook = renderHook(useStartMenuHistory);
    await waitFor(() => expect(hook.result.current.readFailed).toBe(true));
    expect(hook.result.current.reading).toBe(false);
    expect(state.read).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.retryRead());
    await waitFor(() => expect(hook.result.current.history).toEqual(["旧关键词"]));
    expect(hook.result.current.readFailed).toBe(false);
    expect(state.read).toHaveBeenCalledTimes(2);
  });

  it("旧面板的延迟记录失败跨重挂载仍保留已确认值，只有用户重试才重新写入", async () => {
    let fail!: (cause: Error) => void;
    state.record.mockImplementationOnce(() => new Promise<string[]>((_resolve, reject) => { fail = reject; }));
    const oldPanel = renderHook(useStartMenuHistory);
    await waitFor(() => expect(oldPanel.result.current.history).toEqual(["旧关键词"]));
    act(() => oldPanel.result.current.record("新关键词"));
    await waitFor(() => expect(state.record).toHaveBeenCalledTimes(1));
    oldPanel.unmount();
    const newPanel = renderHook(useStartMenuHistory);
    await act(async () => { fail(new Error("fixture record error")); });
    await waitFor(() => expect(newPanel.result.current.recordFailed).toBe(true));
    expect(newPanel.result.current.history).toEqual(["旧关键词"]);
    expect(state.record).toHaveBeenCalledTimes(1);
    act(() => newPanel.result.current.retryRecord());
    await waitFor(() => expect(newPanel.result.current.history).toEqual(["新关键词", "旧关键词"]));
    expect(newPanel.result.current.recordFailed).toBe(false);
    expect(state.record).toHaveBeenCalledTimes(2);
    expect(state.record).toHaveBeenLastCalledWith("新关键词");
  });

  it("清除成功会使失败记录重试过期，随后重读失败也不能复活旧快照", async () => {
    state.record.mockRejectedValueOnce(new Error("fixture record error"));
    const first = renderHook(useStartMenuHistory);
    await waitFor(() => expect(first.result.current.history).toEqual(["旧关键词"]));
    act(() => first.result.current.record("不应复活的关键词"));
    await waitFor(() => expect(first.result.current.recordFailed).toBe(true));
    const staleRetry = first.result.current.retryRecord;
    first.unmount();

    const next = renderHook(useStartMenuHistory);
    await waitFor(() => expect(next.result.current.history).toEqual(["旧关键词"]));
    act(() => next.result.current.clear());
    await waitFor(() => expect(next.result.current.history).toEqual([]));
    expect(next.result.current.recordFailed).toBe(false);
    // 旧面板留下的回调无法恢复清除前失败的关键词。
    act(() => staleRetry());
    await act(async () => {});
    expect(state.record).toHaveBeenCalledTimes(1);
    next.unmount();
    state.read.mockRejectedValueOnce(new Error("fixture read error after clear"));
    const reopened = renderHook(useStartMenuHistory);
    await waitFor(() => expect(reopened.result.current.readFailed).toBe(true));
    expect(reopened.result.current.history).toEqual([]);
    expect(reopened.result.current.recordFailed).toBe(false);
  });
});
