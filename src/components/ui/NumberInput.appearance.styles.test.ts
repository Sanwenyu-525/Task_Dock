//! NumberInput 层叠守卫（2026-12-26）。
//!
//! 背景：`@layer components`（styles-components.css）的全局 `input:not(.input-embedded)…`
//! 晚于 `@layer ui` 生效，曾把 `.ui-number-input` 的 `min-height` / `padding`（5px 6px）/
//! `font-size`（12px）/ `line-height` 压成 32px 高、0 10px 内距、13px 字号，导致 default
//! 数值输入整体变高、内容区变窄，pill 内距与行高也偏离设计值。这里用 `?raw` 锁住
//! 「全局输入框基线规则排除 `.ui-number-input`」这一约束。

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

const componentRules = parseRules(componentsCss);
const uiFormControls = parseRules(formControlsCss);

describe("NumberInput 层叠守卫", () => {
  it("components 层全局输入框基线规则排除 .ui-number-input", () => {
    const baseInputRules = componentRules.filter(
      (rule) =>
        rule.body.includes("min-height: var(--control-height)") &&
        rule.selector.includes("input:not(.input-embedded)"),
    );
    expect(baseInputRules.length).toBe(1);
    const inputParts = baseInputRules[0].selector
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.startsWith("input:"));
    expect(inputParts.length).toBeGreaterThanOrEqual(1);
    for (const part of inputParts) {
      expect(part, `全局输入框基线规则未排除 .ui-number-input：${part}`).toContain(
        ":not(.ui-number-input)",
      );
    }
  });

  it("@layer ui 的 .ui-number-input 保留紧凑数字密度（5px 内距 / 12px 字号 / 1.45 行高）", () => {
    const inputRule = uiFormControls.find(
      (rule) => rule.selector === ".ui-number-input" && rule.body.includes("text-align: center"),
    );
    expect(inputRule).toBeTruthy();
    expect(inputRule!.body).toContain("padding: 5px var(--space-1-5)");
    expect(inputRule!.body).toContain("font-size: var(--input-font-size-sm)");
    expect(inputRule!.body).toContain("line-height: var(--input-line-height)");
  });

  it("pill 与 island 的专项数值规则仍保留", () => {
    const pillInput = uiFormControls.find(
      (rule) => rule.selector === ".ui-number.ui-number--pill .ui-number-input",
    );
    expect(pillInput).toBeTruthy();
    expect(pillInput!.body).toContain("font-size: var(--font-size-secondary)");
    expect(pillInput!.body).toContain("font-weight: 600");

    const islandInput = uiFormControls.find(
      (rule) => rule.selector === ".ui-number--island .ui-number-input",
    );
    expect(islandInput).toBeTruthy();
    expect(islandInput!.body).toContain("font-size: 24px !important");
  });
});