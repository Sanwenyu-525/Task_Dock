//! 悬停 170ms 快速抽屉状态机测试：延时显示、离开取消、跨胶囊切换、禁用清理与卸载。

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useZoneCapsuleHover } from "./useZoneCapsuleHover";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useZoneCapsuleHover", () => {
  it("悬停达到 170ms 才显示抽屉，提前离开取消", () => {
    vi.useFakeTimers();
    const onShow = vi.fn();
    const onHide = vi.fn();
    const { result } = renderHook(() => useZoneCapsuleHover({ enabled: true, onShow, onHide }));

    act(() => result.current.enter("docs"));
    expect(result.current.armingZone).toBe("docs");
    act(() => vi.advanceTimersByTime(169));
    expect(result.current.armingZone).toBe("docs");
    expect(onShow).not.toHaveBeenCalled();
    act(() => result.current.leave("docs"));
    expect(result.current.armingZone).toBeNull();
    act(() => vi.advanceTimersByTime(500));
    expect(onShow).not.toHaveBeenCalled();
    expect(onHide).not.toHaveBeenCalled();

    act(() => result.current.enter("docs"));
    expect(result.current.armingZone).toBe("docs");
    act(() => vi.advanceTimersByTime(170));
    expect(result.current.armingZone).toBeNull();
    expect(onShow).toHaveBeenCalledWith("docs");
    act(() => result.current.leave("docs"));
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it("直接滑到另一个胶囊先收起旧抽屉再重新计时，不影响未显示的其他胶囊离开", () => {
    vi.useFakeTimers();
    const onShow = vi.fn();
    const onHide = vi.fn();
    const { result } = renderHook(() => useZoneCapsuleHover({ enabled: true, onShow, onHide }));

    act(() => result.current.enter("dev"));
    act(() => vi.advanceTimersByTime(170));
    expect(onShow).toHaveBeenLastCalledWith("dev");

    act(() => result.current.enter("apps"));
    expect(onHide).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(170));
    expect(onShow).toHaveBeenLastCalledWith("apps");

    act(() => result.current.leave("docs"));
    expect(onHide).toHaveBeenCalledTimes(1);
    act(() => result.current.leave("apps"));
    expect(onHide).toHaveBeenCalledTimes(2);
  });

  it("禁用或卸载时清理计时器并收起已显示抽屉", () => {
    vi.useFakeTimers();
    const onShow = vi.fn();
    const onHide = vi.fn();
    const { result, rerender, unmount } = renderHook(
      ({ enabled }) => useZoneCapsuleHover({ enabled, onShow, onHide }),
      { initialProps: { enabled: false } },
    );

    act(() => result.current.enter("docs"));
    act(() => vi.advanceTimersByTime(300));
    expect(onShow).not.toHaveBeenCalled();

    rerender({ enabled: true });
    act(() => result.current.enter("docs"));
    act(() => vi.advanceTimersByTime(170));
    expect(onShow).toHaveBeenCalledWith("docs");

    rerender({ enabled: false });
    expect(onHide).toHaveBeenCalledTimes(1);
    act(() => result.current.enter("apps"));
    act(() => vi.advanceTimersByTime(300));
    expect(onShow).toHaveBeenCalledTimes(1);

    rerender({ enabled: true });
    act(() => result.current.enter("shelf"));
    act(() => vi.advanceTimersByTime(170));
    expect(onShow).toHaveBeenLastCalledWith("shelf");
    unmount();
    expect(onHide).toHaveBeenCalledTimes(2);
  });

  it("handlers 生成 pointer 进入/离开/取消处理", () => {
    vi.useFakeTimers();
    const onShow = vi.fn();
    const onHide = vi.fn();
    const { result } = renderHook(() => useZoneCapsuleHover({ enabled: true, onShow, onHide }));
    const handlers = result.current.handlers("inbox");
    act(() => handlers.onPointerEnter({} as never));
    act(() => vi.advanceTimersByTime(170));
    expect(onShow).toHaveBeenCalledWith("inbox");
    act(() => handlers.onPointerCancel({} as never));
    expect(onHide).toHaveBeenCalledTimes(1);
  });
});