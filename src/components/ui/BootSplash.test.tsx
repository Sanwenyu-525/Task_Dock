/**
 * @vitest-environment jsdom
 */
//! 启动加载画面（品牌呼吸）：软件图标、三点波浪、阶段文案、ARIA 与减少动效降级。

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import css from "./boot-splash.css?raw";
import BootSplash from "./BootSplash";

afterEach(() => cleanup());

describe("BootSplash 启动加载画面", () => {
  it("默认渲染软件图标、Task Dock 名称、三点装饰与 boot 阶段文案", () => {
    const { container } = render(<BootSplash />);
    const root = screen.getByRole("status");
    expect(root.className).toContain("ui-boot-splash");
    expect(root.getAttribute("aria-live")).toBe("polite");
    expect(root.getAttribute("aria-busy")).toBe("true");
    expect(root.getAttribute("data-phase")).toBe("boot");
    expect(root.textContent).toContain("Task Dock");
    expect(root.textContent).toContain("正在启动胶囊…");

    const logo = container.querySelector(".ui-boot-splash__logo") as HTMLImageElement;
    expect(logo).not.toBeNull();
    expect(logo.getAttribute("alt")).toBe("");
    expect(logo.getAttribute("width")).toBe("64");
    expect(logo.getAttribute("height")).toBe("64");
    expect(logo.getAttribute("src")).toBeTruthy();
    expect(container.querySelectorAll(".ui-boot-splash__halo")).toHaveLength(2);
    expect(container.querySelectorAll(".ui-boot-splash__dots i")).toHaveLength(3);
  });

  it("slow 阶段切换为慢启动文案，label 可覆盖", () => {
    const { rerender } = render(<BootSplash phase="slow" />);
    const root = screen.getByRole("status");
    expect(root.getAttribute("data-phase")).toBe("slow");
    expect(root.textContent).toContain("正在加载界面组件，首次启动可能需要稍久…");

    rerender(<BootSplash phase="slow" label="自定义启动文案" iconSrc="/custom-icon.png" />);
    expect(root.className).toContain("ui-boot-splash--slow");
    expect(root.textContent).toContain("自定义启动文案");
    expect(root.querySelector("img")?.getAttribute("src")).toBe("/custom-icon.png");
  });

  it("样式包含呼吸光晕、三点波浪关键帧与 prefers-reduced-motion 降级，且无硬编码 hex", () => {
    expect(css).toContain("@keyframes ui-boot-splash-halo");
    expect(css).toContain("@keyframes ui-boot-splash-breath");
    expect(css).toContain("@keyframes ui-boot-splash-dot");
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toMatch(/\.ui-boot-splash__halo,\s*\.ui-boot-splash__logo,\s*\.ui-boot-splash__dots i \{\s*animation: none;/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});