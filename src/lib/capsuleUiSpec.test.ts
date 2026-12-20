//! 胶囊工具面板的**刻度守卫**（2026-12-14 UI 精修 · P0）。
//!
//! 背景：精修前同一块面板里同时存在 7 档字号（19/12.5/11.5/11/10.5/10/9.5）、
//! 7 档圆角（24/14/11/10/9/7/pill）、三套焦点写法，任何"再补一个值"都能通过
//! 评审，最后没人能说清面板该长什么样。这里把《25 胶囊面板 UI 规范》的**可机械
//! 检查部分**钉死，样式一旦漂移就直接红。
//!
//! 只扫 `styles.css` 里选择器含 `.cap-*` / `.capsule-panel` 的规则（胶囊面板与
//! 轨道的视觉都在这一处；工作台页面样式不在此列，不误伤）。

import { describe, expect, it } from "vitest";
import { appStylesCss as appCss } from "../test/stylesCssSource";

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

interface Rule {
  selector: string;
  body: string;
}

/** 扁平规则表：这份样式表没有嵌套选择器（@media/@container 只有一层）。 */
const RULES: Rule[] = [...stripComments(appCss).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selector: m[1].trim().replace(/\s+/g, " "),
  body: m[2],
}));

/** 胶囊面板/轨道相关的选择器（`.cap-*`、`.capsule-panel`、`.cap-v` / `.cap-h` 变体）。 */
const CAPSULE_RULE = /(?:^|[\s,>+~])(?:\.cap-[\w-]+|\.capsule-panel|\.capsule-dock|\.cap-v|\.cap-h)(?![\w-])/;

const capsuleRules = (): Rule[] => RULES.filter((r) => CAPSULE_RULE.test(r.selector));

interface Declaration {
  prop: string;
  value: string;
}

const declarationsOf = (body: string): Declaration[] =>
  body
    .split(";")
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const idx = chunk.indexOf(":");
      if (idx < 0) return { prop: "", value: "" };
      return { prop: chunk.slice(0, idx).trim().toLowerCase(), value: chunk.slice(idx + 1).trim() };
    })
    .filter((d) => d.prop.length > 0);

/** 从一段值里取出所有裸 px 数值（`var(...)` 内部的 token 不算）。 */
function pxValues(value: string): number[] {
  const withoutVars = value.replace(/var\([^)]*\)/g, "");
  return [...withoutVars.matchAll(/(-?\d*\.?\d+)px/g)].map((m) => Number(m[1]));
}

/** 规范里允许的四个字号档（18 标题 / 13 行主文 / 11 元信息 / 10 仅数字徽标）。 */
const FONT_LADDER = new Set([18, 13, 11, 10]);

/** 间距类属性：值必须是偶数（4px 节奏的 2px 半档），或用 `--space-*`。
 *
 * 只约束**面板骨架 / 行结构 / 控件**这一层：收集箱投递、暂存架、剪贴板这些
 * 300px 卡片内部的 1–7px 光学校正（表格线、角标内衬）不套 4px 节奏，
 * 强行取整只会让密排卡片散架。异常清单见 25 号文档 §5。 */
const SPACING_PROPS = /^(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?$|^(?:gap|row-gap|column-gap)$/;

/** 参与间距节奏检查的选择器前缀（面板骨架 + 行 + 控件）。 */
const RHYTHM_SELECTORS = [
  ".capsule-panel",
  ".cap-head",
  ".cap-head-text",
  ".cap-title",
  ".cap-sub",
  ".cap-actions",
  ".cap-close",
  ".cap-iconbtn",
  ".cap-seg",
  ".cap-seg-btn",
  ".cap-list",
  ".cap-item",
  ".cap-main",
  ".cap-item-title",
  ".cap-item-sub",
  ".cap-tag",
  ".cap-pill",
  ".cap-state",
  ".cap-mini",
  ".cap-summary",
  ".cap-foot",
  ".cap-foot-note",
  ".cap-link",
  ".cap-empty",
  ".cap-more-item",
  ".cap-more-list",
  ".cap-file-row",
  ".cap-file-section",
  ".cap-input",
  ".cap-task-row",
  ".cap-task-add",
];

const inRhythmScope = (selector: string): boolean =>
  RHYTHM_SELECTORS.some((prefix) =>
    selector.split(",").some((s) => s.trim().startsWith(prefix)),
  );

const isEven = (n: number): boolean => Number.isFinite(n) && n % 2 === 0;

describe("胶囊面板刻度守卫（P0）", () => {
  it("字号只允许 18 / 13 / 11 / 10 四档（或引用 --cap-font-*）", () => {
    const violations: string[] = [];
    for (const rule of capsuleRules()) {
      for (const d of declarationsOf(rule.body)) {
        if (d.prop !== "font-size" && d.prop !== "font") continue;
        // 语义 token（--cap-font-* / --font-size-*）一律放行：档位由 token 定义处保证
        if (/var\(--(?:cap-)?font/.test(d.value)) continue;
        if (/^(?:inherit|initial|unset|1em|100%)$/.test(d.value)) continue;
        const bad = pxValues(d.value).filter((n) => !FONT_LADDER.has(n));
        if (bad.length > 0) violations.push(`${rule.selector} → ${d.prop}: ${d.value}`);
      }
    }
    expect(violations, `字号越出四档：\n${violations.join("\n")}`).toEqual([]);
  });

  it("圆角只用 token（禁止 7/9/11/24 这类字面值）", () => {
    const violations: string[] = [];
    for (const rule of capsuleRules()) {
      for (const d of declarationsOf(rule.body)) {
        if (d.prop !== "border-radius" && !d.prop.startsWith("border-") ) continue;
        if (!/radius/.test(d.prop)) continue;
        const literal = pxValues(d.value);
        if (literal.length > 0) violations.push(`${rule.selector} → ${d.prop}: ${d.value}`);
      }
    }
    expect(violations, `圆角出现字面值：\n${violations.join("\n")}`).toEqual([]);
  });

  it("间距回到 4px 节奏（padding/margin/gap 只用偶数或 --space-*）", () => {
    const violations: string[] = [];
    for (const rule of capsuleRules()) {
      if (!inRhythmScope(rule.selector)) continue;
      for (const d of declarationsOf(rule.body)) {
        if (!SPACING_PROPS.test(d.prop)) continue;
        if (/var\(--space/.test(d.value)) continue;
        const bad = pxValues(d.value).filter((n) => !isEven(n));
        if (bad.length > 0) violations.push(`${rule.selector} → ${d.prop}: ${d.value}`);
      }
    }
    expect(violations, `间距不在 4px 节奏上：\n${violations.join("\n")}`).toEqual([]);
  });

  it("焦点只有一种实现：outline 2px + 负偏移，不再混用 --focus-ring", () => {
    const violations: string[] = [];
    for (const rule of capsuleRules()) {
      // 只看「整条规则就是元素自身 :focus-visible」的那一类：
      // `:hover .x / :focus-within .y / :focus-visible .z` 这种顺带选择器不算焦点表达
      const parts = rule.selector.split(",").map((s) => s.trim());
      const dedicated = parts.every((s) => /^[^\s]*(?::focus-visible)$/.test(s) && !s.includes("::"));
      if (!dedicated) continue;
      const body = declarationsOf(rule.body);
      const hasRing = body.some((d) => d.prop === "box-shadow" && /--focus-ring/.test(d.value));
      const hasOutline = body.some((d) => d.prop === "outline" && /var\(--accent\)/.test(d.value));
      const hasOffset = body.some((d) => d.prop === "outline-offset");
      if (hasRing) violations.push(`${rule.selector} → 仍在用 --focus-ring`);
      else if (!hasOutline || !hasOffset) violations.push(`${rule.selector} → 缺少 outline/offset`);
    }
    expect(violations, `焦点实现不统一：\n${violations.join("\n")}`).toEqual([]);
  });

  it("主控件高度必须走 --cap-control-h / --cap-control-h-sm", () => {
    const required = [".cap-iconbtn", ".cap-close", ".cap-seg-btn", ".cap-mini", ".cap-seg"];
    const missing = required.filter((selector) => {
      const rules = capsuleRules().filter((r) =>
        r.selector.split(",").some((s) => s.trim().startsWith(selector)),
      );
      return !rules.some((r) => /height:\s*var\(--cap-control-h(?:-sm)?\)/.test(r.body));
    });
    expect(missing, `以下控件没有接到高度 token：${missing.join(", ")}`).toEqual([]);
  });

  it("浅色与深色两套 token 同名同义（少一个就会在某个主题里退回默认值）", () => {
    const REQUIRED = [
      "--cap-radius-panel:",
      "--cap-radius-card:",
      "--cap-radius-control:",
      "--cap-font-title:",
      "--cap-font-body:",
      "--cap-font-meta:",
      "--cap-font-num:",
      "--cap-control-h:",
      "--cap-control-h-sm:",
      "--cap-row-h:",
      "--cap-row-hover:",
      "--cap-hairline:",
    ];
    // 声明这些 token 的两块规则：`.capsule-dock {` 与 `:root[data-theme="dark"] .capsule-dock {`
    const blocks = RULES.filter(
      (r) =>
        /(?:^|[\s,])\.capsule-dock$/.test(r.selector.trim()) &&
        r.body.includes("--cap-control-h:"),
    );
    expect(blocks.length, "面板刻度 token 应同时存在于浅色与深色两块").toBe(2);
    for (const block of blocks) {
      const missing = REQUIRED.filter((token) => !block.body.includes(token));
      expect(missing, `${block.selector} 缺少 token：${missing.join(", ")}`).toEqual([]);
    }
  });
});