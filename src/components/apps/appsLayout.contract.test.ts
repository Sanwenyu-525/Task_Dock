//! 应用中心布局契约（APPS-LAYOUT-01，2026-12-01）。
//!
//! jsdom 不做真实布局，因此这里只守卫 CSS 结构契约；「应用列表真的能滚到底、
//! 最后一行完整可见」由真实窗口截图与 DOM 度量验证。
//!
//! 背景：`.apps-body` 是嵌套在 WorkspaceSplit 主区里的 `.page-scroll`，
//! 共享规则 `.page-fill > .page-scroll` 只匹配页面根的直接子级；主区
//! `overflow:hidden` 会把超出的磁贴直接裁掉，表现为应用列表无法滚动。

import { describe, expect, it } from "vitest";
import appsCss from "./apps-page.css?raw";

/** 取选择器后第一个声明块（本文件守卫的选择器是平铺声明）。 */
function declarationBlock(css: string, selector: string): string {
  const index = css.indexOf(selector);
  expect(index, `缺少选择器 ${selector}`).toBeGreaterThanOrEqual(0);
  const start = css.indexOf("{", index);
  const end = css.indexOf("}", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return css.slice(start + 1, end);
}

describe("APPS-LAYOUT-01：应用网格在主区内独立滚动", () => {
  const body = declarationBlock(appsCss, ".workspace-split__main .apps-body");

  it("占满剩余高度并自行承接滚动，不依赖只覆盖直接子级的共享规则", () => {
    expect(body).toMatch(/flex:\s*1 1 auto/);
    expect(body).toMatch(/min-height:\s*0/);
    expect(body).toMatch(/overflow-y:\s*auto/);
    expect(body).toMatch(/overflow-x:\s*hidden/);
    expect(body).toMatch(/overscroll-behavior:\s*contain/);
    expect(body).not.toMatch(/overflow-y:\s*hidden/);
  });

  it("滚动终点留白用语义间距 Token，逻辑属性与物理内边距语义等价", () => {
    // `padding-block` = padding-top + padding-bottom；验收"滚动终点不贴底"
    // 只需确认存在语义等价的上下内边距，不为了迎合测试把现有逻辑属性改成
    // 物理属性（那会破坏同一份样式在 RTL/书写方向上的可维护性）。
    const physicalBottom = /padding-(bottom|block-end):\s*var\(--(space|page-pad)[\w-]*\)/;
    const logicalBlock = /padding-block:\s*var\(--(space|page-pad)[\w-]*\)/;
    expect(physicalBottom.test(body) || logicalBlock.test(body)).toBe(true);
  });
});

describe("APPS-LAYOUT-02：结果标题与计数同行，网格上移补位", () => {
  const title = declarationBlock(appsCss, ".apps-result-title");
  const heading = declarationBlock(appsCss, ".apps-result-title h3");
  const count = declarationBlock(appsCss, ".apps-result-title span");

  it("标题与计数改为同一行基线对齐，不再占两行高度", () => {
    expect(title).toMatch(/flex-direction:\s*row/);
    expect(title).toMatch(/align-items:\s*baseline/);
    expect(title).not.toMatch(/flex-direction:\s*column/);
  });

  it("计数字号与标题字号保持原样，只改排布", () => {
    expect(heading).toMatch(/font-size:\s*13\.5px/);
    expect(count).toMatch(/font-size:\s*var\(--font-size-micro\)/);
  });
});

describe("APPS-LAYOUT-03：左栏分组标题加大加粗", () => {
  const railLabel = declarationBlock(appsCss, ".apps-rail-label");

  it("视图/分类标题使用 caption 字号并加粗，不再是脚注级 10px/650", () => {
    expect(railLabel).toMatch(/font-size:\s*var\(--font-size-caption\)/);
    expect(railLabel).toMatch(/font-weight:\s*700/);
    expect(railLabel).not.toMatch(/font-size:\s*var\(--font-size-10\)/);
  });
});

describe("APPS-LAYOUT-04：网格三列密度与左右余量", () => {
  const grid = declarationBlock(appsCss, ".apps-panel .apps-grid");
  const tile = declarationBlock(appsCss, ".apps-panel .apps-tile");

  it("auto-fit 按最小列宽算列数：主区约 460px 可排三列，不再固定两列", () => {
    expect(grid).toMatch(/--ui-card-min:\s*145px/);
    expect(grid).toMatch(/grid-template-columns:\s*repeat\(\s*auto-fit,/);
    expect(grid).toMatch(/minmax\(min\(var\(--ui-card-min\),\s*100%\),\s*1fr\)/);
    expect(grid).not.toMatch(/auto-fill/);
    expect(grid).toMatch(/gap:\s*var\(--layout-gap/);
  });

  it("单卡上限 + 轨道内居中：行未放满时左右余量均分", () => {
    expect(grid).toMatch(/--ui-card-max:\s*250px/);
    expect(tile).toMatch(/width:\s*100%/);
    expect(tile).toMatch(/max-width:\s*var\(--ui-card-max\)/);
    expect(tile).toMatch(/justify-self:\s*center/);
  });
});
