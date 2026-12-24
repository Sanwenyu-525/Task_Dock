/**
 * @vitest-environment jsdom
 */
//! 公共勾选动效：受控回调、四种变体、挂载不误播、取消方向与减少动效降级。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import css from "./motion-check.css?raw";
import { MotionCheck, type MotionCheckVariant } from "./MotionCheck";

afterEach(() => cleanup());

const VARIANTS: MotionCheckVariant[] = ["spring", "ripple", "flip", "jelly"];

describe("MotionCheck 公共勾选动效", () => {
  it("四种变体都渲染为可访问的受控切换按钮，点击回调新值", () => {
    for (const variant of VARIANTS) {
      const onChange = vi.fn();
      render(
        <MotionCheck
          checked={false}
          onChange={onChange}
          variant={variant}
          ariaLabel={`切换-${variant}`}
          label="启用通知"
        />,
      );
      const button = screen.getByRole("button", { name: `切换-${variant}` });
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(button.getAttribute("data-variant")).toBe(variant);
      expect(button.hasAttribute("data-motion")).toBe(false);
      fireEvent.click(button);
      expect(onChange).toHaveBeenCalledWith(true);
      cleanup();
    }
  });

  it("checked 真实变化后设置方向，取消时切到 out 并停止禁用", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MotionCheck checked={false} onChange={onChange} variant="jelly" ariaLabel="完成任务" />,
    );
    const button = screen.getByRole("button", { name: "完成任务" });
    expect(button.hasAttribute("data-motion")).toBe(false);

    rerender(<MotionCheck checked onChange={onChange} variant="jelly" ariaLabel="完成任务" />);
    expect(button.getAttribute("data-motion")).toBe("in");
    expect(button.getAttribute("aria-pressed")).toBe("true");

    rerender(<MotionCheck checked={false} onChange={onChange} variant="jelly" ariaLabel="完成任务" />);
    expect(button.getAttribute("data-motion")).toBe("out");
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("水波变体在状态变化后挂出水波层，重新切换会换一个节点重播", () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <MotionCheck checked={false} onChange={onChange} variant="ripple" ariaLabel="完成事项" />,
    );
    expect(container.querySelector(".ui-motion-check-ripple")).toBeNull();

    rerender(<MotionCheck checked onChange={onChange} variant="ripple" ariaLabel="完成事项" />);
    const first = container.querySelector(".ui-motion-check-ripple");
    expect(first).toBeTruthy();
    expect(first?.classList.contains("is-in")).toBe(false);

    rerender(<MotionCheck checked={false} onChange={onChange} variant="ripple" ariaLabel="完成事项" />);
    const second = container.querySelector(".ui-motion-check-ripple");
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(second?.classList.contains("is-in")).toBe(true);
  });

  it("busy / disabled 时不触发写入，且 aria-busy 只在写入在途标记", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MotionCheck checked={false} onChange={onChange} busy ariaLabel="完成任务" />,
    );
    const button = screen.getByRole("button", { name: "完成任务" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(onChange).not.toHaveBeenCalled();

    rerender(<MotionCheck checked={false} onChange={onChange} disabled ariaLabel="完成任务" />);
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.hasAttribute("aria-busy")).toBe(false);
    fireEvent.click(button);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("样式覆盖四种变体并声明 prefers-reduced-motion 降级", () => {
    for (const variant of VARIANTS) {
      expect(css).toContain(`data-variant="${variant}"`);
    }
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("markMotion 描线画勾透传到根按钮，可叠加在果冻圆圈变体上", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MotionCheck
        checked={false}
        onChange={onChange}
        variant="jelly"
        markMotion="draw"
        ariaLabel="描线画勾"
      />,
    );
    const button = screen.getByRole("button", { name: "描线画勾" });
    expect(button.getAttribute("data-variant")).toBe("jelly");
    expect(button.getAttribute("data-mark-motion")).toBe("draw");

    rerender(
      <MotionCheck
        checked
        onChange={onChange}
        variant="jelly"
        markMotion="draw"
        ariaLabel="描线画勾"
      />,
    );
    expect(button.getAttribute("data-motion")).toBe("in");
    expect(css).toContain('data-mark-motion="draw"');
    expect(css).toContain("ui-mark-stamp-in");
    expect(css).toContain("ui-mark-flip-in");
    expect(css).toContain("ui-mark-roll-in");
  });
});