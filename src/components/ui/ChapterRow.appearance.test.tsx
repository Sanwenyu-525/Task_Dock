/**
 * @vitest-environment jsdom
 */
//! ChapterRow 外观：default 柔底基线、outline 描边胶囊（C）、badge 当前章徽标（D）
//! （docs/ui-themes/26 §18 选型）；三案共享同一套 dot / 标题 / 字数结构与点击行为。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ChapterRow, { type ChapterRowAppearance } from "./ChapterRow";

afterEach(cleanup);

describe("ChapterRow 外观", () => {
  it("默认（柔底基线）不附加外观类，data-appearance=default", () => {
    const { container } = render(<ChapterRow title="番外 旧港来信" words="345 字" current />);
    const row = container.querySelector(".ui-chapter-row") as HTMLElement;
    expect(row.className).toBe("ui-chapter-row");
    expect(row.getAttribute("data-appearance")).toBe("default");
    expect(row.getAttribute("data-current")).toBe("true");
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.querySelector(".ui-chapter-row-dot")).not.toBeNull();
    expect(row.querySelector(".ui-chapter-row-badge")).toBeNull();
  });

  it("outline / badge 附加对应外观类，非当前章不标 aria-current", () => {
    const { container, rerender } = render(
      <ChapterRow title="第三章 雾中来客" appearance="outline" />,
    );
    const row = () => container.querySelector(".ui-chapter-row") as HTMLElement;
    expect(row().classList.contains("ui-chapter-row--outline")).toBe(true);
    expect(row().classList.contains("ui-chapter-row--badge")).toBe(false);
    expect(row().getAttribute("data-appearance")).toBe("outline");
    expect(row().getAttribute("data-current")).toBe("false");
    expect(row().getAttribute("aria-current")).toBeNull();

    rerender(<ChapterRow title="第三章 雾中来客" appearance="badge" current />);
    expect(row().classList.contains("ui-chapter-row--badge")).toBe(true);
    expect(row().classList.contains("ui-chapter-row--outline")).toBe(false);
    expect(row().getAttribute("data-appearance")).toBe("badge");
    expect(row().getAttribute("aria-current")).toBe("true");
  });

  it("badge 外观渲染可读的「当前」徽标（纯装饰），outline 不渲染", () => {
    const { container, rerender } = render(
      <ChapterRow title="番外 旧港来信" appearance="badge" current />,
    );
    const badge = container.querySelector(".ui-chapter-row-badge") as HTMLElement;
    expect(badge.textContent).toBe("当前");
    expect(badge.getAttribute("aria-hidden")).toBe("true");

    rerender(<ChapterRow title="番外 旧港来信" appearance="badge" current currentLabel="正在写" />);
    expect(container.querySelector(".ui-chapter-row-badge")?.textContent).toBe("正在写");

    rerender(<ChapterRow title="番外 旧港来信" appearance="outline" current />);
    expect(container.querySelector(".ui-chapter-row-badge")).toBeNull();
  });

  it("字数缺省时不渲染；empty 时标 data-empty=true", () => {
    const { container, rerender } = render(<ChapterRow title="第一章" />);
    expect(container.querySelector(".ui-chapter-row-words")).toBeNull();

    rerender(<ChapterRow title="第一章" words="未写" empty />);
    const words = container.querySelector(".ui-chapter-row-words") as HTMLElement;
    expect(words.textContent).toBe("未写");
    expect(words.getAttribute("data-empty")).toBe("true");

    rerender(<ChapterRow title="第一章" words="372 字" />);
    expect(container.querySelector(".ui-chapter-row-words")?.getAttribute("data-empty")).toBe("false");
  });

  it.each<ChapterRowAppearance>(["default", "outline", "badge"])(
    "外观 %s 保持按钮语义、className 透传与点击回调一致",
    (appearance) => {
      const onClick = vi.fn();
      render(
        <ChapterRow
          title="番外 旧港来信"
          words="345 字"
          current
          appearance={appearance}
          className="novel-ov-chapter"
          onClick={onClick}
        />,
      );
      const row = screen.getByRole("button", { name: /番外 旧港来信/ });
      expect(row.classList.contains("novel-ov-chapter")).toBe(true);
      expect(row.getAttribute("type")).toBe("button");
      fireEvent.click(row);
      expect(onClick).toHaveBeenCalledTimes(1);
    },
  );

  it("disabled 时不触发点击", () => {
    const onClick = vi.fn();
    render(<ChapterRow title="第一章" disabled onClick={onClick} />);
    const row = screen.getByRole("button", { name: "第一章" });
    expect((row as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(row);
    expect(onClick).not.toHaveBeenCalled();
  });
});