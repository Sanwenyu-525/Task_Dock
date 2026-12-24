/**
 * @vitest-environment jsdom
 */
//! 液态高光跟随指针：pointermove 写入百分比坐标；pointerleave 以 rAF 缓动回默认位置后再移除变量，
//! 不再瞬间清空导致整条胶囊高光闪动。

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { useGlassSpotlight } from "./useGlassSpotlight";

function Probe() {
  const pillRef = useRef<HTMLDivElement | null>(null);
  useGlassSpotlight(pillRef);
  return <div ref={pillRef} data-testid="pill" />;
}

function stubRect(el: HTMLElement, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

function stubFrames() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  let now = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextId++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  return {
    flush(advance: number) {
      now += advance;
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, cb] of pending) cb(now);
    },
    pendingCount() {
      return frames.size;
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useGlassSpotlight 液态高光跟随指针", () => {
  it("pointermove 写入百分比坐标，pointerleave 缓动回默认位置后再移除变量", () => {
    const frames = stubFrames();
    const { getByTestId } = render(<Probe />);
    const pill = getByTestId("pill");
    stubRect(pill, 100, 200, 400, 50);

    act(() => {
      pill.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 300, clientY: 225 }));
    });
    expect(pill.style.getPropertyValue("--gx")).toBe("50.0%");
    expect(pill.style.getPropertyValue("--gy")).toBe("50.0%");

    act(() => {
      pill.dispatchEvent(new MouseEvent("pointerleave"));
    });
    // 离开瞬间不直接清空：先挂起一帧缓动，高光不会瞬移回左上角
    expect(pill.style.getPropertyValue("--gx")).toBe("50.0%");
    expect(frames.pendingCount()).toBe(1);

    act(() => frames.flush(120));
    const midX = Number.parseFloat(pill.style.getPropertyValue("--gx"));
    const midY = Number.parseFloat(pill.style.getPropertyValue("--gy"));
    expect(midX).toBeGreaterThan(22);
    expect(midX).toBeLessThan(50);
    expect(midY).toBeGreaterThan(0);
    expect(midY).toBeLessThan(50);

    act(() => frames.flush(200));
    expect(pill.style.getPropertyValue("--gx")).toBe("");
    expect(pill.style.getPropertyValue("--gy")).toBe("");
    expect(frames.pendingCount()).toBe(0);
  });

  it("无 rAF 环境下降级为立即移除变量", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const { getByTestId } = render(<Probe />);
    const pill = getByTestId("pill");
    stubRect(pill, 100, 200, 400, 50);

    act(() => {
      pill.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 300, clientY: 225 }));
    });
    act(() => {
      pill.dispatchEvent(new MouseEvent("pointerleave"));
    });
    expect(pill.style.getPropertyValue("--gx")).toBe("");
    expect(pill.style.getPropertyValue("--gy")).toBe("");
  });

  it("指针超出胶囊范围时坐标收敛到 0–100%", () => {
    const { getByTestId } = render(<Probe />);
    const pill = getByTestId("pill");
    stubRect(pill, 0, 0, 200, 40);

    act(() => {
      pill.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: -50, clientY: 400 }));
    });
    expect(pill.style.getPropertyValue("--gx")).toBe("0.0%");
    expect(pill.style.getPropertyValue("--gy")).toBe("100.0%");
  });
});