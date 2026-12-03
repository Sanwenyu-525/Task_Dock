/**
 * @vitest-environment jsdom
 */
//! 导航重设计图标：统一视觉契约（24 视窗、currentColor、默认尺寸、可访问性）。
//!
//! 六枚图标在左侧导航、设置预览与页面标题里复用；这里锁住共同契约，
//! 避免某一枚换实现后尺寸/颜色/朗读行为与其余图标漂移。

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import {
  AppsBoxIcon,
  ComponentHiveIcon,
  HomeChartIcon,
  WidgetCardsIcon,
  WorkbenchWindowIcon,
  WorkflowRouteIcon,
} from "./NavIcons";

const ICONS = [
  ["home-chart", HomeChartIcon],
  ["workbench-window", WorkbenchWindowIcon],
  ["apps-box", AppsBoxIcon],
  ["component-hive", ComponentHiveIcon],
  ["widget-cards", WidgetCardsIcon],
  ["workflow-route", WorkflowRouteIcon],
] as const;

describe("导航重设计图标", () => {
  it.each(ICONS)("%s：统一契约", (token, Icon) => {
    const { container } = render(<Icon />);
    const svg = container.querySelector("svg");
    if (!svg) throw new Error(`${token} 没有渲染出 svg`);
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    expect(svg.getAttribute("fill")).toBe("none");
    expect(svg.getAttribute("width")).toBe("18");
    expect(svg.getAttribute("height")).toBe("18");
    expect(svg.getAttribute("stroke-width")).toBe("1.75");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("data-nav-icon")).toBe(token);
    // 不允许自带背景底板、渐变或固定品牌色。
    expect(svg.querySelector("linearGradient")).toBeNull();
    expect(svg.querySelector("[style*='background']")).toBeNull();
    const fills = Array.from(svg.querySelectorAll("[fill]")).map((el) => el.getAttribute("fill"));
    for (const fill of fills) expect(["none", "currentColor"]).toContain(fill);
  });

  it.each(ICONS)("%s：局部强调复用 --icon-accent", (_token, Icon) => {
    const { container } = render(<Icon />);
    // 每枚图标至少有一处主题强调色，且只通过 Token 注入，不写死色值。
    expect(container.querySelectorAll("[style*='--icon-accent']").length).toBeGreaterThan(0);
  });

  it("size / strokeWidth / className / aria-hidden 可覆盖", () => {
    const { container } = render(
      <HomeChartIcon size={10} strokeWidth={2} className="wb-nav-icon" aria-hidden={false} />,
    );
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("10");
    expect(svg.getAttribute("height")).toBe("10");
    expect(svg.getAttribute("stroke-width")).toBe("2");
    expect(svg.getAttribute("class")).toBe("wb-nav-icon");
    expect(svg.getAttribute("aria-hidden")).toBe("false");
  });
});
