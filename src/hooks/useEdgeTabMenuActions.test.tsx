//! 极简标签右键菜单的动作桥。
//!
//! 契约：菜单只发命令，主窗引擎执行 —— 这里锁定
//! 1. 三类动作分别落到 `restoreTab({ reveal: true })` / `formSwitch("full")` / `undock()`；
//! 2. **只有事务真实成功才回 ok**：入口缺失、事务失败、异常都返回失败原因；
//! 3. 事件带请求 id 时把结果回传 `tab_menu_action_result`，重复 id 不执行两次；
//! 4. 订阅在卸载时成对释放；
//! 5. **卸载不吞在途回执**：undock/full 成功本身会切走本桥所在视图（胶囊
//!    相位结束 → App 卸载 CapsuleDock），回执必须照常送达，否则后端等满
//!    超时按失败上报，菜单在已成功切换的窗口上卡住不消失。

// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const unlisten = vi.fn();
let handler: ((event: { payload: unknown }) => void) | null = null;
const openWorkbenchHome = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_event: string, cb: (event: { payload: unknown }) => void) => {
    handler = cb;
    return unlisten;
  }),
}));
vi.mock("../lib/errors", () => ({
  invokeCommand: vi.fn(async () => true),
}));
vi.mock("../lib/workbenchNav", () => ({
  openWorkbenchHome: (...a: unknown[]) => openWorkbenchHome(...a),
}));

import {
  runTabMenuAction,
  useEdgeTabMenuActions,
  TAB_MENU_ACTION_EVENT,
  TAB_MENU_RESULT_COMMAND,
} from "./useEdgeTabMenuActions";
import { listen } from "@tauri-apps/api/event";
import { invokeCommand } from "../lib/errors";
import { useEdgeSnapStore } from "../store/useEdgeSnapStore";

const invokeMock = vi.mocked(invokeCommand);

describe("runTabMenuAction", () => {
  const restoreTab = vi.fn(async () => true);
  const formSwitch = vi.fn(async () => true);
  const undock = vi.fn(async () => true);

  beforeEach(() => {
    openWorkbenchHome.mockReset();
    openWorkbenchHome.mockResolvedValue({ status: "succeeded" });
    restoreTab.mockReset();
    formSwitch.mockReset();
    undock.mockReset();
    restoreTab.mockResolvedValue(true);
    formSwitch.mockResolvedValue(true);
    undock.mockResolvedValue(true);
    useEdgeSnapStore.setState({ restoreTab, formSwitch, undock });
  });

  it("expand：恢复轨道并展开面板（同一事务入口）", async () => {
    await expect(runTabMenuAction("expand")).resolves.toEqual({ ok: true });
    expect(restoreTab).toHaveBeenCalledTimes(1);
    expect(restoreTab).toHaveBeenCalledWith({ reveal: true });
    expect(formSwitch).not.toHaveBeenCalled();
  });

  it("full：旧完整面板动作打开唯一工作台", async () => {
    await expect(runTabMenuAction("full")).resolves.toEqual({ ok: true });
    expect(formSwitch).not.toHaveBeenCalled();
    expect(openWorkbenchHome).toHaveBeenCalledWith({ timeoutMs: 7000 });
    expect(restoreTab).not.toHaveBeenCalled();
  });

  it("undock：走既有解除吸附事务", async () => {
    await expect(runTabMenuAction("undock")).resolves.toEqual({ ok: true });
    expect(undock).toHaveBeenCalledTimes(1);
  });

  it("workbench：直达唯一工作台，succeeded/pending 回 ok，failed 回真实原因", async () => {
    // 形态收敛（2026-11-14）：托盘/悬浮栏「打开完整工作台」共用本通道。
    openWorkbenchHome.mockReset();
    openWorkbenchHome.mockResolvedValue({ status: "succeeded" });
    await expect(runTabMenuAction("workbench")).resolves.toEqual({ ok: true });
    // 初始回执上限 7 秒，略小于后端 8 秒转发超时：先给出可读失败原因。
    expect(openWorkbenchHome).toHaveBeenCalledWith({ timeoutMs: 7000 });

    // pending = 工作台已弹出草稿确认条（窗口已就绪），按成功回执，菜单收起。
    openWorkbenchHome.mockResolvedValue({ status: "pending" });
    await expect(runTabMenuAction("workbench")).resolves.toEqual({ ok: true });

    openWorkbenchHome.mockResolvedValue({ status: "failed", error: "工作台导航失败" });
    await expect(runTabMenuAction("workbench")).resolves.toEqual({
      ok: false,
      error: "工作台导航失败",
    });
    expect(restoreTab).not.toHaveBeenCalled();
    expect(formSwitch).not.toHaveBeenCalled();
    expect(undock).not.toHaveBeenCalled();
  });

  it("事务返回 false 时回传可重试的失败原因（不假装成功）", async () => {
    restoreTab.mockResolvedValue(false);
    const r = await runTabMenuAction("expand");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("展开失败");

    openWorkbenchHome.mockResolvedValue({ status: "failed", error: "工作台打开失败" });
    expect((await runTabMenuAction("full")).ok).toBe(false);

    undock.mockResolvedValue(false);
    const u = await runTabMenuAction("undock");
    expect(u.ok).toBe(false);
    expect(u.error).toContain("退出吸附失败");
  });

  it("事务抛异常时回传失败，不产生未处理的 rejection", async () => {
    restoreTab.mockRejectedValue(new Error("boom"));
    const r = await runTabMenuAction("expand");
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("引擎未注入时返回失败（不静默假装成功）", async () => {
    useEdgeSnapStore.setState({ restoreTab: null, formSwitch: null, undock: null });
    for (const action of ["expand", "undock"]) {
      const r = await runTabMenuAction(action);
      expect(r.ok).toBe(false);
      expect(r.error).toContain("窗口引擎未就绪");
    }
  });

  it("未知动作不做任何事", async () => {
    const r = await runTabMenuAction("quit");
    expect(r.ok).toBe(false);
    expect(restoreTab).not.toHaveBeenCalled();
    expect(formSwitch).not.toHaveBeenCalled();
    expect(undock).not.toHaveBeenCalled();
  });
});

describe("useEdgeTabMenuActions", () => {
  beforeEach(() => {
    handler = null;
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(true);
    unlisten.mockReset();
    useEdgeSnapStore.setState({
      restoreTab: vi.fn(async () => true),
      formSwitch: vi.fn(async () => true),
      undock: vi.fn(async () => true),
    });
  });

  afterEach(() => {
    cleanup();
    handler = null;
  });

  it("订阅 edge-tab-action，执行后回传真实结果，卸载时释放", async () => {
    const restoreTab = vi.fn(async () => true);
    useEdgeSnapStore.setState({ restoreTab });
    const view = renderHook(() => useEdgeTabMenuActions());

    expect(listen).toHaveBeenCalledWith(TAB_MENU_ACTION_EVENT, expect.any(Function));
    await Promise.resolve();
    expect(handler).not.toBeNull();

    handler?.({ payload: { id: 41, action: "expand" } });
    await vi.waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(TAB_MENU_RESULT_COMMAND, {
        id: 41,
        ok: true,
        error: null,
      }),
    );
    expect(restoreTab).toHaveBeenCalledWith({ reveal: true });

    view.unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("动作成功导致卸载（undock/full 切走胶囊视图）时仍回执，不吞结果", async () => {
    let releaseUndock: (ok: boolean) => void = () => {};
    const undock = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          releaseUndock = resolve;
        }),
    );
    useEdgeSnapStore.setState({ undock });
    const view = renderHook(() => useEdgeTabMenuActions());
    await Promise.resolve();

    handler?.({ payload: { id: 43, action: "undock" } });
    // 事务在途时组件卸载：真实序列是 undock 成功 → 相位切到 free → App 卸载
    // CapsuleDock（本桥所在组件），卸载先于回执。 disposed 后回执仍必须送达，
    // 否则后端只能等满超时按失败上报，菜单在已成功的窗口上卡住。
    await Promise.resolve();
    view.unmount();
    releaseUndock(true);

    await vi.waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(TAB_MENU_RESULT_COMMAND, {
        id: 43,
        ok: true,
        error: null,
      }),
    );
  });

  it("事务失败时回执 ok=false + 原因（菜单保留并显示反馈）", async () => {
    const restoreTab = vi.fn(async () => false);
    useEdgeSnapStore.setState({ restoreTab });
    renderHook(() => useEdgeTabMenuActions());
    await Promise.resolve();

    handler?.({ payload: { id: 42, action: "expand" } });
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalled());
    const args = invokeMock.mock.calls[0][1] as Record<string, unknown>;
    expect(args.id).toBe(42);
    expect(args.ok).toBe(false);
    expect(String(args.error)).toContain("展开失败");
  });

  it("重复/迟到 id 不重复执行", async () => {
    const restoreTab = vi.fn(async () => true);
    useEdgeSnapStore.setState({ restoreTab });
    renderHook(() => useEdgeTabMenuActions());
    await Promise.resolve();

    handler?.({ payload: { id: 7, action: "expand" } });
    await vi.waitFor(() => expect(restoreTab).toHaveBeenCalledTimes(1));
    handler?.({ payload: { id: 7, action: "expand" } });
    handler?.({ payload: { id: 6, action: "expand" } });
    await Promise.resolve();

    expect(restoreTab).toHaveBeenCalledTimes(1);
  });

  it("旧版纯字符串载荷可执行但不回执（没有请求 id）", async () => {
    const restoreTab = vi.fn(async () => true);
    useEdgeSnapStore.setState({ restoreTab });
    renderHook(() => useEdgeTabMenuActions());
    await Promise.resolve();

    handler?.({ payload: "expand" });
    await vi.waitFor(() => expect(restoreTab).toHaveBeenCalledTimes(1));
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("非法对象载荷（缺 id/action）不执行", async () => {
    const restoreTab = vi.fn(async () => true);
    useEdgeSnapStore.setState({ restoreTab });
    renderHook(() => useEdgeTabMenuActions());
    await Promise.resolve();

    handler?.({ payload: { action: "expand" } });
    handler?.({ payload: { id: 9 } });
    handler?.({ payload: null });
    await Promise.resolve();

    expect(restoreTab).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("订阅首次失败后有界退避重试并成功订阅（启动竞态不再静默失效）", async () => {
    const listenMock = vi.mocked(listen);
    const restoreTab = vi.fn(async () => true);
    useEdgeSnapStore.setState({ restoreTab });
    listenMock.mockRejectedValueOnce(new Error("ipc not ready"));
    vi.useFakeTimers();
    try {
      const { unmount } = renderHook(() => useEdgeTabMenuActions());
      // 第一次订阅被拒绝：microtask 冲刷后调度 400ms 重试
      await vi.advanceTimersByTimeAsync(0);
      expect(handler).toBeNull();
      await vi.advanceTimersByTimeAsync(400);
      // 重试成功（回落到工厂默认实现）：handler 可用，事件可执行并回执
      handler?.({ payload: { id: 31, action: "expand" } });
      await vi.waitFor(() => expect(restoreTab).toHaveBeenCalledTimes(1));
      unmount();
      expect(unlisten).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("listen 启动期挂起：超时判失败并重试，迟到兑现的旧订阅被释放", async () => {
    const listenMock = vi.mocked(listen);
    listenMock.mockClear();
    const restoreTab = vi.fn(async () => true);
    useEdgeSnapStore.setState({ restoreTab });
    // 第一次尝试永久挂起（启动竞态）；重试回落到默认实现（成功订阅）。
    listenMock.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    try {
      renderHook(() => useEdgeTabMenuActions());
      // 2s 超时判失败 → 400ms 后重试成功
      await vi.advanceTimersByTimeAsync(2000);
      expect(handler).toBeNull();
      await vi.advanceTimersByTimeAsync(400);
      expect(handler).not.toBeNull();
      handler?.({ payload: { id: 41, action: "expand" } });
      await vi.waitFor(() => expect(restoreTab).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it("订阅持续失败写诊断并停止重试（不无限循环）", async () => {
    const listenMock = vi.mocked(listen);
    listenMock.mockClear();
    listenMock.mockRejectedValue(new Error("ipc down"));
    vi.useFakeTimers();
    try {
      renderHook(() => useEdgeTabMenuActions());
      // 5 次尝试（0..4）+ 最长退避 1600ms：全部失败后不再有新尝试
      await vi.advanceTimersByTimeAsync(5000);
      expect(listenMock).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
      // 恢复工厂默认实现，避免持续 rejection 泄漏到后续用例
      listenMock.mockImplementation(async (_event, cb) => {
        // api 的 EventCallback 携带完整 Event 对象；测试只消费 payload，收窄收下。
        handler = cb as unknown as typeof handler;
        return unlisten;
      });
    }
  });
});
