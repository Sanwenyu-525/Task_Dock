/**
 * @vitest-environment jsdom
 */
//! Toast 组件测试：四种状态、自动消失计时、hover 暂停、关闭与操作按钮。
//!
//! 验收点（通知系统整改 E）：
//! - info/success/warning/error 四态都渲染状态图标与语义角色；
//! - 普通提示 4s、错误 8s、带操作 6s 自动消失，计时器随卸载清理；
//! - hover 暂停计时，移开后重新计时；
//! - 点正文不关闭，关闭按钮可访问（aria-label）且只关当前一条；
//! - 操作按钮执行后同时关闭提示。

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Toast from "./Toast";
import { useUiStore } from "../store/useUiStore";

function show(
  message: string,
  opts?: { kind?: "info" | "success" | "warning" | "error"; action?: { label: string; run: () => void } },
) {
  act(() => {
    useUiStore.getState().showToast(message, opts);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  useUiStore.setState({ toast: null, toasts: [] });
});

afterEach(() => {
  cleanup();
  useUiStore.setState({ toast: null, toasts: [] });
  vi.useRealTimers();
});

describe("Toast · 状态与无障碍", () => {
  it("info/success/warning 渲染对应样式，错误使用 alert 角色", () => {
    render(<Toast />);
    show("信息", { kind: "info" });
    show("成功", { kind: "success" });
    show("警告", { kind: "warning" });

    expect(screen.getByText("信息").closest(".toast")?.className).toContain("kind-info");
    expect(screen.getAllByRole("status")).toHaveLength(3);
    expect(screen.getByText("成功").closest(".toast")?.className).toContain("kind-success");
    expect(screen.getByText("警告").closest(".toast")?.className).toContain("kind-warning");

    act(() => {
      useUiStore.getState().dismissToast();
    });
    show("失败", { kind: "error" });
    const error = screen.getByText("失败").closest(".toast");
    expect(error?.className).toContain("kind-error");
    expect(error?.getAttribute("role")).toBe("alert");
  });

  it("关闭按钮有可访问名称，点正文不关闭", () => {
    render(<Toast />);
    show("已复制", { kind: "success" });

    fireEvent.click(screen.getByText("已复制"));
    expect(screen.queryByText("已复制")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("关闭提示"));
    expect(screen.queryByText("已复制")).toBeNull();
  });

  it("placement 默认顶部，传 corner 时标记右下角浮卡", () => {
    const { rerender } = render(<Toast />);
    show("已保存");
    const stack = document.querySelector(".toast-stack") as HTMLElement;
    expect(stack.dataset.placement).toBe("top");

    rerender(<Toast placement="corner" />);
    expect(document.querySelector(".toast-stack")?.getAttribute("data-placement")).toBe("corner");
  });
});

describe("Toast · 计时与交互", () => {
  it("连续提示在同一栈中按出现顺序排列，旧提示独立淡出", () => {
    render(<Toast />);
    show("已保存", { kind: "success" });
    const first = screen.getByRole("status");
    act(() => vi.advanceTimersByTime(12));
    show("保存失败", { kind: "error" });
    const second = screen.getByRole("alert");
    expect(Array.from(screen.getByRole("region").children)).toEqual([first, second]);

    act(() => vi.advanceTimersByTime(3748));
    expect(first.getAttribute("data-phase")).toBe("exiting");
    expect(second.hasAttribute("data-phase")).toBe(false);
    act(() => vi.advanceTimersByTime(240));
    expect(screen.queryByText("已保存")).toBeNull();
    expect(screen.getByText("保存失败")).toBeTruthy();

    act(() => vi.advanceTimersByTime(4011));
    expect(screen.getByText("保存失败")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("保存失败")).toBeNull();
  });

  it("同一批更新触发两条不相同的提示时，两条都可见", () => {
    render(<Toast />);
    act(() => {
      useUiStore.getState().showToast("第一条");
      useUiStore.getState().showToast("第二条");
    });
    expect(screen.getAllByRole("status").map((node) => node.textContent)).toEqual(["第一条", "第二条"]);
    fireEvent.click(screen.getAllByLabelText("关闭提示")[1]);
    expect(screen.getByText("第一条")).toBeTruthy();
    expect(screen.queryByText("第二条")).toBeNull();
  });

  it("hover 暂停计时，移开后重新计时", () => {
    render(<Toast />);
    show("已复制", { kind: "success" });
    const toast = screen.getByText("已复制").closest(".toast") as HTMLElement;

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.queryByText("已复制")).toBeTruthy();

    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(4100);
    });
    expect(screen.queryByText("已复制")).toBeNull();
  });

  it("操作按钮执行回调并关闭提示", () => {
    const run = vi.fn();
    render(<Toast />);
    show("任务已删除", { kind: "info", action: { label: "撤销", run } });

    fireEvent.click(screen.getByText("撤销"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("任务已删除")).toBeNull();
  });

  it("指针移开时仍保留键盘焦点中的撤销，离开焦点后才计时", () => {
    render(<><button type="button">其他控件</button><Toast /></>);
    show("任务已删除", { action: { label: "撤销", run: vi.fn() } });
    const toast = screen.getByRole("status");
    const undo = screen.getByRole("button", { name: "撤销" });
    const other = screen.getByRole("button", { name: "其他控件" });
    fireEvent.mouseEnter(toast);
    fireEvent.focus(undo);
    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(6001));
    expect(screen.getByText("任务已删除")).toBeTruthy();
    fireEvent.blur(undo, { relatedTarget: other });
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.queryByText("任务已删除")).toBeNull();
  });

  it("正文完整时保留独立诊断，截断后才补全正文", () => {
    render(<Toast />);
    act(() => useUiStore.getState().showToast("同步失败", { kind: "error", code: "sync.failed", detail: "同步失败" }));
    const message = screen.getByText("同步失败");
    fireEvent.mouseEnter(message);
    expect(message.getAttribute("data-tip")).toBe("sync.failed");
    vi.spyOn(message, "scrollWidth", "get").mockReturnValue(160);
    vi.spyOn(message, "clientWidth", "get").mockReturnValue(80);
    fireEvent.mouseEnter(message);
    expect(message.getAttribute("data-tip")).toBe("同步失败 · sync.failed");
  });
});
