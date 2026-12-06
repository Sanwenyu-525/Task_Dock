/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TextFontSizeControl from "./TextFontSizeControl";

afterEach(cleanup);

describe("文本字号控件", () => {
  it("共用 A-/当前字号/A+，鼠标操作可保留编辑焦点且不接管键盘", () => {
    const onStep = vi.fn();
    render(<TextFontSizeControl value={14} onStep={onStep} preserveFocus />);
    const smaller = screen.getByRole("button", { name: "减小字号" });
    const larger = screen.getByRole("button", { name: "增大字号" });
    expect(screen.getByText("14").classList.contains("fw-preview-font-value")).toBe(true);
    expect(fireEvent.mouseDown(larger)).toBe(false);
    expect(fireEvent.keyDown(larger, { key: "Tab" })).toBe(true);
    fireEvent.click(smaller);
    fireEvent.click(larger);
    expect(onStep.mock.calls).toEqual([[-1], [1]]);
  });

  it("字号未就绪时禁用，11/20 边界只禁用对应方向", () => {
    const onStep = vi.fn();
    const { rerender } = render(<TextFontSizeControl value={null} onStep={onStep} />);
    const smaller = screen.getByRole<HTMLButtonElement>("button", { name: "减小字号" });
    const larger = screen.getByRole<HTMLButtonElement>("button", { name: "增大字号" });
    expect(smaller.disabled).toBe(true);
    expect(larger.disabled).toBe(true);
    rerender(<TextFontSizeControl value={11} onStep={onStep} />);
    expect(smaller.disabled).toBe(true);
    expect(larger.disabled).toBe(false);
    rerender(<TextFontSizeControl value={20} onStep={onStep} />);
    expect(smaller.disabled).toBe(false);
    expect(larger.disabled).toBe(true);
  });
});
