/**
 * @vitest-environment jsdom
 */
//! 加载样式守卫：锁住 reduced-motion 降级、可见指示与 Token 配色口径。
//! CSS 用 `?raw` 读原文断言（默认 Vitest 会把 CSS 桩成空串）。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import spinnerCss from "../../styles-ui/primitives.css?raw";
import loadingCss from "../../styles-components.css?raw";
import Spinner from "./Spinner";
import LoadingState from "./LoadingState";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

interface Rule {
  selector: string;
  body: string;
}

function parseRules(css: string): Rule[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim().replace(/\s+/g, " "),
    body: m[2],
  }));
}

const RULES: Rule[] = parseRules(spinnerCss);

function rule(selectorIncludes: string): Rule | undefined {
  return RULES.find((r) => r.selector.includes(selectorIncludes));
}

describe("加载样式守卫", () => {
  it("存在 prefers-reduced-motion 兜底：旋转降级为低频呼吸，指示不直接消失", () => {
    expect(spinnerCss).toContain("@media (prefers-reduced-motion: reduce)");
    const reduced = spinnerCss.slice(spinnerCss.indexOf("@media (prefers-reduced-motion: reduce)"));
    // 不允许把动画关掉后指示消失：必须保留呼吸（低频可见指示），而不是 animation: none。
    expect(reduced).toContain("animation: ui-spinner-breathe 1.8s ease-in-out infinite");

    const breatheStart = spinnerCss.indexOf("@keyframes ui-spinner-breathe");
    expect(breatheStart).toBeGreaterThan(-1);
    const breathe = spinnerCss.slice(breatheStart);
    // 呼吸只压透明度，下限 0.4，不落到 0（可见指示保留）。
    expect(breathe).toContain("opacity: 0.4");
    expect(breathe).not.toMatch(/opacity:\s*0(?:\.0)?\s*;/);
  });

  it("reduced-motion 下延迟出现的整页/区块占位直接可见", () => {
    const reduced = loadingCss.slice(loadingCss.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".ui-loading.is-delayed");
    expect(reduced).toContain("opacity: 1");
    expect(reduced).toContain("animation: none");
  });

  it("spinner 颜色走 currentColor / 语义 Token，规则内不出现硬编码 hex", () => {
    const spinnerRules = RULES.filter((r) => r.selector.includes(".ui-spinner"));
    expect(spinnerRules.length).toBeGreaterThan(0);
    for (const r of spinnerRules) {
      expect(r.body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    expect(rule('[data-tone="brand"]')?.body).toContain("var(--color-brand)");
    expect(rule('[data-tone="muted"]')?.body).toContain("var(--color-text-muted)");
  });

  it("reduced-motion 环境下组件仍渲染完整可读语义（matchMedia mock）", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));

    const { container } = render(<LoadingState density="block" title="正在读取卷章…" />);
    const root = container.querySelector(".ui-loading") as HTMLElement;
    expect(root.getAttribute("role")).toBe("status");
    expect(root.getAttribute("aria-live")).toBe("polite");
    expect(root.getAttribute("aria-busy")).toBe("true");
    expect(root.querySelector(".ui-spinner")).not.toBeNull();

    const sp = render(<Spinner label="正在读取任务" />);
    const sroot = sp.container.querySelector(".ui-spinner") as HTMLElement;
    expect(sroot.getAttribute("role")).toBe("img");
    expect(sroot.getAttribute("aria-label")).toBe("正在读取任务");
    expect(sroot.getAttribute("aria-hidden")).toBeNull();
  });
});
