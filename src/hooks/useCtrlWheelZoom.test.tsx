/**
 * @vitest-environment jsdom
 *
 * Ctrl + 滚轮缩放手势：方向、累计步进、普通滚轮不拦截、未就绪不挂监听。
 * 断言落在回调与 `defaultPrevented` 上，确保之后接线的组件能拦住整页缩放。
 */

import { useRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCtrlWheelZoom, type WheelZoomDirection } from "./useCtrlWheelZoom";

function Surface({
  onZoom,
  enabled = true,
  step,
}: {
  onZoom: (direction: WheelZoomDirection) => void;
  enabled?: boolean;
  step?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useCtrlWheelZoom(ref, onZoom, { enabled, step });
  return <div ref={ref} data-testid="surface" />;
}

const surface = () => screen.getByTestId("surface");
const wheel = (init: WheelEventInit) => {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  surface().dispatchEvent(event);
  return event;
};

afterEach(() => {
  cleanup();
});

describe("useCtrlWheelZoom", () => {
  it("Ctrl + 滚轮上滚放大、下滚缩小，并拦住默认整页缩放", () => {
    const onZoom = vi.fn();
    render(<Surface onZoom={onZoom} />);

    const up = wheel({ deltaY: -100, ctrlKey: true });
    expect(onZoom).toHaveBeenLastCalledWith(1, expect.any(WheelEvent));
    expect(up.defaultPrevented).toBe(true);

    const down = wheel({ deltaY: 100, ctrlKey: true });
    expect(onZoom).toHaveBeenLastCalledWith(-1, expect.any(WheelEvent));
    expect(down.defaultPrevented).toBe(true);
    expect(onZoom).toHaveBeenCalledTimes(2);
  });

  it("普通滚轮保持原生滚动：不回调也不拦截", () => {
    const onZoom = vi.fn();
    render(<Surface onZoom={onZoom} />);

    const plain = wheel({ deltaY: -100 });
    expect(onZoom).not.toHaveBeenCalled();
    expect(plain.defaultPrevented).toBe(false);
  });

  it("触摸板小步滚动按累计步长触发，不会一碰就到底", () => {
    const onZoom = vi.fn();
    render(<Surface onZoom={onZoom} step={100} />);

    wheel({ deltaY: -30, ctrlKey: true });
    wheel({ deltaY: -30, ctrlKey: true });
    expect(onZoom).not.toHaveBeenCalled();
    wheel({ deltaY: -40, ctrlKey: true });
    expect(onZoom).toHaveBeenCalledTimes(1);
    expect(onZoom).toHaveBeenLastCalledWith(1, expect.any(WheelEvent));
  });

  it("单次 wheel 事件最多推一档，剩余量留给下一次事件", () => {
    const onZoom = vi.fn();
    render(<Surface onZoom={onZoom} />);

    wheel({ deltaY: -300, ctrlKey: true });
    expect(onZoom).toHaveBeenCalledTimes(1);
    wheel({ deltaY: -100, ctrlKey: true });
    expect(onZoom).toHaveBeenCalledTimes(2);
  });

  it("未就绪时不挂监听：既不回调也不拦截", () => {
    const onZoom = vi.fn();
    render(<Surface onZoom={onZoom} enabled={false} />);

    const event = wheel({ deltaY: -100, ctrlKey: true });
    expect(onZoom).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
