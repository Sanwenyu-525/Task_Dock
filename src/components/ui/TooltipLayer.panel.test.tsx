/**
 * @vitest-environment jsdom
 */
//! 面板锚点提示的组件级回归：锚点位于 `.capsule-panel` 内时，渲染出的气泡
//! 定位必须落在面板矩形内（jsdom 无排版引擎，锚点 / 面板 / 气泡尺寸全部显式伪造）。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import TooltipLayer from "./TooltipLayer";

const PANEL_RECT = {
  left: 200,
  top: 60,
  width: 340,
  height: 440,
  right: 540,
  bottom: 500,
  x: 200,
  y: 60,
};
const ANCHOR_RECT = {
  left: 470,
  top: 70,
  width: 32,
  height: 32,
  right: 502,
  bottom: 102,
  x: 470,
  y: 70,
};
const TIP_W = 120;
const TIP_H = 28;

function makeRect(r: typeof PANEL_RECT): DOMRect {
  return { ...r, toJSON: () => ({}) } as DOMRect;
}

afterEach(cleanup);

describe("胶囊面板内锚点的提示气泡不越界", () => {
  it("面板首行右缘按钮：气泡收敛在面板矩形内", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.classList.contains("capsule-panel") ? makeRect(PANEL_RECT) : makeRect(ANCHOR_RECT);
    });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get: () => TIP_W,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => TIP_H,
    });

    render(
      <div className="capsule-panel">
        <button type="button" aria-label="显示隐藏文件" data-tip="显示隐藏文件">
          <span aria-hidden="true" />
        </button>
      </div>,
    );
    render(<TooltipLayer />);

    const btn = screen.getByRole("button", { name: "显示隐藏文件" });
    fireEvent.mouseOver(btn);
    await waitFor(() => expect(screen.getByRole("tooltip")).toBeTruthy());

    const host = screen.getByRole("tooltip").parentElement as HTMLElement;
    const left = Number(host.style.left.replace("px", ""));
    const top = Number(host.style.top.replace("px", ""));
    expect(left).toBeGreaterThanOrEqual(PANEL_RECT.left - 0.5);
    expect(top).toBeGreaterThanOrEqual(PANEL_RECT.top - 0.5);
    expect(left + TIP_W).toBeLessThanOrEqual(PANEL_RECT.right + 0.5);
    expect(top + TIP_H).toBeLessThanOrEqual(PANEL_RECT.bottom + 0.5);
  });
});
