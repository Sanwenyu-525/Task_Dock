/**
 * @vitest-environment jsdom
 */
//! 分段条细滚动条：几何纯函数 + 与 Segmented 的联动（显隐/拖动/点轨道）。
//!
//! jsdom 没有布局，这里手工给滚动容器与轨道钉上 scrollWidth/clientWidth/scrollLeft
//! 与 getBoundingClientRect，验证的是「状态 → 滑块样式 / scrollLeft」的映射。

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Segmented } from "./PanelKit";
import { computeSegScrollRail, SEG_RAIL_MIN_THUMB_PX } from "./SegScrollRail";

describe("computeSegScrollRail", () => {
  it("无横向溢出 / 几何缺失时返回 null（整条隐藏）", () => {
    expect(computeSegScrollRail(0, 300, 300, 296)).toBeNull();
    expect(computeSegScrollRail(0, 280, 300, 296)).toBeNull();
    expect(computeSegScrollRail(0, 600, 0, 296)).toBeNull();
    expect(computeSegScrollRail(0, 600, 300, 0)).toBeNull();
  });

  it("滑块按可视比例定宽、按 scrollLeft 比例移动，两端贴边", () => {
    // 可视 300 / 内容 600 → 滑块占轨道一半；可滚 300
    expect(computeSegScrollRail(0, 600, 300, 296)).toEqual({ thumbWidth: 148, thumbLeft: 0 });
    expect(computeSegScrollRail(150, 600, 300, 296)).toEqual({ thumbWidth: 148, thumbLeft: 74 });
    expect(computeSegScrollRail(300, 600, 300, 296)).toEqual({ thumbWidth: 148, thumbLeft: 148 });
  });

  it("内容很长时滑块不小于最小可抓宽度；超界 scrollLeft 夹紧到端点", () => {
    const tiny = computeSegScrollRail(0, 6000, 300, 296);
    expect(tiny?.thumbWidth).toBe(SEG_RAIL_MIN_THUMB_PX);
    const over = computeSegScrollRail(99999, 600, 300, 296);
    expect(over).toEqual({ thumbWidth: 148, thumbLeft: 148 });
    expect(computeSegScrollRail(-50, 600, 300, 296)).toEqual({ thumbWidth: 148, thumbLeft: 0 });
  });
});

describe("Segmented 横向滚动变体挂载细滚动条", () => {
  const options = [
    { value: "a", label: "全部" },
    { value: "b", label: "待办" },
    { value: "c", label: "今日" },
  ];

  beforeEach(() => {
    Object.defineProperty(Element.prototype, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(Element.prototype, "releasePointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(Element.prototype, "hasPointerCapture", {
      configurable: true,
      value: vi.fn(() => true),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function mountScrollable() {
    const utils = render(
      <div className="cap-task-seg-wrap">
        <Segmented
          label="任务筛选"
          options={options}
          value="a"
          onChange={() => {}}
          className="cap-seg--scroll"
        />
      </div>,
    );
    const scroller = utils.container.querySelector(".cap-seg--scroll") as HTMLElement;
    const rail = utils.container.querySelector(".cap-seg-rail") as HTMLElement;
    const thumb = utils.container.querySelector(".cap-seg-rail-thumb") as HTMLElement;
    let scrollLeft = 0;
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 600 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 300 });
    Object.defineProperty(scroller, "scrollLeft", {
      configurable: true,
      get: () => scrollLeft,
      set: (v: number) => {
        scrollLeft = v;
      },
    });
    Object.defineProperty(rail, "clientWidth", { configurable: true, value: 296 });
    rail.getBoundingClientRect = () =>
      ({ left: 10, right: 306, top: 0, bottom: 8, width: 296, height: 8, x: 10, y: 0, toJSON: () => ({}) }) as DOMRect;
    return {
      ...utils,
      scroller,
      rail,
      thumb,
      getScrollLeft: () => scrollLeft,
    };
  }

  it("非横向滚动变体不渲染滚动条", () => {
    const { container } = render(
      <Segmented label="视图" options={options} value="a" onChange={() => {}} />,
    );
    expect(container.querySelector(".cap-seg-rail")).toBeNull();
  });

  it("无溢出保持隐藏；有溢出后 data-visible=true 并按 scrollLeft 更新滑块样式", () => {
    const { scroller, rail, thumb } = mountScrollable();
    // 挂载时 jsdom 几何为 0 → 不可滚、保持隐藏
    expect(rail.dataset.visible).toBe("false");

    fireEvent.scroll(scroller);
    expect(rail.dataset.visible).toBe("true");
    expect(thumb.style.width).toBe("148px");
    expect(thumb.style.transform).toBe("translateX(0px)");

    scroller.scrollLeft = 150;
    fireEvent.scroll(scroller);
    expect(thumb.style.transform).toBe("translateX(74px)");

    scroller.scrollLeft = 300;
    fireEvent.scroll(scroller);
    expect(thumb.style.transform).toBe("translateX(148px)");

    // 面板拉宽到不溢出 → 重新收起
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 600 });
    fireEvent.scroll(scroller);
    expect(rail.dataset.visible).toBe("false");
  });

  it("按住滑块拖动按比例映射 scrollLeft；点轨道先跳转再可继续拖", () => {
    const { scroller, rail, thumb, getScrollLeft } = mountScrollable();
    fireEvent.scroll(scroller);
    expect(rail.dataset.visible).toBe("true");

    // 滑块在 0..148（轨道坐标），轨道左缘在 clientX=10：按在轨道 x=40 → grabOffset=30
    fireEvent.pointerDown(rail, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 50 });
    expect(rail.classList.contains("is-dragging")).toBe(true);
    fireEvent.pointerMove(rail, { pointerId: 1, pointerType: "mouse", clientX: 124 }); // +74 → 半程
    expect(getScrollLeft()).toBe(150);
    expect(thumb.style.transform).toBe("translateX(74px)");
    fireEvent.pointerUp(rail, { pointerId: 1, pointerType: "mouse", clientX: 124 });
    expect(rail.classList.contains("is-dragging")).toBe(false);

    // 点轨道空白处（x=222 → 滑块中心对到 222：148+74=222，正好落在滑块右端之外）→ 直接跳到最右
    fireEvent.pointerDown(rail, { pointerId: 2, pointerType: "mouse", button: 0, clientX: 10 + 250 });
    expect(getScrollLeft()).toBe(300);
    fireEvent.pointerUp(rail, { pointerId: 2, pointerType: "mouse", clientX: 10 + 250 });

    // 非主键（右键）不启动拖动
    fireEvent.pointerDown(rail, { pointerId: 3, pointerType: "mouse", button: 2, clientX: 60 });
    expect(rail.classList.contains("is-dragging")).toBe(false);
  });

  it("隐藏态（data-visible=false）不响应指针按下", () => {
    const { rail, getScrollLeft } = mountScrollable();
    expect(rail.dataset.visible).toBe("false");
    fireEvent.pointerDown(rail, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 250 });
    expect(getScrollLeft()).toBe(0);
    expect(rail.classList.contains("is-dragging")).toBe(false);
  });
});