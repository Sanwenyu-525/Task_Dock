//! 桌面层滚轮滚动桥：壁纸层窗口的滚轮是插件脚本派发的 WheelEvent（isTrusted=false），
//! 浏览器不会据此触发默认滚动，必须由滚动桥手动滚动光标下的滚动容器。

// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { applyLayerWheelScroll, resolveWheelScroller, useLayerWheelScroll } from "./layerWheelScroll";

function makeScrollable<T extends HTMLElement>(el: T, { height = 100, scrollHeight = 500 }: { height?: number; scrollHeight?: number } = {}): T {
  el.style.overflowY = "auto";
  el.style.overflowX = "hidden";
  Object.defineProperty(el, "clientHeight", { value: height, configurable: true });
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true });
  return el;
}

function wheelEvent(_target: EventTarget, init: WheelEventInit = {}): WheelEvent {
  return new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100, ...init });
}

/** 模拟插件派发：先 dispatch 让事件带上 target，再走滚动桥（本组用例未挂 window 监听）。 */
function runWheel(target: EventTarget, init: WheelEventInit = {}): { event: WheelEvent; scrolled: boolean } {
  const event = wheelEvent(target, init);
  target.dispatchEvent(event);
  return { event, scrolled: applyLayerWheelScroll(event) };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("applyLayerWheelScroll", () => {
  it("脚本派发的垂直滚轮滚动光标下最近的滚动容器并夹取范围", () => {
    const grid = makeScrollable(document.createElement("div"));
    grid.className = "dli-grid";
    const item = document.createElement("button");
    item.className = "dli-item";
    grid.append(item);
    document.body.append(grid);

    const first = runWheel(item, { deltaY: 120 });
    expect(first.event.isTrusted).toBe(false);
    expect(first.scrolled).toBe(true);
    expect(grid.scrollTop).toBe(120);

    // 继续往下滚到末尾后夹在最大值（500 - 100 = 400）。
    runWheel(item, { deltaY: 400 });
    expect(grid.scrollTop).toBe(400);

    // 在顶部继续往上滚：停在 0，不出现负值。
    runWheel(item, { deltaY: -999 });
    expect(grid.scrollTop).toBe(0);
  });

  it("落点在分区标题 / 内边距时回落到所在分区的图标网格", () => {
    const zone = document.createElement("section");
    zone.className = "dli-zone";
    const head = document.createElement("header");
    head.className = "dli-zone-head";
    const grid = makeScrollable(document.createElement("div"));
    grid.className = "dli-grid";
    zone.append(head, grid);
    document.body.append(zone);

    expect(resolveWheelScroller(head, 0, 100)).toBe(grid);
    runWheel(head, { deltaY: 100 });
    expect(grid.scrollTop).toBe(100);
  });

  it("滚动右键菜单与状态面板这类普通滚动容器", () => {
    const menu = makeScrollable(document.createElement("div"));
    menu.className = "dli-menu";
    const button = document.createElement("button");
    menu.append(button);
    document.body.append(menu);

    runWheel(button, { deltaY: 80 });
    expect(menu.scrollTop).toBe(80);
  });

  it("忽略真实滚轮事件（isTrusted=true）与已被消费的事件，避免与浏览器默认滚动叠加", () => {
    const grid = makeScrollable(document.createElement("div"));
    const item = document.createElement("button");
    grid.append(item);
    document.body.append(grid);

    const real = { isTrusted: true, defaultPrevented: false, target: item, deltaX: 0, deltaY: 100, deltaMode: 0 } as unknown as WheelEvent;
    expect(applyLayerWheelScroll(real)).toBe(false);
    expect(grid.scrollTop).toBe(0);

    const consumed = wheelEvent(item);
    item.dispatchEvent(consumed);
    consumed.preventDefault();
    expect(applyLayerWheelScroll(consumed)).toBe(false);
    expect(grid.scrollTop).toBe(0);
  });

  it("支持行单位增量与水平滚轮，并在无滚动容器时不报错", () => {
    const grid = makeScrollable(document.createElement("div"));
    grid.style.overflowX = "auto";
    Object.defineProperty(grid, "clientWidth", { value: 100, configurable: true });
    Object.defineProperty(grid, "scrollWidth", { value: 600, configurable: true });
    const item = document.createElement("button");
    grid.append(item);
    document.body.append(grid);

    runWheel(item, { deltaY: 3, deltaMode: 1 });
    expect(grid.scrollTop).toBe(48);
    runWheel(item, { deltaX: 50, deltaY: 0 });
    expect(grid.scrollLeft).toBe(50);

    const loose = document.createElement("div");
    document.body.append(loose);
    expect(runWheel(loose, { deltaY: 100 }).scrolled).toBe(false);
  });
});

function WheelProbe() {
  useLayerWheelScroll();
  return (
    <section className="dli-zone">
      <header className="dli-zone-head">分区</header>
      <div className="dli-grid" data-testid="grid">
        <button type="button" className="dli-item" data-testid="item">
          文件
        </button>
      </div>
    </section>
  );
}

describe("useLayerWheelScroll", () => {
  it("挂载后窗口级 wheel 监听自动滚动光标下网格，卸载后移除监听", () => {
    const { getByTestId, unmount } = render(<WheelProbe />);
    const grid = getByTestId("grid");
    makeScrollable(grid);
    const item = getByTestId("item");

    fireEvent(item, wheelEvent(item, { deltaY: 100 }));
    expect(grid.scrollTop).toBe(100);

    unmount();
    const grid2 = makeScrollable(document.createElement("div"));
    document.body.append(grid2);
    fireEvent(grid2, wheelEvent(grid2, { deltaY: 100 }));
    expect(grid2.scrollTop).toBe(0);
  });
});