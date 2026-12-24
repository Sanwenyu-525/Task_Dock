//! 开发工作台页面专属 CSS 契约：锁定五层构图、Token 化间距/字号、
//! 容器查询断点与滚动底部留白。JSDOM 不测真实几何，几何走真机截图验收。

import { describe, expect, it } from "vitest";
import css from "./devWorkbenchPanel.css?raw";

const text = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("开发工作台页面样式契约", () => {
  it("响应式构图：默认双列、窄容器单列、宽容器三列铺展，不出现纵向堆叠列", () => {
    // 默认（中等宽度）双列等高配对。
    expect(text, "缺少默认双列网格").toMatch(
      /\.a02-dev-workbench \.wb-dev-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/,
    );
    // 窄容器（≤720px）退化为单列，不留纵向堆叠列选择器。
    expect(text, "缺少窄容器单列回退").toMatch(
      /@container ui-page \(max-width: 720px\)[\s\S]*?\.a02-dev-workbench \.wb-dev-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/,
    );
    // 宽容器（≥1160px，24 寸档）三列轨道铺展：网格 display:contents，卡片跨整行。
    expect(text, "缺少宽容器三列轨道").toMatch(
      /@container ui-page \(min-width: 1160px\)[\s\S]*?grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/,
    );
    expect(text).toMatch(/\.a02-dev-workbench \.wb-dev-grid\s*\{[^}]*display:\s*contents/);
    expect(text).not.toMatch(/\.wb-dev-col/);
    expect(text).toMatch(/repeat\(auto-fit, minmax\(min\(100%, 220px\), 1fr\)\)/);
  });

  it("间距与字号全部走 Design System 语义 Token", () => {
    expect(text).toMatch(/gap:\s*var\(--card-gap\)/);
    expect(text).toMatch(/margin-bottom:\s*var\(--space-3\)/);
    expect(text).toMatch(/font-size:\s*var\(--font-size-body\)/);
    expect(text).toMatch(/font-size:\s*var\(--font-size-caption\)/);
    expect(text).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(text).toMatch(/padding:[^;]*var\(--space-6\)/);
    // 不新建第二套间距/颜色变量
    expect(text).not.toMatch(/--dev-(gap|color|font-size)/);
  });

  it("响应式只沿用 1000 / 620 容器查询，不新增窗口断点", () => {
    const queries = [...text.matchAll(/@container wb-content \(([^)]*)\)/g)].map((m) => m[1]);
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query, `非既定容器断点：${query}`).toMatch(/(1000px|999px|621px|620px)/);
    }
    expect(text).not.toMatch(/@media \(min-width/);
    expect(text).not.toMatch(/!important/);
  });
});
