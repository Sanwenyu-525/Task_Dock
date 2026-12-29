/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopShellApp, DesktopShellApps } from "../lib/bridge";

const state = vi.hoisted(() => ({ read: vi.fn(), listen: vi.fn() }));
vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return { ...actual, desktopShellApps: state.read, onDesktopShellAppsChanged: state.listen };
});

import { useShellData } from "./useShellData";

function snapshot(names: string[], foreground = ""): DesktopShellApps {
  const apps: DesktopShellApp[] = names.map((name) => ({
    target_id: name,
    display_name: name,
    category: "工具",
    search_keys: [name],
    favorite: true,
    last_used_at: null,
    use_count: 0,
    running: name === foreground,
    is_foreground: name === foreground,
    is_pinned: true,
  }));
  return { dock: apps, pinned: apps, recent: [], all: apps, total_apps: apps.length };
}

beforeEach(() => {
  state.read.mockReset();
  state.listen.mockReset();
  state.read.mockResolvedValue(snapshot(["新固定应用", "编辑器"], "编辑器"));
  state.listen.mockResolvedValue(() => {});
});
afterEach(cleanup);

describe("共享壳层应用清单同步", () => {
  it("apps-changed和手动刷新快照重叠时，只显示最近的固定顺序与运行态", async () => {
    let finishInitial!: (data: DesktopShellApps) => void;
    let finishEvent!: (data: DesktopShellApps) => void;
    let receiveEvent!: () => void;
    const old = snapshot(["旧固定应用", "编辑器"]);
    const middle = snapshot(["编辑器", "旧固定应用"], "旧固定应用");
    const latest = snapshot(["新固定应用", "编辑器"], "编辑器");
    state.listen.mockImplementation(async (handler) => { receiveEvent = handler; return () => {}; });
    state.read.mockImplementationOnce(() => new Promise<DesktopShellApps>(resolve => { finishInitial = resolve; }));
    state.read.mockImplementationOnce(() => new Promise<DesktopShellApps>(resolve => { finishEvent = resolve; }));
    state.read.mockResolvedValueOnce(latest);

    const hook = renderHook(useShellData);
    await waitFor(() => expect(state.read).toHaveBeenCalledTimes(1));
    act(() => receiveEvent());
    await waitFor(() => expect(state.read).toHaveBeenCalledTimes(2));
    await act(async () => { await hook.result.current.refresh(); });
    expect(hook.result.current.data).toEqual(latest);
    await act(async () => { finishEvent(middle); finishInitial(old); });
    expect(hook.result.current.data).toEqual(latest);
    expect(hook.result.current.data?.dock.map(app => app.target_id)).toEqual(["新固定应用", "编辑器"]);
    expect(hook.result.current.data?.dock.find(app => app.is_foreground)?.target_id).toBe("编辑器");
    expect(hook.result.current.loading).toBe(false);
  });

  it("新快照成功后拒绝旧请求失败的错误态，不因过期回读显示错误", async () => {
    let failInitial!: (error: Error) => void;
    state.read.mockImplementationOnce(() => new Promise<DesktopShellApps>((_resolve, reject) => { failInitial = reject; }));
    const latest = snapshot(["新固定应用"], "新固定应用");
    state.read.mockResolvedValueOnce(latest);
    const hook = renderHook(useShellData);
    await waitFor(() => expect(state.read).toHaveBeenCalledTimes(1));
    await act(async () => { await hook.result.current.refresh(); });
    await act(async () => { failInitial(new Error("过期读取失败")); });
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.data).toEqual(latest);
  });

  it("卸载后忽略上一面板迟到事件，释放旧监听并让新实例独立回读", async () => {
    let finishListener!: (unlisten: () => void) => void;
    let oldEvent!: () => void;
    const unlisten = vi.fn();
    state.listen.mockImplementationOnce((handler) => {
      oldEvent = handler;
      return new Promise<() => void>(resolve => { finishListener = resolve; });
    });
    const old = renderHook(useShellData);
    old.unmount();
    const before = state.read.mock.calls.length;
    try {
      act(() => oldEvent());
      expect(state.read).toHaveBeenCalledTimes(before);
    } finally {
      await act(async () => { finishListener(unlisten); });
    }
    expect(unlisten).toHaveBeenCalledTimes(1);
    const latest = snapshot(["新实例"], "新实例");
    state.read.mockResolvedValueOnce(latest);
    const newHook = renderHook(useShellData);
    await waitFor(() => expect(newHook.result.current.data).toEqual(latest));
  });

  it("监听注册完成前收到广播时，以该次回读初始化而不重复发起首屏请求", async () => {
    let finishListener!: (unlisten: () => void) => void;
    let receiveEvent!: () => void;
    const unlisten = vi.fn();
    state.listen.mockImplementationOnce((handler) => {
      receiveEvent = handler;
      return new Promise<() => void>(resolve => { finishListener = resolve; });
    });
    const latest = snapshot(["新应用"]);
    state.read.mockResolvedValueOnce(latest);
    const hook = renderHook(useShellData);
    expect(state.read).not.toHaveBeenCalled();
    await act(async () => { receiveEvent(); });
    expect(hook.result.current.data).toEqual(latest);
    await act(async () => { finishListener(unlisten); });
    expect(state.read).toHaveBeenCalledTimes(1);
    hook.unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("监听失败仍能首次回读，当前请求失败保留已读数据且支持重试", async () => {
    const initial = snapshot(["初始应用"]);
    const latest = snapshot(["更新应用"], "更新应用");
    state.listen.mockRejectedValueOnce(new Error("监听不可用"));
    state.read.mockResolvedValueOnce(initial);
    state.read.mockRejectedValueOnce(new Error("当前读取失败"));
    state.read.mockResolvedValueOnce(latest);
    const hook = renderHook(useShellData);
    await waitFor(() => expect(hook.result.current.data).toEqual(initial));
    expect(hook.result.current.loading).toBe(false);
    await act(async () => { await hook.result.current.refresh(); });
    expect(hook.result.current.data).toEqual(initial);
    expect(hook.result.current.error).toBe("Error: 当前读取失败");
    await act(async () => { await hook.result.current.refresh(); });
    expect(hook.result.current.data).toEqual(latest);
    expect(hook.result.current.error).toBeNull();
  });
});

describe("固定动作只读确认必须是本次已接纳的真实快照", () => {
  it("同一read请求返回其真实快照，兼容原refresh void，不重复读", async() => {
    const hook=renderHook(useShellData);
    await waitFor(()=>expect(hook.result.current.data).not.toBeNull());
    const next={...snapshot(["新固定项"]),pin_source:"shell_complete" as const};
    state.read.mockResolvedValueOnce(next);
    let returned:DesktopShellApps|null=null;
    await act(async()=>{returned=await hook.result.current.refreshSnapshot()});
    expect(returned).toEqual(next);
    expect(hook.result.current.data).toEqual(next);
    expect(state.read).toHaveBeenCalledTimes(2);
    state.read.mockResolvedValueOnce(next);
    let legacy:unknown="unused";
    await act(async()=>{legacy=await hook.result.current.refresh()});
    expect(legacy).toBeUndefined();
    expect(state.read).toHaveBeenCalledTimes(3);
  });

  it("明确刷新失败返回null且保留最后确认数据，不能用旧Complete冒充回读", async()=>{
    const initial={...snapshot(["旧固定项"]),pin_source:"shell_complete" as const};
    state.read.mockResolvedValueOnce(initial);
    const hook=renderHook(useShellData);
    await waitFor(()=>expect(hook.result.current.data).toEqual(initial));
    state.read.mockRejectedValueOnce(new Error("READ_FAILED"));
    let returned:DesktopShellApps|null=initial;
    await act(async()=>{returned=await hook.result.current.refreshSnapshot()});
    expect(returned).toBeNull();
    expect(hook.result.current.data).toEqual(initial);
    expect(hook.result.current.error).toBe("Error: READ_FAILED");
  });

  it("旧Complete回读在更新Partial之后及卸载后到达均返回null，不授予原生写权限", async()=>{
    const hook=renderHook(useShellData);
    await waitFor(()=>expect(hook.result.current.data).not.toBeNull());
    let resolveOld!:(data:DesktopShellApps)=>void;
    state.read.mockImplementationOnce(()=>new Promise<DesktopShellApps>(resolve=>{resolveOld=resolve}));
    const older=hook.result.current.refreshSnapshot();
    const newest={...snapshot(["当前部分列表"]),pin_source:"shell_partial" as const};
    state.read.mockResolvedValueOnce(newest);
    let returned:DesktopShellApps|null=null;
    await act(async()=>{returned=await hook.result.current.refreshSnapshot()});
    expect(returned).toEqual(newest);
    await act(async()=>resolveOld({...snapshot(["旧完整列表"]),pin_source:"shell_complete"}));
    expect(await older).toBeNull();
    expect(hook.result.current.data).toEqual(newest);
    const refresh=hook.result.current.refreshSnapshot;
    hook.unmount();
    const before=state.read.mock.calls.length;
    expect(await refresh()).toBeNull();
    expect(state.read).toHaveBeenCalledTimes(before);
  });
});
