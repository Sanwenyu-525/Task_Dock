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

  it("分区/分组标题统一用 group-title 层级（≥ 下属内容），不得退到 meta/num 小字", () => {
    const headingSelectors = [
      ".cap-ws-section-head",
      ".cap-file-section",
      ".cap-file-section.cap-fs-section-head",
      ".cap-plan-section-title",
      ".cap-aux-title",
      ".cap-aux-group-name",
      ".cap-shelf-recent-title",
    ];
    const violations: string[] = [];
    for (const selector of headingSelectors) {
      const bodies = capsuleRules()
        .filter((r) => r.selector.split(",").some((part) => part.trim() === selector))
        .map((r) => declarationsOf(r.body));
      if (bodies.length === 0) {
        violations.push(`${selector} → 缺少分区标题样式`);
        continue;
      }
      const all = bodies.flat();
      const fontSize = all.filter((d) => d.prop === "font-size").map((d) => d.value);
      const fontWeight = all.filter((d) => d.prop === "font-weight").map((d) => d.value);
      const color = all.filter((d) => d.prop === "color").map((d) => d.value);
      if (!fontSize.includes("var(--cap-font-group-title)")) {
        violations.push(`${selector} → font-size 应使用 var(--cap-font-group-title)`);
      }
      if (fontSize.some((v) => /--cap-font-(?:meta|num)/.test(v))) {
        violations.push(`${selector} → 分区标题不得使用 meta/num 字号`);
      }
      if (!fontWeight.some((v) => /font-weight-group-title|\b700\b/.test(v))) {
        violations.push(`${selector} → 分区标题字重至少 700`);
      }
      if (!color.includes("var(--cap-text-1)")) {
        violations.push(`${selector} → 分区标题应使用主文字色`);
      }
    }
    expect(violations, `分区标题层级不统一：\n${violations.join("\n")}`).toEqual([]);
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
      "--cap-font-group-title:",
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

  it("Card 级表面只能由 .cap-card 提供（各面板不再自带卡面）", () => {
    // 用户要求「卡片样式抽象成全局样式，整个胶囊面板都能用」：
    // 卡面只允许出现在 `.cap-card` 一处，组件里再抄一遍 background 就等于又分叉了一套。
    const faceDecls = RULES.filter((r) => /background:\s*var\(--cap-card-face\)/.test(r.body));
    expect(
      faceDecls.map((r) => r.selector),
      "卡面必须走 .cap-card，组件里不要重抄 background: var(--cap-card-face)",
    ).toEqual([".cap-card"]);

    const card = RULES.find((r) => r.selector.trim() === ".cap-card");
    expect(card, "缺少全局卡片样式 .cap-card").toBeTruthy();
    expect(card!.body).toMatch(
      /border-radius:\s*var\(--cap-card-radius,\s*var\(--cap-radius-card\)\)/,
    );
    expect(card!.body).toMatch(/box-shadow:\s*var\(--cap-card-shadow\)/);

    // 交互态也只在全局卡片里定义一次：hover 换卡面、焦点统一 2px outline。
    const hover = RULES.find(
      (r) => r.selector.includes(".cap-card.is-interactive") && /:hover/.test(r.selector),
    );
    expect(hover?.body, "可点卡片缺少 hover 卡面").toMatch(
      /background:\s*var\(--cap-card-face-hover\)/,
    );
    const focus = RULES.find(
      (r) => r.selector.includes(".cap-card.is-interactive") && /:focus-visible/.test(r.selector),
    );
    expect(focus?.body, "可点卡片缺少键盘焦点").toMatch(/outline:\s*2px solid var\(--accent\)/);

    // 形状差异靠局部变量覆盖，不允许再写死圆角
    expect(card!.body).not.toMatch(/\d+px/);
  });

  it("Card 级表面必须与 Panel 可见区分：卡面压色 + 1px ring", () => {
    // 用户反馈「卡片和背景的区分度不高」：浅色面板本身接近纯白，原来的卡面只是
    // 90%→66% 的白色叠层，真机上卡面与面板像素完全相同（#FFFFFF）。
    // 规范 §2.1 要求 Card 自带 1px ring，此前只有顶部高光 + 投影，白底上等于没有轮廓。
    const blocks = RULES.filter(
      (r) =>
        /(?:^|[\s,])\.capsule-dock$/.test(r.selector.trim()) &&
        r.body.includes("--cap-card-face:"),
    );
    expect(blocks.length, "卡面 token 应同时存在于浅色与深色两块").toBe(2);
    for (const block of blocks) {
      const dark = block.selector.includes('data-theme="dark"');
      const tag = dark ? "深色" : "浅色";
      // 浅色必须把 ink 压进 paper（让卡面比面板暗一档）；深色保持 paper 低透明度叠层。
      const mixed = dark
        ? /--cap-card-face:[\s\S]{0,240}?var\(--c-paper\) \d/
        : /--cap-card-face:[\s\S]{0,240}?var\(--c-ink\) \d/;
      expect(mixed.test(block.body), `${tag}卡面没有压色，白底上会和面板同色`).toBe(true);
      const ring = /--cap-card-shadow:[\s\S]{0,320}?inset 0 0 0 1px/;
      expect(ring.test(block.body), `${tag} Card 缺少 1px ring`).toBe(true);
    }
  });
});