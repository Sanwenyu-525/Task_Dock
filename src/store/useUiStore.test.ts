//! Toast 队列策略测试：去重、容量上限、关键提示保留、清除。
//!
//! 验收点（通知系统整改 E）：
//! - 显示中和等待中的相同反馈只保留一条；
//! - 队列超过上限时优先替换等待中的普通提示；
//! - 重要错误不会被后续普通成功提示覆盖；
//! - showToast(null) 与 dismissToast 能清空队列，不留下幽灵提示。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOAST_QUEUE_MAX, useUiStore } from "./useUiStore";
import { registerTabGuard } from "../lib/tabGuard";

const NOW = 1_000_000;

function reset() {
  useUiStore.setState({
    toast: null,
    toasts: [],
    helpReturnTab: null,
    workspaceVisualFocusRequest: null,
  });
}

function messages() {
  return useUiStore.getState().toasts.map((t) => t.message);
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  reset();
});

afterEach(() => {
  reset();
  vi.useRealTimers();
});

describe("useUiStore · Toast 队列", () => {
  it("活跃队列内合并同文案同类型，关闭后允许再次提示", () => {
    useUiStore.getState().showToast("已复制", { kind: "success" });
    useUiStore.getState().showToast("已复制", { kind: "success" });
    expect(messages()).toEqual(["已复制"]);

    // 同文案不同状态不算重复
    useUiStore.getState().showToast("已复制", { kind: "error" });
    expect(messages()).toEqual(["已复制", "已复制"]);

    vi.advanceTimersByTime(2001);
    useUiStore.getState().showToast("已复制", { kind: "success" });
    expect(messages()).toEqual(["已复制", "已复制"]);
    const first = useUiStore.getState().toasts[0];
    useUiStore.getState().dismissToast(first.id);
    useUiStore.getState().showToast("已复制", { kind: "success" });
    expect(useUiStore.getState().toasts.map((t) => t.kind)).toEqual(["error", "success"]);
  });

  it("超过容量上限时挤掉最早的等待项，保留当前提示", () => {
    for (let i = 0; i < TOAST_QUEUE_MAX + 2; i += 1) {
      vi.advanceTimersByTime(2001);
      useUiStore.getState().showToast(`提示 ${i}`, { kind: "info" });
    }
    const list = messages();
    expect(list).toHaveLength(TOAST_QUEUE_MAX);
    expect(list[0]).toBe("提示 0");
    expect(list[1]).toBe("提示 3");
    expect(list.at(-1)).toBe(`提示 ${TOAST_QUEUE_MAX + 1}`);
  });

  it("关键错误不被普通成功提示挤掉", () => {
    useUiStore.getState().showToast("保存失败", { kind: "error" });
    vi.advanceTimersByTime(2001);
    useUiStore.getState().showToast("已保存", { kind: "success" });
    vi.advanceTimersByTime(2001);
    useUiStore.getState().showToast("已复制", { kind: "success" });
    vi.advanceTimersByTime(2001);
    useUiStore.getState().showToast("已删除", { kind: "success" });

    const list = messages();
    expect(list).toHaveLength(TOAST_QUEUE_MAX);
    expect(list).toContain("保存失败");
    // 错误仍在队列中，且不会被普通成功覆盖为最新项
    expect(useUiStore.getState().toasts.some((t) => t.kind === "error")).toBe(true);
  });

  it("诊断不同保留，诊断相同即使排队两秒也只显示一次", () => {
    const { showToast } = useUiStore.getState();
    showToast("已保存");
    showToast("同步失败", { kind: "error", code: "sync", detail: "设备 A" });
    vi.advanceTimersByTime(3000);
    showToast("同步失败", { kind: "error", code: "sync", detail: "设备 A" });
    expect(messages()).toEqual(["已保存", "同步失败"]);
    showToast("同步失败", { kind: "error", code: "sync", detail: "设备 B" });
    expect(useUiStore.getState().toasts.map((t) => t.detail)).toEqual([undefined, "设备 A", "设备 B"]);
  });

  it("相同文案的两条撤销保留各自的回调以及队列位置", () => {
    const { showToast } = useUiStore.getState();
    const runA = vi.fn();
    const runB = vi.fn();
    showToast("当前");
    showToast("条目已删除", { action: { label: "撤销", run: runA } });
    showToast("条目已删除", { action: { label: "撤销", run: runB } });
    showToast("其他操作成功");
    expect(useUiStore.getState().toasts.map((t) => t.action?.run)).toEqual([undefined, runA, runB]);
  });

  it("等待队列全是受保护的撤销提示时，新到的错误提示仍会显示（不被自身挤掉）", () => {
    const { showToast } = useUiStore.getState();
    showToast("当前");
    showToast("已完成 A", { kind: "success", action: { label: "撤销", run: vi.fn() } });
    showToast("已完成 B", { kind: "success", action: { label: "撤销", run: vi.fn() } });
    showToast("更新任务状态失败：db locked", { kind: "error" });

    const state = useUiStore.getState();
    expect(state.toasts).toHaveLength(TOAST_QUEUE_MAX);
    expect(state.toast?.kind).toBe("error");
    expect(state.toast?.message).toContain("更新任务状态失败");
  });

  it("showToast(null) 清空队列，dismissToast(id) 只移除对应一条", () => {
    useUiStore.getState().showToast("A", { kind: "info" });
    useUiStore.getState().showToast("B", { kind: "success" });
    const first = useUiStore.getState().toasts[0];
    useUiStore.getState().dismissToast(first.id);
    expect(messages()).toEqual(["B"]);

    useUiStore.getState().showToast(null);
    expect(messages()).toEqual([]);
    expect(useUiStore.getState().toast).toBeNull();
  });
});

describe("收集与暂存合并入口子页状态（v0.8）", () => {
  it("setTab(inbox|shelf) 幂等同步 collectionSub；其他 Tab 不改动上次子页", () => {
    const ui = useUiStore.getState();
    ui.setTab("shelf");
    expect(useUiStore.getState().collectionSub).toBe("shelf");
    useUiStore.getState().setTab("inbox");
    expect(useUiStore.getState().collectionSub).toBe("inbox");
    useUiStore.getState().setTab("tasks");
    expect(useUiStore.getState().collectionSub).toBe("inbox");
    useUiStore.getState().setTab("shelf");
    expect(useUiStore.getState().tab).toBe("shelf");
  });
});

describe("导航事务结果（TabSwitchResult）", () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    useUiStore.setState({ tab: "tasks", pendingTab: null, toast: null, toasts: [], helpReturnTab: null });
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    useUiStore.setState({ tab: "tasks", pendingTab: null });
  });

  it("无守卫：返回 switched 并同步执行 after", () => {
    const after = vi.fn();
    expect(useUiStore.getState().setTab("clipboard", { after })).toBe("switched");
    expect(useUiStore.getState().tab).toBe("clipboard");
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("从帮助中心切换到其他业务页时清除旧来源页", () => {
    useUiStore.setState({ tab: "help", helpReturnTab: "settings" });

    expect(useUiStore.getState().setTab("roadmap")).toBe("switched");
    expect(useUiStore.getState().tab).toBe("roadmap");
    expect(useUiStore.getState().helpReturnTab).toBeNull();
  });

  it("未保存草稿：返回 pending，after 只在确认后执行；取消不执行", () => {
    const after = vi.fn();
    const discard = vi.fn();
    cleanups.push(
      registerTabGuard({
        id: "ui-store-dirty",
        label: () => "笔记",
        isDirty: () => true,
        isBusy: () => false,
        discard,
      }),
    );

    expect(useUiStore.getState().setTab("clipboard", { after })).toBe("pending");
    expect(after).not.toHaveBeenCalled();
    expect(useUiStore.getState().pendingTab?.tab).toBe("clipboard");

    useUiStore.getState().cancelPendingTab();
    expect(after).not.toHaveBeenCalled();
    expect(useUiStore.getState().tab).toBe("tasks");

    expect(useUiStore.getState().setTab("clipboard", { after })).toBe("pending");
    useUiStore.getState().confirmPendingTab();
    expect(discard).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().tab).toBe("clipboard");
    expect(useUiStore.getState().pendingTab).toBeNull();
  });

  it("后来的导航取代旧请求时给旧调用方一次取消回执，硬拒绝保留待决请求", () => {
    let busy = false;
    cleanups.push(registerTabGuard({
      id: "replace", label: () => "草稿", isDirty: () => true, isBusy: () => busy, discard: vi.fn(),
    }));
    const first = vi.fn(), second = vi.fn(), after = vi.fn();
    const { setTab, cancelPendingTab } = useUiStore.getState();
    expect(setTab("browser", { onResolve: first, after })).toBe("pending");
    busy = true;
    expect(setTab("settings")).toBe("blocked");
    expect(first).not.toHaveBeenCalled();
    busy = false;
    expect(setTab("workspace", { onResolve: second })).toBe("pending");
    expect(first.mock.calls).toEqual([["cancelled"]]);
    expect(second).not.toHaveBeenCalled();
    expect(setTab("help", { force: true })).toBe("switched");
    cancelPendingTab();
    expect(second.mock.calls).toEqual([["cancelled"]]);
    expect(after).not.toHaveBeenCalled();
  });

  it("保存中：返回 blocked，不排队、不执行 after", () => {
    const after = vi.fn();
    cleanups.push(
      registerTabGuard({
        id: "ui-store-busy",
        label: () => "笔记",
        isDirty: () => false,
        isBusy: () => true,
        discard: vi.fn(),
      }),
    );

    expect(useUiStore.getState().setTab("clipboard", { after })).toBe("blocked");
    expect(useUiStore.getState().tab).toBe("tasks");
    expect(useUiStore.getState().pendingTab).toBeNull();
    expect(after).not.toHaveBeenCalled();
    expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(
      "正在保存，请等待完成后再切换页面",
    );
  });
});

it("同名任务的撤销回调分别保留，带码错误与无代码错误互不合并", () => {
  const { showToast } = useUiStore.getState();
  const callbacks = [vi.fn(), vi.fn()];
  for (const run of callbacks) showToast("完成", { action: { label: "撤销", run } });
  expect(useUiStore.getState().toasts.map(item => item.action?.run)).toEqual(callbacks);
  showToast(null);
  showToast("失败", { code: "A" });
  showToast("失败");
  expect(messages()).toEqual(["失败", "失败"]);
});

describe("useUiStore · 协作中心跳转工作空间可视化", () => {
  it("请求只消费一次，token 跨消费继续递增", () => {
    useUiStore.getState().requestWorkspaceVisualFocus("WS-1", "DOC-1");
    const firstRequest = useUiStore.getState().workspaceVisualFocusRequest;
    const first = useUiStore.getState().consumeWorkspaceVisualFocus();
    expect(first).toEqual({ workspaceProjectId: "WS-1", documentId: "DOC-1" });
    expect(useUiStore.getState().workspaceVisualFocusRequest).toBeNull();
    expect(useUiStore.getState().consumeWorkspaceVisualFocus()).toBeNull();

    useUiStore.getState().requestWorkspaceVisualFocus("WS-2", "DOC-2");
    expect(useUiStore.getState().workspaceVisualFocusRequest?.token).toBe(
      (firstRequest?.token ?? 0) + 1,
    );
  });

  it("超过 15s 未消费即作废，避免很久以后跳到旧文档", () => {
    useUiStore.getState().requestWorkspaceVisualFocus("WS-1", "DOC-1");
    vi.advanceTimersByTime(15_001);
    expect(useUiStore.getState().consumeWorkspaceVisualFocus()).toBeNull();
  });
});
