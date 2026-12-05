/**
 * @vitest-environment jsdom
 *
 * 预览拖拽平移手势：溢出才接管、只认主键、阈值内算点击、增量滚动、会话收尾。
 * jsdom 没有布局与 PointerEvent：滚动指标用 getter 注入，指针事件按类型构造后补字段
 * （与 `ImageLightbox.test.tsx` 的既有做法一致）。
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { usePointerPanScroll, type PointerPanResult } from "./usePointerPanScroll";

let pan: PointerPanResult | null = null;

function Surface() {
  pan = usePointerPanScroll({ threshold: 4 });
  return (
    <div
      data-testid="surface"
      onPointerDown={pan.onPointerDown}
      onPointerMove={pan.onPointerMove}
      onPointerUp={pan.onPointerUp}
      onPointerCancel={pan.onPointerCancel}
      onLostPointerCapture={pan.onLostPointerCapture}
    />
  );
}

const surface = () => screen.getByTestId("surface");
const scroll = { left: 0, top: 0 };

function defineMetric(el: HTMLElement, key: string, get: () => number, set?: (value: number) => void) {
  Object.defineProperty(el, key, {
    configurable: true,
    get,
    ...(set ? { set } : {}),
  });
}

/** jsdom 不实现滚动布局：给这个容器注入一组固定的溢出尺寸与可写滚动位置。 */
function stubScrollMetrics(el: HTMLElement, overflow: boolean) {
  scroll.left = 0;
  scroll.top = 0;
  defineMetric(el, "scrollWidth", () => (overflow ? 1400 : 400));
  defineMetric(el, "scrollHeight", () => (overflow ? 900 : 300));
  defineMetric(el, "clientWidth", () => 400);
  defineMetric(el, "clientHeight", () => 300);
  defineMetric(el, "scrollLeft", () => scroll.left, (value) => {
    scroll.left = value;
  });
  defineMetric(el, "scrollTop", () => scroll.top, (value) => {
    scroll.top = value;
  });
}

interface PointerInit {
  x: number;
  y: number;
  id?: number;
  button?: number;
  pointerType?: string;
  isPrimary?: boolean;
}

function pointer(type: string, { x, y, id = 1, button = 0, pointerType = "mouse", isPrimary = true }: PointerInit) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    clientX: x,
    clientY: y,
    pointerId: id,
    button,
    buttons: button === 0 ? 1 : 0,
    pointerType,
    isPrimary,
  });
  surface().dispatchEvent(event);
  return event;
}

beforeEach(() => {
  pan = null;
});

afterEach(() => {
  cleanup();
});

describe("usePointerPanScroll", () => {
  it("溢出容器左键拖动：按位移反向滚动，结束时清理拖拽态", () => {
    render(<Surface />);
    const el = surface();
    stubScrollMetrics(el, true);

    pointer("pointerdown", { x: 100, y: 100 });
    expect(el.dataset.panning).toBe("true");

    pointer("pointermove", { x: 60, y: 70 });
    expect(scroll.left).toBe(40);
    expect(scroll.top).toBe(30);
    expect(pan?.movedRef.current).toBe(true);

    pointer("pointerup", { x: 60, y: 70 });
    expect(el.dataset.panning).toBeUndefined();
  });

  it("不溢出 / 右键 / 触摸 / 非主指针一律不接管", () => {
    render(<Surface />);
    const el = surface();

    stubScrollMetrics(el, false);
    pointer("pointerdown", { x: 100, y: 100 });
    pointer("pointermove", { x: 40, y: 40 });
    expect(el.dataset.panning).toBeUndefined();
    expect(scroll.left).toBe(0);
    expect(scroll.top).toBe(0);

    stubScrollMetrics(el, true);
    pointer("pointerdown", { x: 100, y: 100, button: 2 });
    expect(el.dataset.panning).toBeUndefined();

    pointer("pointerdown", { x: 100, y: 100, pointerType: "touch" });
    expect(el.dataset.panning).toBeUndefined();

    pointer("pointerdown", { x: 100, y: 100, isPrimary: false });
    expect(el.dataset.panning).toBeUndefined();
  });

  it("阈值内只算点击抖动，越过阈值才置 movedRef 并开始滚动", () => {
    render(<Surface />);
    const el = surface();
    stubScrollMetrics(el, true);

    pointer("pointerdown", { x: 100, y: 100 });
    pointer("pointermove", { x: 98, y: 99 });
    expect(scroll.left).toBe(0);
    expect(scroll.top).toBe(0);
    expect(pan?.movedRef.current).toBe(false);

    pointer("pointermove", { x: 90, y: 90 });
    expect(pan?.movedRef.current).toBe(true);
    expect(scroll.left).toBe(8);
    expect(scroll.top).toBe(9);

    // 新手势重置拖动标记：双击守卫不能继承上一次拖拽。
    pointer("pointerup", { x: 90, y: 90 });
    pointer("pointerdown", { x: 50, y: 50 });
    expect(pan?.movedRef.current).toBe(false);
  });

  it("pointercancel / lostpointercapture 均结束会话，后续移动不再滚动", () => {
    render(<Surface />);
    const el = surface();
    stubScrollMetrics(el, true);

    pointer("pointerdown", { x: 100, y: 100 });
    pointer("pointermove", { x: 80, y: 80 });
    expect(scroll.left).toBe(20);

    pointer("pointercancel", { x: 80, y: 80 });
    expect(el.dataset.panning).toBeUndefined();
    pointer("pointermove", { x: 20, y: 20 });
    expect(scroll.left).toBe(20);

    pointer("pointerdown", { x: 100, y: 100 });
    expect(el.dataset.panning).toBe("true");
    pointer("lostpointercapture", { x: 100, y: 100 });
    expect(el.dataset.panning).toBeUndefined();
    pointer("pointermove", { x: 40, y: 40 });
    expect(scroll.left).toBe(20);
  });

  it("拖拽期间外部改滚动（缩放回填）后按增量继续，不回跳到旧基准", () => {
    render(<Surface />);
    const el = surface();
    stubScrollMetrics(el, true);

    pointer("pointerdown", { x: 100, y: 100 });
    pointer("pointermove", { x: 80, y: 100 });
    expect(scroll.left).toBe(20);

    // 模拟 Ctrl+滚轮缩放后的锚点回填。
    scroll.left = 300;
    pointer("pointermove", { x: 60, y: 100 });
    expect(scroll.left).toBe(320);
  });
});
