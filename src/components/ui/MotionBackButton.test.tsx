/**
 * @vitest-environment jsdom
 */
//! 描线返回箭头：可访问按钮、离场状态透传、描线 / 收回样式与减少动效降级。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import css from "./motion-back-button.css?raw";
import { MotionBackButton } from "./MotionBackButton";

afterEach(() => cleanup());

describe("MotionBackButton 描线返回箭头", () => {
  it("渲染带标签的按钮并透传 tooltip 与尺寸", () => {
    const onClick = vi.fn();
    render(
      <MotionBackButton
        onClick={onClick}
        ariaLabel="返回项目列表"
        tooltip="返回项目列表"
        tooltipPlacement="left"
        size={18}
        className="cap-iconbtn"
      />,
    );
    const button = screen.getByRole("button", { name: "返回项目列表" });
    expect(button.className).toContain("ui-motion-back-button");
    expect(button.className).toContain("cap-iconbtn");
    expect(button.className).not.toContain("is-leaving");
    expect(button.getAttribute("data-tip")).toBe("返回项目列表");
    expect(button.getAttribute("data-tip-placement")).toBe("left");
    expect(button.querySelector("svg")?.getAttribute("width")).toBe("18");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("leaving 切换为离场描线收回，并支持禁用", () => {
    const onClick = vi.fn();
    const { rerender } = render(<MotionBackButton onClick={onClick} ariaLabel="返回" />);
    const button = screen.getByRole("button", { name: "返回" });
    expect(button.className).not.toContain("is-leaving");

    rerender(<MotionBackButton onClick={onClick} ariaLabel="返回" leaving />);
    expect(button.className).toContain("is-leaving");

    rerender(<MotionBackButton onClick={onClick} ariaLabel="返回" disabled />);
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("样式包含入退场描线关键帧与 prefers-reduced-motion 降级", () => {
    expect(css).toContain("ui-motion-back-draw-in");
    expect(css).toContain("ui-motion-back-draw-out");
    expect(css).toContain(".ui-motion-back-button.is-leaving svg path");
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});