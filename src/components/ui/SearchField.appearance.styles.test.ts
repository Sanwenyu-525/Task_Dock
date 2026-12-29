//! SearchField 外观变体层叠守卫（2026-12-26）。
//!
//! 背景：`@layer components`（styles-components.css）晚于 `@layer ui` 生效，普通声明
//! 无视特异性获胜。它原有的 `.ui-search` classic 统一规则若不排除外观变体，会把
//! `ui-search--compact / --capsule / --outline / --pill` 的高度、内边距、圆角、底色
//! 与聚焦环压回默认 32px 输入框（capsule 在 7 处胶囊面板、compact 在约 30 处工具栏
//! 实际使用）。这里用 `?raw` 锁住约束：外观变体不被 classic 规则命中，compact 只让出
//! 几何尺寸（高度 / 内边距），表面与字号仍沿用 classic 统一值。

import { describe, expect, it } from "vitest";

import componentsCss from "../../styles-components.css?raw";
import formControlsCss from "../../styles-ui/form-controls.css?raw";

interface Rule {
  selector: string;
  body: string;
}

function parseRules(css: string): Rule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].replace(/\s+/g, " ").trim(),
    body: m[2],
  }));
}

function selectorParts(rule: Rule): string[] {
  return rule.selector.split(",").map((part) => part.trim());
}

const APPEARANCE_VARIANTS = [".ui-search--capsule", ".ui-search--outline", ".ui-search--pill"];

const componentRules = parseRules(componentsCss);
const searchRules = componentRules.filter((rule) =>
  selectorParts(rule).some((part) => /\.ui-search(?![\w-])/.test(part)),
);

describe("SearchField 外观变体层叠守卫", () => {
  it("components 层仍保留 SearchField 的 classic 规则（表面 / 几何 / size-sm / 聚焦）", () => {
    expect(searchRules.length).toBeGreaterThanOrEqual(4);
  });

  it("classic 表面规则排除 capsule / outline / pill，compact 仍沿用统一表面与字号", () => {
    const surfaceRules = searchRules.filter(
      (rule) =>
        rule.body.includes("background: var(--field-bg)") && rule.body.includes("font-size: var(--font-size-secondary)"),
    );
    expect(surfaceRules.length).toBeGreaterThanOrEqual(1);
    for (const rule of surfaceRules) {
      for (const part of selectorParts(rule)) {
        if (!/\.ui-search(?![\w-])/.test(part)) continue;
        for (const variant of APPEARANCE_VARIANTS) {
          expect(part, `表面规则未排除 ${variant}：${part}`).toContain(`:not(${variant})`);
        }
      }
    }
  });

  it("classic 几何规则（高度 / 内边距）排除全部四个变体，compact 的 26px 不被压回 32px", () => {
    const geometryRules = searchRules.filter(
      (rule) => rule.body.includes("min-height: var(--control-height)") && rule.body.includes("padding: 0 var(--space-2-5)"),
    );
    expect(geometryRules.length).toBe(1);
    for (const part of selectorParts(geometryRules[0])) {
      if (!/\.ui-search(?![\w-])/.test(part)) continue;
      for (const variant of [".ui-search--compact", ...APPEARANCE_VARIANTS]) {
        expect(part, `几何规则未排除 ${variant}：${part}`).toContain(`:not(${variant})`);
      }
    }
  });

  it("size-sm 规则排除全部四个变体（避免 compact 被压成 28px / 12px）", () => {
    const sizeRules = searchRules.filter((rule) =>
      selectorParts(rule).some((part) => /\.ui-search\.size-sm(?![\w-])/.test(part)),
    );
    expect(sizeRules.length).toBe(1);
    for (const part of selectorParts(sizeRules[0])) {
      if (!/\.ui-search(?![\w-])/.test(part)) continue;
      for (const variant of [".ui-search--compact", ...APPEARANCE_VARIANTS]) {
        expect(part, `size-sm 规则未排除 ${variant}：${part}`).toContain(`:not(${variant})`);
      }
    }
  });

  it("classic 聚焦环规则排除 capsule / outline / pill，compact 保留品牌聚焦环", () => {
    const focusRules = searchRules.filter((rule) =>
      selectorParts(rule).some((part) => /\.ui-search(?![\w-])/.test(part) && part.includes(":focus-within")),
    );
    expect(focusRules.length).toBe(1);
    for (const part of selectorParts(focusRules[0])) {
      if (!/\.ui-search(?![\w-])/.test(part)) continue;
      expect(part, "compact 不应被排除出 classic 聚焦环").not.toContain(".ui-search--compact");
      for (const variant of APPEARANCE_VARIANTS) {
        expect(part, `聚焦环规则未排除 ${variant}：${part}`).toContain(`:not(${variant})`);
      }
    }
  });

  it("四个变体样式仍保留在 @layer ui 的 form-controls.css 中", () => {
    for (const selector of [
      ".ui-search--compact",
      ".ui-search.ui-search--capsule",
      ".ui-search.ui-search--capsule:focus-within",
      ".ui-search.ui-search--outline",
      ".ui-search.ui-search--outline:focus-within",
      ".ui-search.ui-search--pill",
      ".ui-search.ui-search--pill:focus-within",
    ]) {
      expect(formControlsCss, `form-controls.css 缺少变体规则 ${selector}`).toContain(selector);
    }
  });
});