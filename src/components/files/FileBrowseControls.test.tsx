/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileBrowseButton, FileBrowsePosition } from "./FileBrowseControls";

afterEach(cleanup);

describe("文件浏览控件", () => {
  it("两个方向共用可访问按钮，派发容器需要的方向", () => {
    const onStep = vi.fn();
    render(<><FileBrowseButton direction={-1} label="上一个：甲.txt" onStep={onStep} />
      <FileBrowseButton direction={1} label="下一个：乙.docx" onStep={onStep} variant="rail" /></>);
    const previous = screen.getByRole("button", { name: "上一个：甲.txt" });
    const next = screen.getByRole("button", { name: "下一个：乙.docx" });
    expect(previous.getAttribute("data-tip")).toBe("上一个：甲.txt（←）");
    expect(next.classList.contains("fw-preview-nav-btn")).toBe(true);
    expect(next.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(previous);
    fireEvent.click(next);
    expect(onStep.mock.calls).toEqual([[-1], [1]]);
  });

  it("端点和异步保护阻止操作；更新状态不重挂按钮", () => {
    const onStep = vi.fn();
    const { rerender } = render(<FileBrowseButton direction={1} label="下一个" onStep={onStep} disabled />);
    const button = screen.getByRole("button", { name: "下一个" });
    fireEvent.click(button);
    rerender(<FileBrowseButton direction={1} label="下一个" onStep={onStep} busy />);
    expect(screen.getByRole("button", { name: "下一个" })).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(onStep).not.toHaveBeenCalled();
  });

  it("保留调用方的位置文案与 CSS，更新后完整读出位置", () => {
    const { rerender } = render(<FileBrowsePosition label="1 / 3" className="fw-preview-counter" />);
    const position = screen.getByText("1 / 3");
    expect(position.className).toBe("fw-preview-counter");
    expect(position.getAttribute("aria-live")).toBe("polite");
    expect(position.getAttribute("aria-atomic")).toBe("true");
    rerender(<FileBrowsePosition label="2 / 3" className="fw-preview-counter" />);
    expect(screen.getByText("2 / 3")).toBe(position);
  });
});
