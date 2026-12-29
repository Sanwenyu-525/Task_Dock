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
  state.read.mockReset();
  state.record.mockReset();
  state.clear.mockReset();
  state.read.mockResolvedValue(["旧关键词"]);
  state.record.mockResolvedValue(["新关键词", "旧关键词"]);
  state.clear.mockResolvedValue([]);
});

afterEach(cleanup);

describe("共享浮层搜索历史命令顺序", () => {
  it("记录未写完时清除：等待旧记录结束，清除后不被迟到记录重新填满", async () => {
    let finishRecord!: (items: string[]) => void;
    state.record.mockImplementationOnce(() => new Promise<string[]>(resolve => { finishRecord = resolve; }));
    const { result } = renderHook(useStartMenuHistory);
    await waitFor(() => expect(result.current.history).toEqual(["旧关键词"]));
    act(() => result.current.record("新关键词"));
    await waitFor(() => expect(state.record).toHaveBeenCalledTimes(1));
    try {
      act(() => result.current.clear());
      await act(async () => {});
      // 尚未持久化上一条记录，清除命令不能抢先并行写整表。
      expect(state.clear).not.toHaveBeenCalled();
      expect(result.current.history).toEqual(["新关键词", "旧关键词"]);
    } finally {
      await act(async () => { finishRecord(["新关键词", "旧关键词"]); });
    }
    await waitFor(() => expect(state.clear).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.history).toEqual([]));
  });

  it("切换开始菜单与搜索面板重挂载时，新的历史读取等待上一面板记录完成", async () => {
    let finishRecord!: (items: string[]) => void;
    state.record.mockImplementationOnce(() => new Promise<string[]>(resolve => { finishRecord = resolve; }));
    state.read.mockResolvedValueOnce(["旧关键词"]).mockResolvedValueOnce(["新关键词", "旧关键词"]);
    const oldPanel = renderHook(useStartMenuHistory);
    await waitFor(() => expect(oldPanel.result.current.history).toEqual(["旧关键词"]));
    act(() => oldPanel.result.current.record("新关键词"));
    await waitFor(() => expect(state.record).toHaveBeenCalledTimes(1));
    oldPanel.unmount();

    const newPanel = renderHook(useStartMenuHistory);
    try {
      await act(async () => {});
      // Flyout菜单与SearchPanel虽重挂载但同WebView；不能读取正在写入的旧历史。
      expect(state.read).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { finishRecord(["新关键词", "旧关键词"]); });
    }
    await waitFor(() => expect(state.read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(newPanel.result.current.history).toEqual(["新关键词", "旧关键词"]));
  });

  it("清除持久化失败时保留旧历史，真实重试成功才显示为空", async () => {
    state.clear.mockRejectedValueOnce(new Error("clear denied"));
    const { result } = renderHook(useStartMenuHistory);
    await waitFor(() => expect(result.current.history).toEqual(["旧关键词"]));
    act(() => result.current.clear());
    await act(async () => {});
    expect(state.clear).toHaveBeenCalledTimes(1);
    expect(result.current.history).toEqual(["旧关键词"]);
    expect(result.current.clearFailed).toBe(true);
    expect(result.current.clearing).toBe(false);

    act(() => result.current.clear());
    await waitFor(() => expect(state.clear).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.history).toEqual([]));
    expect(result.current.clearFailed).toBe(false);
  });

  it("清除进行中保留旧列表；之后发起的新搜索按顺序只记录新的关键词", async () => {
    let finishClear!: (items: string[]) => void;
    state.clear.mockImplementationOnce(() => new Promise<string[]>(resolve => { finishClear = resolve; }));
    state.record.mockResolvedValueOnce(["清除之后"]);
    const { result } = renderHook(useStartMenuHistory);
    await waitFor(() => expect(result.current.history).toEqual(["旧关键词"]));
    act(() => result.current.clear());
    await waitFor(() => expect(state.clear).toHaveBeenCalledTimes(1));
    try {
      expect(result.current.clearing).toBe(true);
      expect(result.current.history).toEqual(["旧关键词"]);
      act(() => result.current.record("清除之后"));
      await act(async () => {});
      expect(state.record).not.toHaveBeenCalled();
    } finally {
      await act(async () => { finishClear([]); });
    }
    await waitFor(() => expect(state.record).toHaveBeenCalledWith("清除之后"));
    await waitFor(() => expect(result.current.history).toEqual(["清除之后"]));
    expect(result.current.clearing).toBe(false);
  });

  it("新面板清除后，旧面板迟到的打开结果不能补写已经清除的关键词", async () => {
    const oldPanel = renderHook(useStartMenuHistory);
    await waitFor(() => expect(oldPanel.result.current.history).toEqual(["旧关键词"]));
    const lateRecord = oldPanel.result.current.record;
    oldPanel.unmount();
    const newPanel = renderHook(useStartMenuHistory);
    await waitFor(() => expect(newPanel.result.current.history).toEqual(["旧关键词"]));
    act(() => newPanel.result.current.clear());
    await waitFor(() => expect(newPanel.result.current.history).toEqual([]));
    act(() => lateRecord("旧面板迟到结果"));
    await act(async () => {});
    expect(state.record).not.toHaveBeenCalled();
    expect(newPanel.result.current.history).toEqual([]);
  });
});
