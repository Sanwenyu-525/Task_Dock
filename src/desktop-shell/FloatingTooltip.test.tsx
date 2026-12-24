/**
 * @vitest-environment jsdom
 */
//! 窗口内浮层提示（开始菜单 / 面板 / 任务视图 / 通知横幅）：位置计算（上翻 / 下翻 / 夹紧）与交互。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import {
  computeFloatingTipPosition,
  FloatingTooltip,
  useFloatingTooltip,
} from "./FloatingTooltip";
import { TIP_DELAY_MS } from "./useIslandTooltip";

const RECTS: Record<string, { left: number; top: number; width: number; height: number }> = {
  anchor: { left: 300, top: 100, width: 80, height: 20 },
  tip: { left: 0, top: 0, width: 140, height: 24 },
};

function stubRects() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const key = this.dataset.testid ?? (this.classList.contains("ds-island-tip") ? "tip" : "");
    const r = RECTS[key] ?? { left: 0, top: 0, width: 0, height: 0 };
    return {
      left: r.left,
      top: r.top,
      right: r.left + r.width,
      bottom: r.top + r.height,
      width: r.width,
      height: r.height,
      x: r.left,
      y: r.top,
      toJSON: () => ({}),
    } as DOMRect;
  });
}

function Probe({ paused = false, resetKey }: { paused?: boolean; resetKey?: unknown }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const tooltip = useFloatingTooltip({ scopeRef: rootRef, paused, resetKey });
  return (
    <div ref={rootRef}>
      <button type="button" data-tip="固定到开始屏幕" data-testid="anchor">
        固定
      </button>
      <FloatingTooltip state={tooltip} />
    </div>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  stubRects();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("computeFloatingTipPosition", () => {
  const viewport = { w: 1024, h: 768 };

  it("优先放在锚点上方并水平居中", () => {
    const pos = computeFloatingTipPosition(
      { left: 300, top: 100, bottom: 120, width: 80 },
      { w: 140, h: 24 },
      viewport,
    );
    expect(pos).toEqual({ left: 270, top: 66, placement: "top" });
  });

  it("上方放不下时翻到锚点下方", () => {
    const pos = computeFloatingTipPosition(
      { left: 300, top: 20, bottom: 40, width: 80 },
      { w: 140, h: 24 },
      viewport,
    );
    expect(pos).toEqual({ left: 270, top: 50, placement: "bottom" });
  });

  it("水平方向夹紧在视口内，下方也放不下时夹在视口内", () => {
    const right = computeFloatingTipPosition(
      { left: 980, top: 100, bottom: 120, width: 40 },
      { w: 140, h: 24 },
      viewport,
    );
    expect(right.left).toBe(1024 - 8 - 140);
    const left = computeFloatingTipPosition(
      { left: 0, top: 100, bottom: 120, width: 40 },
      { w: 140, h: 24 },
      viewport,
    );
    expect(left.left).toBe(8);

    const tiny = computeFloatingTipPosition(
      { left: 10, top: 1, bottom: 21, width: 40 },
      { w: 140, h: 24 },
      { w: 200, h: 30 },
    );
    expect(tiny).toEqual({ left: 8, top: 8, placement: "bottom" });
  });
});

describe("useFloatingTooltip", () => {
  it("悬停 [data-tip] 延迟显示 portal 气泡，并按锚点矩形定位", () => {
    render(<Probe />);
    const anchor = document.querySelector('[data-testid="anchor"]') as HTMLElement;
    act(() => {
      anchor.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS - 1);
    });
    expect(document.querySelector(".ds-island-tip")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    const tip = document.querySelector(".ds-island-tip") as HTMLElement;
    expect(tip).toBeTruthy();
    expect(tip.textContent).toBe("固定到开始屏幕");
    expect(tip.classList.contains("is-floating")).toBe(true);
    expect(tip.getAttribute("role")).toBe("tooltip");
    expect(tip.style.left).toBe("270px");
    expect(tip.style.top).toBe("66px");
    // portal 到 body，而不是留在根容器内。
    expect(tip.parentElement).toBe(document.body);
  });

  it("pointerdown 与 resetKey 变化都会收起气泡", () => {
    const { rerender } = render(<Probe resetKey="a" />);
    const anchor = document.querySelector('[data-testid="anchor"]') as HTMLElement;
    act(() => {
      anchor.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS);
    });
    expect(document.querySelector(".ds-island-tip")).not.toBeNull();

    act(() => {
      document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(document.querySelector(".ds-island-tip")).toBeNull();

    act(() => {
      anchor.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS);
    });
    expect(document.querySelector(".ds-island-tip")).not.toBeNull();

    rerender(<Probe resetKey="b" />);
    expect(document.querySelector(".ds-island-tip")).toBeNull();
  });
});