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
import { appStylesCss as appCss } from "./test/stylesCssSource";
import { readCssSource } from "./test/readCssSource";
import themeCss from "./styles-themes.css?raw";
import primitivesCss from "./styles-ui/primitives.css?raw";
import { shelfCss } from "./test/shelfCssSource";
import { clipboardPageCss as clipboardCss } from "./test/clipboardPageCss";
import lifeCss from "./components/life/life-ui.css?raw";
import appsCss from "./components/apps/apps-page.css?raw";
import workbenchCss from "./workbench/workbench.css?raw";
import devCss from "./components/workbench/devWorkbenchPanel.css?raw";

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
      /--layout-page-gutter:\s*var\(--page-pad-x\)/,
    );
    expect(stripComments(workbenchCss)).toMatch(/@container wb-content \(max-width: 620px\)\s*\{[^{}]+\{\s*--layout-page-gutter:\s*var\(--space-4\)/);
    const gutter = ruleBody(primitivesCss, ".ui-page-gutter");
    expect(gutter).toMatch(/padding-inline:\s*var\(--layout-page-gutter/);
    expect(gutter).not.toMatch(/padding-left|padding-right/);
  });


  it("复用外壳实际水平占位，桌面和紧凑宽度都不重复留白", () => {
    const shared = stripComments(themeCss);
    expect(shared).toContain("--tab-shell-inset-inline: var(--space-2-5)");
    expect(shared).toContain("--tab-shell-inset-inline: var(--space-2)");
    expect(shared).toContain("calc(var(--layout-page-gutter) - var(--tab-shell-inset-inline))");
  });

  it("整块内容内边距只有水平方向走响应式留白", () => {
    const contentPad = ruleBody(primitivesCss, ".ui-content-pad");
    expect(contentPad).toMatch(/padding-inline:\s*var\(--layout-page-gutter/);
    expect(contentPad).toMatch(/padding-block:\s*var\(--layout-page-pad/);
  });

  it("页面级留白已接入：剪贴板、生活页与应用页统一走 Token", () => {
    expect(ruleBody(clipboardCss, ".clipboard-page")).toMatch(
      /padding-inline:\s*var\(--layout-page-gutter/,
    );
    expect(ruleBody(lifeCss, ".life-panel")).toMatch(/var\(--layout-page-gutter/);
    expect(ruleBody(appsCss, ".workspace-split__main .apps-body")).toMatch(
      /padding-inline:\s*var\(--layout-page-gutter/,
    );
  });
});

describe("开发工作台卡片", () => {
  it("标题与内容使用全局留白，配对卡片共享等宽列", () => {
    expect(ruleBody(devCss, ".a02-dev-workbench")).toContain("var(--layout-page-gutter-remainder, var(--layout-page-gutter))");
    expect(ruleBody(devCss, ".a02-dev-workbench .wb-dev-grid")).toContain("align-items: stretch");
    expect(ruleBody(devCss, ".a02-dev-workbench .wb-dev-grid")).toMatch(/repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(ruleBody(devCss, ".a02-dev-workbench")).toContain("--dev-card-track-max: 29rem");
    expect(ruleBody(devCss, ".a02-dev-workbench .wb-dev-stack")).toContain("max-inline-size: var(--dev-card-deck-max)");
    expect(stripComments(devCss)).toContain("@container ui-page (max-width: 720px)");
    expect(stripComments(devCss)).not.toMatch(/grid-template-columns:[^;]+(?:1\.6fr|1\.2fr|1\.35fr)/);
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

    // 固定文件夹网格已随列表看板拆分迁到 ShelfListBoard（ShelfWorkspace 只做工作区壳）。
    const workspaceSource = readFileSync(
      join(repo, "src/components/shelf/ShelfListBoard.tsx"),
      "utf8",
    );
    expect(workspaceSource).toContain('className="shelf-folder-grid ui-adaptive-grid"');
  });
});


describe("用户冻结：资源管理概览选中态", () => {
  it("保护资源分类当前选中项的主题底色、细描边、柔和内高亮和字重", () => {
    const workspace = readFileSync(join(repo, "src/components/resource/resource-workspace.css"), "utf8");
    const main = readCssSource("src/styles-resource.css");
    const body = ruleBody(workspace, ".resource-rail .resource-segment.active");
    expect(body).toContain("background: var(--accent-soft)");
    expect(body).toContain("border-color: color-mix(in srgb, var(--accent) 30%, var(--border-subtle))");
    expect(body).toContain("color: var(--text-primary)");
    expect(ruleBody(workspace, ".resource-rail .resource-segment")).toContain("border-radius: var(--radius-sm)");
    expect(main).toMatch(/\.resource-segment\.active\s*\{\s*font-weight:\s*650;[\s\S]*?box-shadow:\s*inset 0 0 0 1px color-mix\(in srgb, var\(--accent\) 20%, transparent\);/);
  });
});

describe("页面级分隔线与工作流空态", () => {
  it("只有保险箱页顶栏的结构线越过对称内距，正文仍由同一边距控制", () => {
    const vault = readFileSync(join(repo, "src/components/vault/vault-ui.css"), "utf8");
    // 顶栏已随保险箱首页拆分迁到 VaultHome（VaultPanel 只是锁屏/首页/引导的壳）。
    const jsx = readFileSync(join(repo, "src/components/vault/panel/VaultHome.tsx"), "utf8");
    expect(ruleBody(vault, ".vault-home")).toContain("--vault-content-inset: var(--layout-page-gutter-remainder");
    expect(ruleBody(vault, ".vault-topbar")).toContain("var(--tab-shell-inset-inline, 0px)");
    expect(jsx).toContain('className="vault-topbar ui-page-boundary"');
    expect(ruleBody(primitivesCss, ".ui-page-boundary::after")).toContain("inset-inline: calc(-1 * var(--ui-page-boundary-bleed, 0px))");
    expect(ruleBody(primitivesCss, ".ui-page-boundary::after")).toContain("pointer-events: none");
  });

  it("工作流只有未运行态复用居中 EmptyState，执行步骤不受影响", () => {
    const source = readFileSync(join(repo, "src/components/workflows/WorkflowsPanel.tsx"), "utf8");
    expect(source).toMatch(/<EmptyState\s+className="wf-current-empty"[\s\S]+?从模板创建/);
    const css = readFileSync(join(repo, "src/components/workflows/workflows-page.css"), "utf8");
    expect(ruleBody(css, ".workflows-panel .wf-current > .wf-current-empty")).toContain("justify-content: center");
    expect(ruleBody(css, ".workflows-panel .wf-current-step")).not.toContain("justify-content: center");
  });
});
