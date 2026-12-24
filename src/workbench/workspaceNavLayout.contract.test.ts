//! 工作空间导航布局契约（NAV-LAYOUT-01…05）。
//!
//! jsdom 不做真实布局，因此这里只守卫**CSS 结构契约**（选择器 + 声明）与 TS 常量的
//! 同步关系；「导航是否真的不动」「滚动条是否只有两条」由真实浏览器脚本
//! `scripts/acceptance-workspace-nav.mjs` 度量。
//!
//! 这些断言的价值：把本次修复的关键约束（固定行高 Grid、子项独立滚动、固定宽度档位、
//! 不使用 `position: fixed`）钉在测试里，后续改动破坏结构时直接失败，而不是等截图发现。

import { describe, expect, it } from "vitest";
import immersiveCss from "./immersiveWorkspace.css?raw";
import workbenchCss from "./workbench.css?raw";
import sectionNavCss from "../components/ui/section-navigation.css?raw";
import {
  WORKSPACE_NAV_WIDTH_EXPANDED,
  WORKSPACE_NAV_WIDTH_RAIL,
} from "../lib/workbenchLayout";

/** 取选择器后第一个声明块（不含嵌套块；本文件用到的选择器都是平铺声明）。 */
function declarationBlock(css: string, selector: string): string {
  const index = css.indexOf(selector);
  expect(index, `缺少选择器 ${selector}`).toBeGreaterThanOrEqual(0);
  const start = css.indexOf("{", index);
  const end = css.indexOf("}", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return css.slice(start + 1, end);
}

const shell = declarationBlock(immersiveCss, "\n.wb-project.wb-project-immersive {");
const main = declarationBlock(immersiveCss, "\n.wb-project.wb-project-immersive > .wb-project-main {");
const nav = declarationBlock(immersiveCss, "\n.ws-nav {");
const navBody = declarationBlock(immersiveCss, "\n.ws-nav-body {");
const navGroups = declarationBlock(immersiveCss, "\n.ws-nav-groups {");
const navFoot = declarationBlock(immersiveCss, "\n.ws-nav-foot {");
const mainColumn = declarationBlock(immersiveCss, "\n.wb-project-main {");
const immersiveHost = declarationBlock(
  workbenchCss,
  '.wb-root[data-workspace-immersive="true"] .tab-content-workspace {',
);

describe("NAV-LAYOUT-01：宽度使用显式像素变量", () => {
  it("网格列宽来自 --ws-nav-width，不用百分比或 clamp 挤压主内容", () => {
    expect(shell).toContain("grid-template-columns: var(--ws-nav-width");
    expect(shell).not.toMatch(/grid-template-columns:[^;]*%/);
    expect(shell).not.toMatch(/grid-template-columns:[^;]*clamp\(/);
    expect(shell).toContain("minmax(0, 1fr)");
  });

  it("CSS 兜底宽度与 TS 展开档常量一致", () => {
    const match = shell.match(/var\(--ws-nav-width,\s*(\d+)px\)/);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBe(WORKSPACE_NAV_WIDTH_EXPANDED);
  });

  it("图标轨阈值落在两档之间（否则展开档藏文字 / 图标轨露文字）", () => {
    const match = immersiveCss.match(/@container\s+ws-nav\s*\(max-width:\s*(\d+)px\)/);
    expect(match).not.toBeNull();
    const threshold = Number(match![1]);
    expect(threshold).toBeGreaterThan(WORKSPACE_NAV_WIDTH_RAIL);
    expect(threshold).toBeLessThan(WORKSPACE_NAV_WIDTH_EXPANDED);
  });
});

describe("NAV-LAYOUT-02：固定行高 Grid + 子项独立滚动", () => {
  it("工作空间主体把唯一一行钉成容器剩余高度，并裁掉外部溢出", () => {
    expect(shell).toContain("grid-template-rows: minmax(0, 1fr)");
    expect(shell).toContain("height: 100%");
    expect(shell).toContain("overflow: hidden");
    expect(shell).toContain("min-height: 0");
  });

  it("侧栏不整体滚动：脚固定，只有列表区滚动", () => {
    expect(nav).toContain("overflow: hidden");
    expect(nav).toContain("height: 100%");
    expect(nav).toContain("min-height: 0");
    expect(navBody).toContain("flex: 1 1 auto");
    expect(navBody).toContain("min-width: 0");
    expect(navBody).toContain("min-height: 0");
    expect(navBody).toContain("overflow: hidden");
    expect(navGroups).toContain("overflow-y: auto");
    expect(navGroups).toContain("overflow-x: hidden");
    expect(navFoot).toContain("flex: 0 0 auto");
  });

  it("分组行不被 flex 压缩；子列表不再出第二层滚动条", () => {
    const groupBlock = declarationBlock(immersiveCss, "\n.ws-nav-group {");
    expect(groupBlock).toContain("flex: 0 0 auto");
    const subBlock = declarationBlock(immersiveCss, "\n.ws-nav .ws-nav-sub {");
    expect(subBlock).toContain("overflow: visible");
    expect(subBlock).toContain("flex: 0 0 auto");
  });

  it("主列是唯一页面滚动容器", () => {
    expect(mainColumn).toContain("min-width: 0");
    expect(mainColumn).toContain("min-height: 0");
    expect(main).toContain("overflow-y: auto");
    expect(main).toContain("overflow-x: hidden");
    expect(main).toContain("overscroll-behavior: contain");
  });

  it("滚动容器给焦点环留出内边距和 scroll-padding，不裁切首末项", () => {
    expect(navGroups).toContain("padding: var(--space-1)");
    expect(navGroups).toContain("scroll-padding: 4px 2px");
    const flat = declarationBlock(immersiveCss, "\n.ws-nav-list {");
    expect(flat).toContain("padding-block: var(--space-1)");
    expect(flat).toContain("scroll-padding-block: 4px");
  });

  it("二级导航当前项仍必须显示焦点环，不被 is-active 投影覆盖", () => {
    const activeIndex = sectionNavCss.indexOf(".section-nav-item.is-active {");
    const focusIndex = sectionNavCss.indexOf(".section-nav-item.is-active:focus-visible");
    expect(activeIndex).toBeGreaterThanOrEqual(0);
    expect(focusIndex).toBeGreaterThan(activeIndex);
    const rule = declarationBlock(
      sectionNavCss,
      "\n.section-nav-item.is-active:focus-visible,",
    );
    expect(rule).toContain("box-shadow: var(--focus-ring)");
    expect(immersiveCss).toContain(".ws-nav .section-nav-item.is-active:focus-visible");
  });

  it("沉浸态下页面宿主不再自己滚动（滚动交给工作空间主体）", () => {
    const host = declarationBlock(
      workbenchCss,
      '.wb-root[data-workspace-immersive="true"] .tab-content-workspace {',
    );
    expect(host).toContain("overflow: hidden");
  });
});

describe("NAV-LAYOUT-03：禁止脱离布局体系的伪固定", () => {
  it("侧栏不使用 position: fixed / sticky", () => {
    const navRelated = immersiveCss
      .split("\n")
      .filter((line) => !line.trim().startsWith("*") && !line.trim().startsWith("/*"));
    expect(navRelated.join("\n")).not.toMatch(/position:\s*(fixed|sticky)/);
  });
});

describe("NAV-LAYOUT-04：导航面与全局导航统一", () => {
  it("两侧导航都使用抬升面，不用 surface-base 叠铺窗口渐变", () => {
    const globalNav = declarationBlock(workbenchCss, "\n.wb-nav {");
    expect(globalNav).toContain("background: var(--surface-raised)");
    expect(globalNav).not.toContain("background: var(--surface-base)");
    expect(nav).toContain("background: var(--surface-raised)");
    expect(nav).not.toContain("background: var(--surface-base)");
  });

  it("专属侧栏不再画独立卡片外框/圆角", () => {
    expect(nav).toContain("border: 0");
    expect(nav).toContain("border-radius: 0");
  });
});

describe("NAV-LAYOUT-05：沉浸专属导航贴边", () => {
  it("内容宿主取消外边距，侧栏与主列之间不留额外 gap", () => {
    expect(immersiveHost).toContain("padding: 0");
    expect(shell).toContain("gap: 0");
  });

  it("页面内边距移入主列，正文仍与侧栏保持距离", () => {
    expect(main).toContain("padding: var(--space-4) var(--space-5)");
  });

  it("侧栏只用右边线与内容分隔，不画四边卡片框", () => {
    expect(nav).toContain("border-inline-end: 1px solid var(--color-border-default)");
  });
});

describe("NAV-LAYOUT-06：专属导航与全局导航同一行首", () => {
  it("不再渲染工作空间头部，首行直接是入口", () => {
    expect(immersiveCss).not.toContain(".ws-nav-head");
  });

  it("行首 gutter 与全局导航的空手柄槽同宽，图标/文字落在同一列", () => {
    expect(nav).toContain("--ws-nav-leading-gutter");
    const groupBlock = declarationBlock(immersiveCss, "\n.ws-nav-group-btn {");
    expect(groupBlock).toContain("padding-inline: var(--ws-nav-leading-gutter)");
    expect(groupBlock).toContain("gap: var(--space-1-5)");
    const leafBlock = declarationBlock(
      immersiveCss,
      '\n.ws-nav .section-nav[data-orientation="vertical"] .section-nav-item {',
    );
    expect(leafBlock).toContain(
      "calc(var(--ws-nav-leading-gutter) + var(--space-1))",
    );
    const iconBlock = declarationBlock(immersiveCss, "\n.ws-nav .section-nav-icon {");
    expect(iconBlock).toContain("width: 18px");
    expect(iconBlock).toContain("height: 18px");
  });

  it("二级子项引导线穿过父级图标中心，图标相对引导线留 5px 间隙", () => {
    const subBlock = declarationBlock(
      immersiveCss,
      "\n.ws-nav .section-nav.ws-nav-sub {",
    );
    expect(subBlock).toContain("--side-nav-guide-gap: 5px");
    expect(subBlock).toContain("var(--side-nav-guide-center) + var(--side-nav-guide-gap)");
  });
});
