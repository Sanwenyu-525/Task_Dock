//! 全局间距契约（2026-12-05）。
//!
//! 规范事实源：`docs/ui-themes/14-enterprise-design-system.md` §5。
//! - 页面左右留白：桌面 24、窄窗 16；
//! - 卡片网格间距 14，卡片内距 16/18；
//! - 同一组信息内部用 4/8/12，不靠 2/3/5/7 之类碎值制造层级。
//!
//! 本测试只锁全局 Token 与共享组件的落值，页面私有细节仍由真实窗口走查。

import { describe, expect, it } from "vitest";
import tokensCss from "./styles-tokens.css?raw";
import { appStylesCss as appCss } from "./test/stylesCssSource";
import componentsCss from "./styles-components.css?raw";
import projectPanelCss from "./workbench/ProjectWorkspacePanel.css?raw";
import workbenchCss from "./workbench/workbench.css?raw";

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

function ruleBody(css: string, selector: string): string {
  const clean = stripComments(css);
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]
      .split(",")
      .map((part) => part.trim().replace(/\s+/g, " "));
    if (selectors.includes(selector)) return match[2];
  }
  return "";
}

describe("全局间距规范", () => {
  it("页面留白、卡片网格与卡片内距与规范一致", () => {
    expect(stripComments(tokensCss)).toMatch(/--page-pad-x:\s*24px/);
    expect(stripComments(tokensCss)).toMatch(/--card-gap:\s*14px/);
    expect(stripComments(appCss)).toMatch(/--layout-gap:\s*14px/);
    expect(stripComments(tokensCss)).toMatch(
      /@media \(max-width: 640px\)\s*\{\s*:root\s*\{\s*--page-pad-x:\s*16px/,
    );
  });

  it("共享 DataCard 使用卡片内距 Token，而不是更紧的局部值", () => {
    const body = ruleBody(componentsCss, ".ui-data-card");
    expect(body).toContain("padding: var(--card-pad-y) var(--card-pad-x)");
    expect(body).toContain("gap: var(--space-2)");
  });

  it("项目概览统计卡使用 14px 卡间距和紧凑卡片内距", () => {
    const stats = ruleBody(projectPanelCss, ".ws-overview-novel .ws-overview-stats");
    expect(stats).toContain("gap: var(--space-3-5)");
    const stat = ruleBody(projectPanelCss, ".ws-overview-novel .ws-stat");
    expect(stat).toContain("padding: var(--space-3) var(--space-3-5)");
    expect(stat).toContain("gap: var(--space-1)");
  });

  it("首页上下留白对称，不再出现 20/26 的非对称尾值", () => {
    const body = ruleBody(workbenchCss, ".wb-home-slot");
    expect(body).toContain("padding: var(--space-6) var(--layout-page-gutter)");
    expect(body).not.toContain("26px");
  });

  it("工作台卡片左右内距与行起排线共用全局卡片内距 Token", () => {
    // 卡片内距不再写死 18px：左右同值只能来自 --card-pad-x，
    // 否则「今日重点」的行（内距 + 行内距）与「工作空间项目」的项目卡
    // 起排线相差 4px，同页两张卡的左右内距不一致。
    const clean = stripComments(workbenchCss).replace(/\s+/g, " ");
    expect(clean).toContain("padding: var(--card-pad-y) var(--card-pad-x)");
    expect(clean).not.toMatch(/padding: var\(--space-4\) 18px var\(--space-4\)/);
    expect(clean).toContain(".wb-home .wb-row { padding-inline: 0; }");

    const row = ruleBody(workbenchCss, ".wb-home .wb-row");
    expect(row).toContain("padding-inline: 0");
  });
});
