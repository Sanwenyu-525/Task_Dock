/**
 * @vitest-environment jsdom
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import Spinner from "./Spinner";

afterEach(cleanup);

describe("Spinner", () => {
  it("默认是纯装饰：aria-hidden，不抢读屏焦点", () => {
    const { container } = render(<Spinner />);
    const root = container.querySelector(".ui-spinner") as HTMLElement;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.getAttribute("role")).toBeNull();
    expect(root.getAttribute("data-tone")).toBe("inherit");
    // 几何：轨道 + 圆弧 + 箭头三段，且箭头填充、圆弧为描边
    expect(container.querySelector(".ui-spinner__track")).not.toBeNull();
    expect(container.querySelector(".ui-spinner__arc")?.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(container.querySelector(".ui-spinner__arrow")).not.toBeNull();
  });

  it("传 label 时改为可读语义，尺寸走 Token 变量", () => {
    const { container } = render(<Spinner size="lg" tone="muted" label="正在读取任务" />);
    const root = container.querySelector(".ui-spinner") as HTMLElement;
    expect(root.getAttribute("role")).toBe("img");
    expect(root.getAttribute("aria-label")).toBe("正在读取任务");
    expect(root.getAttribute("aria-hidden")).toBeNull();
    expect(root.getAttribute("data-tone")).toBe("muted");
    expect(root.style.getPropertyValue("--spinner-size")).toBe("var(--space-5)");
  });

  it("数字尺寸与转速写在局部变量上，不写死在样式表里", () => {
    const { container } = render(<Spinner size={13} speed={1.2} />);
    const root = container.querySelector(".ui-spinner") as HTMLElement;
    expect(root.style.getPropertyValue("--spinner-size")).toBe("13px");
    expect(root.style.getPropertyValue("--spinner-speed")).toBe("1.2s");
  });

  it("className 只追加，不替换基元类名", () => {
    const { container } = render(<Spinner className="custom-passthrough" />);
    expect(container.querySelector(".ui-spinner.custom-passthrough")).not.toBeNull();
  });

  it("兼容旧 Loader2 的 strokeWidth 参数", () => {
    // 迁移时调用方仍会带 strokeWidth；组件不得因此报错或改结构。
    const { container } = render(<Spinner strokeWidth={1.5} />);
    expect(container.querySelectorAll("circle").length).toBe(2);
  });
});
