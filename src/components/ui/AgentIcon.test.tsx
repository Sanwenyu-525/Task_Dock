/**
 * @vitest-environment jsdom
 */
//! AgentIcon：智能体核心图标的几何、默认属性与可访问性约定。
//!
//! 守卫点：统一组件一旦被改动（换图形、改默认线宽、加固定颜色、丢掉 aria-hidden），
//! 全项目十几处 Agent 图标会一起变；这里把「契约」写死。

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import AgentIcon from "./AgentIcon";

function svgOf(ui: React.ReactElement): SVGSVGElement {
  const { container } = render(ui);
  const svg = container.querySelector("svg");
  if (!svg) throw new Error("AgentIcon 没有渲染出 svg");
  return svg;
}

describe("AgentIcon（智能体核心）", () => {
  it("固定 24 视窗、currentColor 描边，不写死颜色", () => {
    const svg = svgOf(<AgentIcon />);
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    expect(svg.getAttribute("fill")).toBe("none");
    // 不允许自带品牌色/底板：没有 color 属性、渐变，内核是描边多边形
    expect(svg.getAttribute("color")).toBeNull();
    expect(svg.querySelector("linearGradient")).toBeNull();
  });

  it("默认 size=18、strokeWidth=1.75，且宽高同值等比", () => {
    const svg = svgOf(<AgentIcon />);
    expect(svg.getAttribute("width")).toBe("18");
    expect(svg.getAttribute("height")).toBe("18");
    expect(svg.getAttribute("stroke-width")).toBe("1.75");
  });

  it("size / strokeWidth / className 可覆盖", () => {
    const svg = svgOf(<AgentIcon size={10} strokeWidth={2} className="cap-agent" />);
    expect(svg.getAttribute("width")).toBe("10");
    expect(svg.getAttribute("height")).toBe("10");
    expect(svg.getAttribute("stroke-width")).toBe("2");
    expect(svg.getAttribute("class")).toBe("cap-agent");
  });

  it("默认 aria-hidden，不参与重复朗读", () => {
    const svg = svgOf(<AgentIcon />);
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("role")).toBeNull();
  });

  it.each([10, 20])("%ipx 下使用六边形轮廓与实心主题星芒", (size) => {
    const svg = svgOf(<AgentIcon size={size} />);
    expect(svg.getAttribute("data-agent-icon")).toBe("core");
    expect(svg.children).toHaveLength(2);
    expect(svg.firstElementChild?.getAttribute("stroke")).toBeNull();
    const star = svg.querySelector<SVGPathElement>("path[stroke='none']");
    expect(star?.style.fill).toBe("var(--icon-accent)");
  });
});
