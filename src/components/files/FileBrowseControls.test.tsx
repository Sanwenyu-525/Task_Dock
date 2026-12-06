/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileBrowseButton, FileBrowsePosition, FileBrowseStage } from "./FileBrowseControls";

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
    expect(button.hasAttribute("data-tip-skip")).toBe(true);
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
    rerender(<FileBrowsePosition label="2 / 3" fileName="交接记录.pdf" className="fw-preview-counter" />);
    expect(screen.getByText("2 / 3")).toBe(position);
    expect(position.textContent).toBe("交接记录.pdf · 2 / 3");
  });

  it("左右轨道与正文并列，切换内容时保留箭头节点、端点和异步保护", () => {
    const onStep = vi.fn();
    const stage = (busy: boolean, content: string) => (
      <FileBrowseStage navigable previousLabel="上一个：甲.txt" nextLabel="下一个：丙.txt"
        previousDisabled busy={busy} onStep={onStep}
        className="fw-preview-stage-shell" railClassName="fw-preview-navigation-rail">
        <div data-testid="content">{content}</div>
      </FileBrowseStage>
    );
    const { rerender } = render(stage(false, "乙.txt"));
    const content = screen.getByTestId("content");
    const shell = content.parentElement!;
    const previous = screen.getByRole("button", { name: "上一个：甲.txt" });
    const next = screen.getByRole("button", { name: "下一个：丙.txt" });
    expect(shell.className).toContain("fw-file-browse-stage is-navigable");
    expect(shell.className).toContain("fw-preview-stage-shell");
    expect(Array.from(shell.children)).toEqual([previous.parentElement, content, next.parentElement]);
    expect(previous.parentElement?.className).toContain("fw-preview-navigation-rail is-left");
    expect(next.parentElement?.className).toContain("fw-preview-navigation-rail is-right");
    fireEvent.click(previous);
    fireEvent.click(next);
    expect(onStep.mock.calls).toEqual([[1]]);

    rerender(stage(true, "丙.txt"));
    expect(screen.getByRole("button", { name: "下一个：丙.txt" })).toBe(next);
    expect(next.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(next);
    expect(onStep.mock.calls).toEqual([[1]]);
  });

  it("单文件不渲染轨道，正文拿回完整空间", () => {
    const { container } = render(
      <FileBrowseStage navigable={false} previousLabel="上一个" nextLabel="下一个" onStep={vi.fn()}>
        <div>唯一文件</div>
      </FileBrowseStage>,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector(".is-navigable")).toBeNull();
    expect(container.querySelector(".fw-file-browse-rail")).toBeNull();
    expect(screen.getByText("唯一文件").parentElement?.children.length).toBe(1);
  });
});
