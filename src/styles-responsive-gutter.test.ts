//! 页面左右留白与自适应网格契约（2026-11-30）。
//!
//! 背景：功能页各自写 14 / 16 / 20 / clamp(6vw) 的水平留白，且卡片网格用
//! `auto-fill + 1fr`，行没放满时余量全落到右侧，出现「左贴边、右一大块空」。
//! 这里锁住两条全局口径：
//! 1) 页面水平留白只有 --layout-page-gutter 一个来源，左右同值；
//! 2) 自适应卡片行统一 auto-fit + 单卡上限 + 居中，余量两侧均分。
//! jsdom 不验证真实排版；本测试只守 CSS 契约，像素结果由真实浏览器走查取证。

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import appCss from "./styles.css?raw";
import primitivesCss from "./styles-ui/primitives.css?raw";
import shelfCss from "./components/shelf/shelf-ui.css?raw";
import clipboardCss from "./components/clipboard/clipboard-page.css?raw";
import lifeCss from "./components/life/life-ui.css?raw";
import appsCss from "./components/apps/apps-page.css?raw";

const repo = process.cwd();
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** 取某个选择器的第一条规则体（选择器按逗号拆分后完全匹配）。 */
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

describe("页面水平留白", () => {
  it("唯一 Token 随内容容器宽度收敛，左右同值", () => {
    expect(stripComments(appCss)).toMatch(
      /--layout-page-gutter:\s*clamp\(12px,\s*1\.4cqi,\s*24px\)/,
    );
    const gutter = ruleBody(primitivesCss, ".ui-page-gutter");
    expect(gutter).toMatch(/padding-inline:\s*var\(--layout-page-gutter/);
    expect(gutter).not.toMatch(/padding-left|padding-right/);
  });

  it("整块内容内边距只有水平方向走响应式留白", () => {
    const contentPad = ruleBody(primitivesCss, ".ui-content-pad");
    expect(contentPad).toMatch(/padding-inline:\s*var\(--layout-page-gutter/);
    expect(contentPad).toMatch(/padding-block:\s*var\(--layout-page-pad/);
  });

  it("页面级留白已接入：剪贴板、生活页与应用页统一走 Token", () => {
    expect(ruleBody(clipboardCss, ".clipboard-page .clip-page-main")).toMatch(
      /padding-inline:\s*var\(--layout-page-gutter/,
    );
    expect(ruleBody(lifeCss, ".life-panel")).toMatch(/var\(--layout-page-gutter/);
    expect(ruleBody(appsCss, ".workspace-split__main .apps-body")).toMatch(
      /padding-inline:\s*var\(--layout-page-gutter/,
    );
  });
});

describe("自适应卡片网格左右余量", () => {
  it("auto-fit + 单卡上限 + 轨道内居中，余量不再全留右侧", () => {
    const grid = ruleBody(primitivesCss, ".ui-adaptive-grid");
    expect(grid).toMatch(/repeat\(\s*auto-fit,/);
    const item = ruleBody(primitivesCss, ".ui-adaptive-grid > *");
    expect(item).toMatch(/max-width:\s*var\(--ui-card-max,\s*var\(--layout-card-max/);
    expect(item).toMatch(/justify-self:\s*center/);
  });

  it("收集与暂存·固定文件夹接入共享网格，不再自写 auto-fill", () => {
    const folderGrid = ruleBody(shelfCss, ".shelf-folder-grid");
    expect(folderGrid).toMatch(/--ui-card-min:\s*200px/);
    expect(folderGrid).toMatch(/--ui-card-max:\s*320px/);
    expect(folderGrid).not.toMatch(/grid-template-columns/);

    const workspaceSource = readFileSync(
      join(repo, "src/components/shelf/ShelfWorkspace.tsx"),
      "utf8",
    );
    expect(workspaceSource).toContain('className="shelf-folder-grid ui-adaptive-grid"');
  });
});
