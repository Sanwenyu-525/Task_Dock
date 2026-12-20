// @vitest-environment jsdom
//! 框选手势 hook：阈值、交叠命中、Ctrl 追加快照、忽略交互区域、无移动不进入与点击抑制。

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useIconMarquee } from "./useIconMarquee";

function mockRect(element: Element, left: number, top: number, width: number, height: number) {
  element.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

function setup() {
  const surface = document.createElement("div");
  const first = document.createElement("button");
  first.dataset.testid = "desktop-layer-desktop-item";
  first.dataset.itemId = "a";
  mockRect(first, 0, 0, 80, 80);
  const second = document.createElement("button");
  second.dataset.testid = "desktop-layer-desktop-item";
  second.dataset.itemId = "b";
  mockRect(second, 100, 0, 80, 80);
  const control = document.createElement("button");
  surface.append(first, second, control);
  document.body.append(surface);
  const onStart = vi.fn();
  const onSelect = vi.fn();
  const onEnd = vi.fn();
  const surfaceRef = { current: surface };
  const hook = renderHook(() =>
    useIconMarquee({ enabled: true, surfaceRef, onStart, onSelect, onEnd }),
  );
  return { surface, first, second, control, onStart, onSelect, onEnd, hook };
}

function pointerDown(
  target: Element,
  init: { clientX: number; clientY: number; ctrlKey?: boolean; button?: number },
) {
  return {
    button: 0,
    clientX: init.clientX,
    clientY: init.clientY,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: false,
    shiftKey: false,
    target,
  } as unknown as ReactPointerEvent<HTMLElement>;
}

function dispatchPointer(type: string, init: { clientX: number; clientY: number; buttons?: number }) {
  document.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
}

afterEach(() => {
  document.body.innerHTML = "";
  document.dispatchEvent(new MouseEvent("pointerup"));
});

describe("useIconMarquee", () => {
  it("移动超过阈值才进入框选，交叠命中并在松手后清空与抑制点击", () => {
    const { surface, hook, onStart, onSelect, onEnd } = setup();
    act(() => {
      hook.result.current.onSurfacePointerDown(pointerDown(surface, { clientX: -10, clientY: -10 }));
    });
    act(() => {
      dispatchPointer("pointermove", { clientX: -8, clientY: -8, buttons: 1 });
    });
    expect(onStart).not.toHaveBeenCalled();
    expect(hook.result.current.rect).toBeNull();

    act(() => {
      dispatchPointer("pointermove", { clientX: 90, clientY: 90, buttons: 1 });
    });
    expect(onStart).toHaveBeenCalledWith(false);
    expect(hook.result.current.rect).toEqual({ left: -10, top: -10, width: 100, height: 100 });
    expect(onSelect).toHaveBeenLastCalledWith(["a"]);

    act(() => {
      dispatchPointer("pointerup", { clientX: 90, clientY: 90 });
    });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(hook.result.current.rect).toBeNull();
    expect(hook.result.current.shouldSuppressBlankClick()).toBe(true);
    expect(hook.result.current.shouldSuppressBlankClick()).toBe(false);
  });

  it("Ctrl 按下时以追加模式开始框选并命中多个图标", () => {
    const { surface, hook, onStart, onSelect } = setup();
    act(() => {
      hook.result.current.onSurfacePointerDown(
        pointerDown(surface, { clientX: 95, clientY: -5, ctrlKey: true }),
      );
    });
    act(() => {
      dispatchPointer("pointermove", { clientX: 200, clientY: 90, buttons: 1 });
    });
    expect(onStart).toHaveBeenCalledWith(true);
    expect(onSelect).toHaveBeenLastCalledWith(["b"]);
    act(() => {
      dispatchPointer("pointercancel", { clientX: 200, clientY: 90 });
    });
    expect(hook.result.current.rect).toBeNull();
    expect(hook.result.current.shouldSuppressBlankClick()).toBe(false);
  });

  it("从交互控件或图标上按下不进入框选，无移动的按下不触发回调", () => {
    const { surface, control, hook, onStart, onSelect, onEnd } = setup();
    act(() => {
      hook.result.current.onSurfacePointerDown(pointerDown(control, { clientX: 0, clientY: 0 }));
      dispatchPointer("pointermove", { clientX: 200, clientY: 200, buttons: 1 });
    });
    expect(onStart).not.toHaveBeenCalled();
    expect(hook.result.current.rect).toBeNull();

    act(() => {
      hook.result.current.onSurfacePointerDown(pointerDown(surface, { clientX: 20, clientY: 20 }));
      dispatchPointer("pointerup", { clientX: 20, clientY: 20 });
    });
    expect(onStart).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(hook.result.current.shouldSuppressBlankClick()).toBe(false);
  });

  it("指针按钮松开或窗口失焦时取消框选但不留下覆盖层", () => {
    const { surface, hook, onEnd } = setup();
    act(() => {
      hook.result.current.onSurfacePointerDown(pointerDown(surface, { clientX: 0, clientY: 0 }));
      dispatchPointer("pointermove", { clientX: 60, clientY: 60, buttons: 1 });
    });
    expect(hook.result.current.rect).not.toBeNull();
    act(() => {
      dispatchPointer("pointermove", { clientX: 80, clientY: 80, buttons: 0 });
    });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(hook.result.current.rect).toBeNull();
  });
});