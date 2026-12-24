//! 首页滚动条契约（2026-12-16）。
//!
//! 背景：用户反馈首页「最近任务」卡片的滚动条做得不好——回落到了全局实色
//! `--border-strong`（#cbd5e1）直条，色重且零距离贴着「待处理」文字，
//! 没有悬停反馈，在白色卡片里像一根多出来的分隔线。
//!
//! 这里锁住重做后的口径（只守 CSS 契约，像素观感由真实浏览器走查）：
//! 1) 首页列表卡片与首页整页滚动容器统一：8px 命中带内嵌 4px 胶囊 thumb
//!    （2px 透明边框 + padding-box 裁切），透明轨道；
//! 2) thumb 静止低对比、悬停 / 拖动逐级加深，不再是一根实色条；
//! 3) 列表把滚动条带借进卡片右侧内距（容器多占 8px、内容内收 6px），
//!    列表行与标题右缘对齐、与 thumb 至少留 8px 间隙；
//! 4) 上一级若设过标准 `scrollbar-color` 会被继承并令 `::-webkit` 失效，显式重置。

import { describe, expect, it } from "vitest";
import workbenchCss from "./workbench.css?raw";

const clean = workbenchCss.replace(/\/\*[\s\S]*?\*\//g, "");

/** 取某个选择器的第一条规则体（选择器按逗号拆分后完全匹配）。 */
function ruleBody(css: string, selector: string): string {
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]
      .split(",")
      .map((part) => part.trim().replace(/\s+/g, " "));
    if (selectors.includes(selector)) return match[2];
  }
  return "";
}

/** 取某个选择器所有规则体的拼接（同一选择器可出现在分组规则与独立规则里）。 */
function allRuleBodies(css: string, selector: string): string {
  let out = "";
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]
      .split(",")
      .map((part) => part.trim().replace(/\s+/g, " "));
    if (selectors.includes(selector)) out += match[2] + "\n";
  }
  return out;
}

const THUMB_REST = ".wb-home-slot::-webkit-scrollbar-thumb";
const THUMB_HOVER = ".wb-home-slot::-webkit-scrollbar-thumb:hover";
const THUMB_ACTIVE = ".wb-home-slot::-webkit-scrollbar-thumb:active";
const LIST_THUMB_REST = ".wb-panel > .wb-rowlist::-webkit-scrollbar-thumb";
const LIST_THUMB_HOVER = ".wb-panel > .wb-rowlist::-webkit-scrollbar-thumb:hover";
const LIST_THUMB_ACTIVE = ".wb-panel > .wb-rowlist::-webkit-scrollbar-thumb:active";

describe("首页滚动条", () => {
  it("首页整页与列表卡片共用 8px 命中带 + 4px 胶囊 thumb", () => {
    const page = ruleBody(clean, ".wb-home-slot::-webkit-scrollbar");
    const list = ruleBody(clean, ".wb-panel > .wb-rowlist::-webkit-scrollbar");
    for (const body of [page, list]) {
      expect(body).toContain("width: 8px");
      expect(body).toContain("height: 8px");
    }
    const track = ruleBody(clean, ".wb-home-slot::-webkit-scrollbar-track");
    expect(track).toContain("background: transparent");
    expect(ruleBody(clean, ".wb-panel > .wb-rowlist::-webkit-scrollbar-track")).toContain(
      "background: transparent",
    );

    for (const selector of [THUMB_REST, LIST_THUMB_REST]) {
      const thumb = ruleBody(clean, selector);
      // 2px 透明边框 + padding-box 裁切 = 8px 命中带里 4px 视觉 thumb（两侧各 2px 呼吸）
      expect(thumb).toContain("border: 2px solid transparent");
      expect(thumb).toContain("background-clip: padding-box");
      expect(thumb).toContain("border-radius: var(--radius-pill)");
      expect(thumb).toContain("color-mix(in srgb, var(--text-tertiary) 24%, transparent)");
    }
  });

  it("thumb 悬停 / 拖动逐级加深，静止不再用实色 --border-strong", () => {
    expect(ruleBody(clean, THUMB_HOVER)).toContain("var(--text-tertiary) 48%");
    expect(ruleBody(clean, THUMB_ACTIVE)).toContain("var(--text-tertiary) 64%");
    expect(ruleBody(clean, LIST_THUMB_HOVER)).toContain("var(--text-tertiary) 48%");
    expect(ruleBody(clean, LIST_THUMB_ACTIVE)).toContain("var(--text-tertiary) 64%");
    for (const selector of [THUMB_REST, THUMB_HOVER, THUMB_ACTIVE, LIST_THUMB_REST, LIST_THUMB_HOVER, LIST_THUMB_ACTIVE]) {
      expect(ruleBody(clean, selector)).not.toContain("var(--border-strong)");
    }
  });

  it("列表滚动条带借进卡片右侧内距：行右缘与标题对齐、与 thumb 留出间隙", () => {
    const list = allRuleBodies(clean, ".wb-panel > .wb-rowlist");
    // 容器向右借 8px（= 滚动条宽度）；内容盒再内收 6px
    expect(list).toContain("margin-inline-end: calc(var(--space-2) * -1)");
    expect(list).toContain("padding-inline-end: var(--space-1-5)");
    // 带滚动列表的卡片：标题行同步内收，右缘与列表行 / 分隔线右缘同一条线
    const head = allRuleBodies(clean, ".wb-panel:has(> .wb-rowlist) > .wb-panel-head");
    expect(head).toContain("padding-inline-end: var(--space-1-5)");
    // 首页行的左起排线仍是 0（卡片内距唯一来源），不得回退成叠内距
    expect(allRuleBodies(clean, ".wb-home .wb-row")).toContain("padding-inline: 0");
  });

  it("显式重置继承的标准 scrollbar 属性，避免 ::-webkit 伪元素被忽略", () => {
    const reset = ruleBody(clean, ".wb-home-slot");
    // 同一规则体里同时列出 .wb-home-slot 与 .wb-panel > .wb-rowlist
    expect(clean).toMatch(
      /\.wb-home-slot,\s*\.wb-panel > \.wb-rowlist\s*\{[^}]*scrollbar-width:\s*auto;[^}]*scrollbar-color:\s*auto;/,
    );
    expect(reset.length).toBeGreaterThan(0);
  });
});