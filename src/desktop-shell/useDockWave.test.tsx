/**
 * @vitest-environment jsdom
 */
//! Dock 波浪放大：悬停预览 / 菜单展开导致窗口高度变化时波浪保持连续，
//! 胶囊自身布局宽度变化才重置；重置时先禁用按钮过渡再清除行内变换，避免回弹与错位基准。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { useDockWave } from "./useDockWave";

let hostWidth = 200;

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function DockProbe({ count = 3 }: { count?: number }) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  useDockWave(hostRef, count, false, true);
  return (
    <div className="ds-dock-pill" data-testid="pill">
      <span className="ds-dock-apps" ref={hostRef} data-testid="host">
        {Array.from({ length: count }, (_, index) => (
          <button key={index} className="ds-dock-btn" type="button" />
        ))}
      </span>
    </div>
  );
}

let frames = new Map<number, FrameRequestCallback>();
let nextFrameId = 1;

function flushFrame(now: number) {
  act(() => {
    const pending = Array.from(frames.values());
    frames.clear();
    for (const callback of pending) callback(now);
  });
}

beforeEach(() => {
  hostWidth = 200;
  frames = new Map();
  nextFrameId = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("ds-dock-pill")) return makeRect(90, 0, hostWidth + 16, 56);
    if (this.classList.contains("ds-dock-apps")) return makeRect(100, 5, hostWidth, 46);
    if (this.classList.contains("ds-dock-btn")) {
      const buttons = Array.from(this.parentElement?.querySelectorAll<HTMLElement>(".ds-dock-btn") ?? []);
      const index = Math.max(0, buttons.indexOf(this));
      return makeRect(100 + index * 50, 5, 46, 46);
    }
    return makeRect(0, 0, 0, 0);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function movePointer(host: HTMLElement, clientX: number) {
  act(() => {
    host.dispatchEvent(new MouseEvent("pointermove", { clientX, bubbles: true }));
  });
}

describe("useDockWave", () => {
  it("窗口仅高度变化时不打断波浪，胶囊宽度变化才重置并清除行内变换", () => {
    const { getByTestId } = render(<DockProbe />);
    const pill = getByTestId("pill");
    const host = getByTestId("host");
    const firstButton = host.querySelector<HTMLElement>(".ds-dock-btn")!;

    movePointer(host, 150);
    flushFrame(1000);
    expect(pill.classList.contains("wave-active")).toBe(true);
    expect(firstButton.style.transform).toContain("scale(");

    // 模拟悬停预览展开：舞台高度变大触发 window resize，但 Dock 胶囊宽度未变。
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(pill.classList.contains("wave-active")).toBe(true);
    expect(firstButton.style.transform).not.toBe("");
    flushFrame(1016);
    expect(firstButton.style.transform).toMatch(/scale\(1\.\d+\)/);

    // 胶囊布局宽度真正变化（窗口缩放 / 重排）→ 重置并清除所有行内变换。
    hostWidth = 260;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(pill.classList.contains("wave-active")).toBe(false);
    expect(pill.classList.contains("wave-resetting")).toBe(false);
    for (const button of Array.from(host.querySelectorAll<HTMLElement>(".ds-dock-btn"))) {
      expect(button.style.transform).toBe("");
      expect(button.style.zIndex).toBe("");
      expect(button.style.getPropertyValue("--wave-inv")).toBe("");
    }
  });

  it("重置时先挂 wave-resetting 禁用过渡再撤掉 wave-active", () => {
    const { getByTestId, unmount } = render(<DockProbe />);
    const pill = getByTestId("pill");
    const host = getByTestId("host");
    const order: string[] = [];
    const originalAdd = pill.classList.add.bind(pill.classList);
    const originalRemove = pill.classList.remove.bind(pill.classList);
    vi.spyOn(pill.classList, "add").mockImplementation((...tokens: string[]) => {
      order.push(`+${tokens.join(",")}`);
      originalAdd(...tokens);
    });
    vi.spyOn(pill.classList, "remove").mockImplementation((...tokens: string[]) => {
      order.push(`-${tokens.join(",")}`);
      originalRemove(...tokens);
    });

    movePointer(host, 150);
    flushFrame(1000);
    unmount();

    expect(order.indexOf("+wave-resetting")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("+wave-resetting")).toBeLessThan(order.indexOf("-wave-active"));
    expect(order.indexOf("-wave-active")).toBeLessThan(order.indexOf("-wave-resetting"));
  });
});