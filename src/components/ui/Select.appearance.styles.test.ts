//! Select 外观变体层叠守卫（2026-12-26）。
//!
//! 背景：`@layer components`（styles-components.css）晚于 `@layer ui` 生效，普通声明
//! 无视特异性获胜。它原有的 `.ui-select-trigger` / `.ui-select-popover` / `.ui-option`
//! 等 classic 统一规则若不排除外观变体，会把 `appearance="island"` / `"chips"`（以及
//! Popover / DropdownMenu / Combobox command 的同类变体）的高度、圆角、底色与选中态
//! 整组压回 classic。这里用 `?raw` 读原文锁住「classic 规则不命中变体」这一约束。

import { describe, expect, it } from "vitest";

import componentsCss from "../../styles-components.css?raw";
import dropdownCss from "../../styles-ui/dropdown.css?raw";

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

const componentRules = parseRules(componentsCss);

function selectorParts(rule: Rule): string[] {
  return rule.selector.split(",").map((part) => part.trim());
}

describe("Select 外观变体层叠守卫", () => {
  it("components 层的 Select 触发器规则全部排除 appearance-island / appearance-chips", () => {
    const triggerRules = componentRules.filter((rule) =>
      selectorParts(rule).some((part) => /\.ui-select-trigger(?![\w-])/.test(part)),
    );
    // 基础 / size-sm / hover / is-open+focus-visible 四条
    expect(triggerRules.length).toBeGreaterThanOrEqual(4);
    for (const rule of triggerRules) {
      for (const part of selectorParts(rule)) {
        if (!/\.ui-select-trigger(?![\w-])/.test(part)) continue;
        expect(part, `未排除外观变体的触发器规则：${part}`).toContain(":not(.appearance-island)");
        expect(part, `未排除外观变体的触发器规则：${part}`).toContain(":not(.appearance-chips)");
      }
    }
  });

  it("components 层的 Combobox 触发器规则排除 appearance-command", () => {
    const comboboxRules = componentRules.filter((rule) =>
      selectorParts(rule).some((part) => /\.ui-combobox(?![\w-])/.test(part)),
    );
    expect(comboboxRules.length).toBeGreaterThanOrEqual(4);
    for (const rule of comboboxRules) {
      for (const part of selectorParts(rule)) {
        if (!/\.ui-combobox(?![\w-])/.test(part)) continue;
        expect(part, `未排除外观变体的 Combobox 规则：${part}`).toContain(":not(.appearance-command)");
      }
    }
  });

  it("components 层的浮层圆角规则不命中各外观变体", () => {
    const radiusRule = componentRules.find(
      (rule) => rule.body.includes("border-radius: var(--menu-radius)") && rule.selector.includes(".ui-select-popover"),
    );
    expect(radiusRule).toBeTruthy();
    const selector = radiusRule!.selector;
    expect(selector).toContain(".ui-popover:not(.ui-popover--island):not(.ui-popover--glass)");
    expect(selector).toContain(".ui-menu-popover:not(.appearance-island):not(.appearance-grid)");
    expect(selector).toContain(".ui-select-popover:not(.appearance-island):not(.appearance-chips)");
    expect(selector).toContain(".ui-combobox-popover:not(.appearance-command)");
  });

  it("components 层的 .ui-option 规则只作用于 classic 弹层内的选项", () => {
    const optionRules = componentRules.filter((rule) =>
      selectorParts(rule).some((part) => /\.ui-option(?![\w-])/.test(part)),
    );
    expect(optionRules.length).toBeGreaterThanOrEqual(3);
    const allowedPrefixes = [
      ".ui-select-popover:not(.appearance-island):not(.appearance-chips) .ui-option",
      ".ui-combobox-popover:not(.appearance-command) .ui-option",
    ];
    for (const rule of optionRules) {
      for (const part of selectorParts(rule)) {
        if (!/\.ui-option(?![\w-])/.test(part)) continue;
        expect(
          allowedPrefixes.some((prefix) => part.startsWith(prefix)),
          `未限定在 classic 弹层内的选项规则：${part}`,
        ).toBe(true);
      }
    }
  });

  it("外观变体样式仍保留在 @layer ui 的 dropdown.css 中", () => {
    for (const selector of [
      ".ui-select-trigger.appearance-island",
      ".ui-select-trigger.appearance-chips",
      ".ui-select-popover.appearance-island .ui-option.is-selected",
      ".ui-select-popover.appearance-chips .ui-option.is-selected",
      ".ui-combobox.appearance-command",
    ]) {
      expect(dropdownCss, `dropdown.css 缺少变体规则 ${selector}`).toContain(selector);
    }
  });
});