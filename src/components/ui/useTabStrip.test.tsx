/**
 * @vitest-environment jsdom
 */
//! 全局横向 tab 滑动指示条（useTabStrip + tab-strip.css）。
//!
//! jsdom 没有布局：`offsetLeft/offsetWidth` 恒为 0，所以这里用 defineProperty
//! 注入受控几何，验证「测量 → 写变量 → 挂 ready」的实际行为；像素观感不做断言。
//! 同时守卫渲染层的硬约束（不等宽也对齐、首帧不滑入、指示条不抢点击、reduced-motion）。

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MutableRefObject } from "react";
import stripCss from "./tab-strip.css?raw";
import { useTabStrip } from "./useTabStrip";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

interface HarnessProps {
  active: number | null;
  enabled?: boolean;
  variant?: "underline" | "raised" | "accent" | "seg";
  order?: readonly number[];
}

/** 受控几何：第 i 项左边距 4 + i*60；宽度/高度按用例覆盖。 */
function stubGeometry(tab: HTMLElement, index: number, width = 56) {
  Object.defineProperty(tab, "offsetLeft", { configurable: true, value: 4 + index * 60 });
  Object.defineProperty(tab, "offsetTop", { configurable: true, value: 3 });
  Object.defineProperty(tab, "offsetWidth", { configurable: true, value: width });
  Object.defineProperty(tab, "offsetHeight", { configurable: true, value: 28 });
}

function Harness({ active, enabled = true, variant = "accent", order = [0, 1, 2] }: HarnessProps) {
  const { stripRef, pillProps } = useTabStrip(active ?? -1, { variant, enabled });
  return (
    <div
      ref={stripRef as MutableRefObject<HTMLDivElement | null>}
      role="tablist"
      aria-label="测试轨道"
      data-testid="strip"
    >
      <span {...pillProps} data-testid="pill" />
      {order.map((i) => (
        <button
          key={i}
          role="tab"
          aria-selected={active === i}
          className={active === i ? "active" : ""}
          type="button"
        >
          {variant === "underline"
            ? <span className="ui-horizontal-tab-label">{`T${i}`}</span>
            : `T${i}`}
        </button>
      ))}
    </div>
  );
}

function strip(): HTMLElement {
  return screen.getByTestId("strip");
}

function pill(): HTMLElement {
  return screen.getByTestId("pill");
}

describe("useTabStrip", () => {
  it("按选中项的几何写入变量并挂上 ready", async () => {
    const { rerender } = render(<Harness active={0} />);
    const tabs = screen.getAllByRole("tab");
    tabs.forEach((tab, i) => stubGeometry(tab, i));
    // 几何注入后切一次选中项：同一批 DOM 节点会重新测量
    rerender(<Harness active={1} />);

    await waitFor(() => expect(strip().getAttribute("data-tab-pill")).toBe("ready"));
    expect(strip().style.getPropertyValue("--ui-tab-pill-x")).toBe("64px");
    expect(strip().style.getPropertyValue("--ui-tab-pill-y")).toBe("3px");
    expect(strip().style.getPropertyValue("--ui-tab-pill-w")).toBe("56px");
    expect(strip().style.getPropertyValue("--ui-tab-pill-h")).toBe("28px");
  });

  it("下划线变体按标签内容外壳测量 x 与宽度，纵向仍取整项外框", async () => {
    const { rerender } = render(<Harness active={0} variant="underline" />);
    const tabs = screen.getAllByRole("tab");
    stubGeometry(tabs[0], 0, 56);
    stubGeometry(tabs[1], 1, 56);
    const track = strip();
    track.getBoundingClientRect = () => ({
      x: 100, y: 20, left: 100, top: 20, right: 700, bottom: 60, width: 600, height: 40,
      toJSON: () => ({}),
    } as DOMRect);
    const label = tabs[1].querySelector<HTMLElement>(".ui-horizontal-tab-label")!;
    label.getBoundingClientRect = () => ({
      x: 176, y: 30, left: 176, top: 30, right: 212, bottom: 48, width: 36, height: 18,
      toJSON: () => ({}),
    } as DOMRect);

    rerender(<Harness active={1} variant="underline" />);
    await waitFor(() => expect(strip().getAttribute("data-tab-pill")).toBe("ready"));
    expect(strip().style.getPropertyValue("--ui-tab-pill-x")).toBe("76px");
    expect(strip().style.getPropertyValue("--ui-tab-pill-w")).toBe("36px");
    // 纵向仍贴着整个页签外框底部，横线位置不受标签行高影响。
    expect(strip().style.getPropertyValue("--ui-tab-pill-y")).toBe("3px");
    expect(strip().style.getPropertyValue("--ui-tab-pill-h")).toBe("28px");
  });

  it("适应不等宽项：位移取项的真实左边，宽度跟着项变，不靠索引算", async () => {
    const { rerender } = render(<Harness active={0} />);
    const tabs = screen.getAllByRole("tab");
    stubGeometry(tabs[0], 0, 40);
    stubGeometry(tabs[1], 1, 120);
    stubGeometry(tabs[2], 2, 60);

    rerender(<Harness active={2} />);
    await waitFor(() => expect(strip().style.getPropertyValue("--ui-tab-pill-w")).toBe("60px"));
    expect(strip().style.getPropertyValue("--ui-tab-pill-x")).toBe("124px");
  });

  it("只在已有选中项切换时开启滑动，没有选中项或停用后恢复时不滑入", () => {
    const { rerender } = render(<Harness active={0} />);
    expect(strip().dataset.tabMotion).toBeUndefined();
    rerender(<Harness active={1} />);
    expect(strip().dataset.tabMotion).toBe("slide");
    rerender(<Harness active={null} />);
    expect(strip().dataset.tabMotion).toBeUndefined();
    rerender(<Harness active={2} />);
    expect(strip().dataset.tabMotion).toBeUndefined();
    rerender(<Harness active={1} />);
    expect(strip().dataset.tabMotion).toBe("slide");
    rerender(<Harness active={1} enabled={false} />);
    rerender(<Harness active={1} />);
    expect(strip().dataset.tabMotion).toBeUndefined();
  });

  it("没有选中项时摘掉标记，指示条不显示", async () => {
    render(<Harness active={null} />);
    await waitFor(() => expect(strip().getAttribute("data-tab-pill")).toBeNull());
    expect(pill().className).toContain("ui-tab-pill");
  });

  it("enabled=false 时不接管指示条", async () => {
    const { rerender } = render(<Harness active={0} />);
    expect(strip().dataset.tabPill).toBe("ready");
    rerender(<Harness active={0} enabled={false} />);
    await waitFor(() => expect(strip().getAttribute("data-tab-pill")).toBeNull());
  });

  it("插入和重排标签时，即使选中 ID 不变也重新对齐", async () => {
    const { rerender } = render(<Harness active={1} />);
    const selected = screen.getByRole("tab", { name: "T1" });
    stubGeometry(selected, 2, 104);
    rerender(<Harness active={1} order={[0, 3, 1, 2]} />);
    await waitFor(() => expect(strip().style.getPropertyValue("--ui-tab-pill-x")).toBe("124px"));
    expect(strip().style.getPropertyValue("--ui-tab-pill-w")).toBe("104px");

    stubGeometry(selected, 0, 104);
    rerender(<Harness active={1} order={[1, 0, 2]} />);
    await waitFor(() => expect(strip().style.getPropertyValue("--ui-tab-pill-x")).toBe("4px"));
  });

  it("轨道或标签尺寸变化时使用最新几何", async () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    let resize: (() => void) | undefined;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    render(<Harness active={1} variant="underline" />);
    const selected = screen.getByRole("tab", { name: "T1" });
    expect(observe).toHaveBeenCalledWith(strip());
    expect(observe).toHaveBeenCalledWith(selected);
    expect(observe).toHaveBeenCalledWith(selected.querySelector(".ui-horizontal-tab-label"));
    expect(observe).not.toHaveBeenCalledWith(pill());
    stubGeometry(selected, 1, 123);
    resize?.();
    await waitFor(() => expect(strip().style.getPropertyValue("--ui-tab-pill-w")).toBe("123px"));
  });

  it("指示条不可交互，且按变体换外观", () => {
    render(<Harness active={0} variant="seg" />);
    expect(pill().getAttribute("data-variant")).toBe("seg");
    expect(pill().getAttribute("aria-hidden")).toBe("true");
  });
});

describe("tab-strip.css 结构守卫", () => {
  it("几何变量驱动位移与尺寸，过渡覆盖 transform 与宽高", () => {
    expect(stripCss).toMatch(/transform: translate3d\(/);
    expect(stripCss).toMatch(/var\(--ui-tab-pill-x/);
    expect(stripCss).toMatch(/var\(--ui-tab-pill-w/);
    expect(stripCss).toMatch(/transition:[\s\S]*?transform 180ms/);
    expect(stripCss).toMatch(/width 180ms/);
    expect(stripCss).toMatch(/height 180ms/);
  });

  it("首帧隐藏，测量完成后才可见", () => {
    expect(stripCss).toMatch(/\.ui-tab-pill \{[\s\S]*?visibility: hidden;/);
    expect(stripCss).toMatch(/\[data-tab-pill="ready"\] > \.ui-tab-pill \{[\s\S]*?visibility: visible;/);
  });

  it("指示条在项下层且不抢点击", () => {
    expect(stripCss).toMatch(/z-index: 0;/);
    expect(stripCss).toMatch(/pointer-events: none;/);
    expect(stripCss).toMatch(/\[data-tab-pill="ready"\] > :not\(\.ui-tab-pill\)/);
  });

  it("减少动效下关闭过渡", () => {
    expect(stripCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.ui-tab-pill \{\s*transition: none;/,
    );
  });
});
