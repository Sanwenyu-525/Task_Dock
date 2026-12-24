/**
 * @vitest-environment jsdom
 */
//! 浮岛控件主题化提示气泡：`data-tip` 延迟显示、离开/按下/暂停隐藏，并把气泡尺寸计入舞台扩展量。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { islandTipStyle, useIslandTooltip, TIP_DELAY_MS } from "./useIslandTooltip";

function Probe({
  paused = false,
  suppressed,
}: {
  paused?: boolean;
  suppressed?: (anchor: HTMLElement) => boolean;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const scopeRef = useRef<HTMLDivElement | null>(null);
  const tooltip = useIslandTooltip({ scopeRef, stageRef, paused, suppressed });
  return (
    <div
      ref={stageRef}
      data-testid="stage"
      data-extra-w={tooltip.extraW}
      data-extra-h={tooltip.extraH}
      data-above={tooltip.tip?.above ?? ""}
      data-dx={tooltip.tip?.anchorDx ?? ""}
    >
      <div ref={scopeRef} data-testid="scope">
        <button type="button" data-tip="Google Chrome" data-testid="chrome">
          <span data-testid="chrome-icon" />
        </button>
        <button type="button" data-testid="plain" />
        <button type="button" data-tip="窗口条目" data-testid="row" />
      </div>
      {tooltip.tip ? (
        <div ref={tooltip.tipRef} className="ds-island-tip" data-testid="tip">
          {tooltip.tip.text}
        </div>
      ) : null}
    </div>
  );
}

const RECTS: Record<string, { left: number; top: number; width: number; height: number }> = {
  stage: { left: 100, top: 200, width: 600, height: 56 },
  chrome: { left: 440, top: 200, width: 46, height: 46 },
  row: { left: 500, top: 120, width: 100, height: 28 },
  tip: { left: 0, top: 0, width: 120, height: 24 },
};

function stubRects() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const r = RECTS[this.dataset.testid ?? ""] ?? { left: 0, top: 0, width: 0, height: 0 };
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

beforeEach(() => {
  vi.useFakeTimers();
  stubRects();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useIslandTooltip 浮岛主题化提示", () => {
  it("悬停 [data-tip] 控件延迟显示气泡，并上报锚点与舞台扩展量", () => {
    const { getByTestId, queryByTestId } = render(<Probe />);
    const icon = getByTestId("chrome-icon");
    act(() => {
      icon.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(TIP_DELAY_MS - 1);
    });
    expect(queryByTestId("tip")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    const tip = getByTestId("tip");
    expect(tip.textContent).toBe("Google Chrome");
    const stage = getByTestId("stage");
    // 锚点中心 x=463，舞台中心 x=400 → anchorDx=63；above = 舞台底 256 - 锚点顶 200 + 10 = 66
    expect(stage.dataset.dx).toBe("63");
    expect(stage.dataset.above).toBe("66");
    // 气泡 120×24：extraW = 120 + 24；extraH = 66 + 24 + 2
    expect(stage.dataset.extraW).toBe("144");
    expect(stage.dataset.extraH).toBe("92");
  });

  it("pointerout 离开锚点立即隐藏；无 data-tip 区域不触发", () => {
    const { getByTestId, queryByTestId } = render(<Probe />);
    const plain = getByTestId("plain");
    act(() => {
      plain.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS + 10);
    });
    expect(queryByTestId("tip")).toBeNull();

    const chrome = getByTestId("chrome");
    act(() => {
      chrome.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS);
    });
    expect(queryByTestId("tip")).not.toBeNull();

    act(() => {
      chrome.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
    });
    expect(queryByTestId("tip")).toBeNull();
  });

  it("指针移到锚点子元素时不隐藏，移出到其他元素才隐藏", () => {
    const { getByTestId, queryByTestId } = render(<Probe />);
    const chrome = getByTestId("chrome");
    const icon = getByTestId("chrome-icon");
    act(() => {
      chrome.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS);
    });
    expect(queryByTestId("tip")).not.toBeNull();
    act(() => {
      chrome.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: icon }));
    });
    expect(queryByTestId("tip")).not.toBeNull();
    act(() => {
      chrome.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
    });
    expect(queryByTestId("tip")).toBeNull();
  });

  it("paused 时不再调度并立即隐藏已显示的气泡", () => {
    const { getByTestId, queryByTestId, rerender } = render(<Probe />);
    const chrome = getByTestId("chrome");
    act(() => {
      chrome.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS);
    });
    expect(queryByTestId("tip")).not.toBeNull();

    rerender(<Probe paused />);
    expect(queryByTestId("tip")).toBeNull();

    act(() => {
      chrome.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
      chrome.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS + 10);
    });
    expect(queryByTestId("tip")).toBeNull();
  });

  it("suppressed 只抑制命中的锚点，同作用域内其他锚点（弹层条目）照常提示", () => {
    const { getByTestId, queryByTestId } = render(
      <Probe suppressed={(anchor) => anchor.dataset.testid === "chrome"} />,
    );
    const chrome = getByTestId("chrome");
    const row = getByTestId("row");
    act(() => {
      chrome.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS + 10);
    });
    expect(queryByTestId("tip")).toBeNull();

    act(() => {
      row.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(TIP_DELAY_MS);
    });
    expect(getByTestId("tip").textContent).toBe("窗口条目");

    act(() => {
      row.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
    });
    expect(queryByTestId("tip")).toBeNull();
  });

  it("islandTipStyle 已测量时夹在舞台内，未测量时居中隐藏", () => {
    const anchor = { text: "Google Chrome", anchorDx: 63, above: 66 };
    // 舞台 600、气泡 120：desired = 300 + 63 - 60 = 303
    expect(islandTipStyle(anchor, { w: 120, h: 24 }, 600)).toEqual({ left: 303, bottom: 66 });
    // 靠右锚点被夹到 stageW - w - 8 = 472
    expect(islandTipStyle({ ...anchor, anchorDx: 260 }, { w: 120, h: 24 }, 600)).toEqual({
      left: 472,
      bottom: 66,
    });
    expect(islandTipStyle(anchor, { w: 0, h: 0 }, 600)).toMatchObject({ visibility: "hidden" });
    expect(islandTipStyle(null, { w: 120, h: 24 }, 600)).toBeUndefined();
  });
});