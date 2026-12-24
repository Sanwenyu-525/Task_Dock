//! 全局文字层级守卫（docs/ui-themes/14-enterprise-design-system.md §4）。
//!
//! 层级必须从页面 → 区块 → 卡片 → 分组递减，且分组/分区标题要明显强于
//! 它下面的条目主文；任何「把标题压成灰色小字」的写法都在这里拦下。

import { describe, expect, it } from "vitest";
import tokensCss from "../styles-tokens.css?raw";
import primitivesCss from "../styles-ui/primitives.css?raw";

const tokenValue = (css: string, name: string): string => {
  const m = css.match(new RegExp(`${name}:\\s*([^;]+);`));
  return m ? m[1].trim() : "";
};

describe("全局文字层级规范", () => {
  it("语义字号阶梯完整且逐级递减", () => {
    const px = (name: string): number => {
      const value = tokenValue(tokensCss, name);
      expect(value, `${name} 未定义`).toMatch(/^\d+px$/);
      return Number(value.replace("px", ""));
    };
    const page = px("--font-size-page-title");
    const section = px("--font-size-section-title");
    const card = px("--font-size-card-title");
    const group = px("--font-size-group-title");
    expect(page).toBeGreaterThan(section);
    expect(section).toBeGreaterThan(card);
    expect(card).toBeGreaterThan(group);
    expect(tokenValue(tokensCss, "--line-height-group-title")).not.toBe("");
    expect(tokenValue(tokensCss, "--font-weight-group-title")).toMatch(
      /--font-weight-bold|\b700\b/,
    );
    expect(tokenValue(tokensCss, "--font-weight-bold")).toBe("700");
  });

  it("全局 .ui-heading 角色类只引用语义 Token", () => {
    const heading = primitivesCss.match(/\.ui-heading--group\s*\{([^}]*)\}/s)?.[1] ?? "";
    expect(heading).toMatch(/font-size:\s*var\(--font-size-group-title\)/);
    expect(heading).toMatch(/line-height:\s*var\(--line-height-group-title\)/);
    expect(heading).toMatch(/font-weight:\s*var\(--font-weight-group-title\)/);
    const section = primitivesCss.match(/\.ui-heading--section\s*\{([^}]*)\}/s)?.[1] ?? "";
    expect(section).toMatch(/font-size:\s*var\(--font-size-section-title\)/);
    const card = primitivesCss.match(/\.ui-heading--card\s*\{([^}]*)\}/s)?.[1] ?? "";
    expect(card).toMatch(/font-size:\s*var\(--font-size-card-title\)/);
  });
});