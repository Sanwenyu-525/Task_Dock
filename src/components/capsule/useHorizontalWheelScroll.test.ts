/**
 * @vitest-environment jsdom
 */
//! 胶囊横向可滚行的统一滚轮行为：纵向 deltaY 转 scrollLeft，到边界放行外层滚动。

import { afterEach, describe, expect, it } from "vitest";
import {
  WHEEL_LINE_HEIGHT_PX,
  attachHorizontalWheelScroll,
  wheelDeltaY,
} from "./useHorizontalWheelScroll";

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

function scrollableBox(scrollWidth = 600, clientWidth = 300): HTMLDivElement {
  const node = document.createElement("div");
  document.body.appendChild(node);
  Object.defineProperty(node, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(node, "clientWidth", { configurable: true, value: clientWidth });
  return node;
}

describe("胶囊横向可滚行：滚轮转换", () => {
  it("纵向滚轮换算：line 乘 16px，page 乘容器宽度", () => {
    expect(wheelDeltaY({ deltaY: 3, deltaMode: 1 }, 300)).toBe(3 * WHEEL_LINE_HEIGHT_PX);
    expect(wheelDeltaY({ deltaY: 1, deltaMode: 2 }, 300)).toBe(300);
    expect(wheelDeltaY({ deltaY: 60, deltaMode: 0 }, 300)).toBe(60);
    expect(wheelDeltaY({ deltaY: 0, deltaMode: 0 }, 300)).toBe(0);
  });

  it("纵向滚轮改变 scrollLeft 并 preventDefault；到头放行外层滚动", () => {
    const node = scrollableBox();
    cleanups.push(attachHorizontalWheelScroll(node));

    node.scrollLeft = 0;
    const mid = node.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }),
    );
    expect(mid).toBe(false); // preventDefault
    expect(node.scrollLeft).toBe(60);

    // 接近右端：只消费剩余可滚距离
    node.scrollLeft = 280;
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }));
    expect(node.scrollLeft).toBe(300);

    // 已到右端：不再拦截，让纵向滚动继续冒泡
    const atRight = node.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }),
    );
    expect(atRight).toBe(true);
    expect(node.scrollLeft).toBe(300);

    // 亚像素边界（DPI/缩放）：349.6 / max 350 也视为到头，不吞外层滚动
    node.scrollLeft = 299.6;
    const subpixelEdge = node.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }),
    );
    expect(subpixelEdge).toBe(true);

    // 已到左端向上滚：同样放行
    node.scrollLeft = 0;
    const atLeft = node.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -60, bubbles: true, cancelable: true }),
    );
    expect(atLeft).toBe(true);
    expect(node.scrollLeft).toBe(0);
  });

  it("Ctrl+滚轮、触控板原生横滑、无横向溢出时不拦截", () => {
    const node = scrollableBox();
    cleanups.push(attachHorizontalWheelScroll(node));
    node.scrollLeft = 100;

    const ctrl = node.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 60, ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(ctrl).toBe(true);
    expect(node.scrollLeft).toBe(100);

    const trackpad = node.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 80,
        deltaY: 10,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(trackpad).toBe(true);
    expect(node.scrollLeft).toBe(100);

    const noOverflow = scrollableBox(300, 300);
    cleanups.push(attachHorizontalWheelScroll(noOverflow));
    const allowed = noOverflow.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }),
    );
    expect(allowed).toBe(true);
  });

  it("卸载函数移除监听，之后滚轮不再改 scrollLeft", () => {
    const node = scrollableBox();
    const detach = attachHorizontalWheelScroll(node);
    detach();
    const allowed = node.dispatchEvent(
      new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }),
    );
    expect(allowed).toBe(true);
    expect(node.scrollLeft).toBe(0);
  });
});