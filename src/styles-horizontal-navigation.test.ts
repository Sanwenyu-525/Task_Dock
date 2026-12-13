import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type Root, type Rule } from "postcss";
import { describe, expect, it } from "vitest";
import { splitSelectorList } from "../scripts/entryCssScope.mjs";

const CHROME = "src/styles-ui/chrome.css";
const SHARED = new Set([
  CHROME,
  "src/components/ui/section-navigation.css",
  "src/components/ui/tab-strip.css",
]);
const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
  .map((file) => join("src", file).replaceAll("\\", "/"));

// 自定义轨道以源码的显式接入标记为准。
const trackNames = new Set(["ui-horizontal-tabs", "section-nav"]);
for (const file of sources.filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))) {
  const source = readFileSync(file, "utf8");
  if (!source.includes("ui-horizontal-tabs")) continue;
  for (const [, classes] of source.matchAll(/className\s*=\s*["']([^"']*\bui-horizontal-tabs\b[^"']*)["']/g)) {
    classes.split(/\s+/).filter(Boolean).forEach((name) => trackNames.add(name));
  }
}

// 这些页面导航项还会在业务 CSS 里被独立引用。
const itemNames = new Set([
  "section-nav-item",
  "fw-source-btn",
  "fw-preview-pane-tab",
  "mobile-pane-tab",
  "planning-view-tab",
  "settings-nav-chip",
  "tp-tab",
]);
const protectedProps = /^(?:background(?:-.+)?|border(?:-.+)?|box-shadow|color|--horizontal-tab-indicator(?:-.+)?)$/;
const selected = /\.(?:is-active|active|selected)(?![\w-])|\[aria-(?:selected|current|pressed)|\[data-active(?=[=\]])/;
const exception = /\[(?:(?:aria|data)-orientation\s*=\s*["']?vertical|data-tab-appearance\s*=\s*["']?segmented)["']?\]/;
const combinators = [" ", "\t", "\n", ">", "+", "~"];

function hasClass(selector: string, names: Set<string>) {
  return [...selector.matchAll(/\.([a-z][\w-]*)/gi)].some(([, name]) => names.has(name));
}

function resolvedSelectors(rule: Rule) {
  let selectors = splitSelectorList(rule.selector);
  for (let parent: Rule["parent"] | Root["parent"] = rule.parent; parent; parent = parent.parent) {
    if (parent.type !== "rule") continue;
    const scopes = splitSelectorList((parent as Rule).selector);
    selectors = scopes.flatMap((scope) =>
      selectors.map((selector) => selector.includes("&") ? selector.replaceAll("&", scope) : scope + " " + selector),
    );
  }
  return selectors;
}

function navigationConflicts(css: string, file: string) {
  const violations: string[] = [];
  postcss.parse(css, { from: file }).walkRules((rule) => {
    const properties = rule.nodes.flatMap((node) =>
      node.type === "decl" && protectedProps.test(node.prop) ? [node.prop] : []);
    for (const selector of resolvedSelectors(rule)) {
      const positive = selector.replace(/:not\([^()]*\)/g, "");
      if (exception.test(positive)) continue;
      // .ws-nav 由 WorkspaceNavigation 的纵向沉浸侧栏使用。
      if (file === "src/workbench/immersiveWorkspace.css" && /\.ws-nav(?![\w-])/.test(positive)) continue;
      const subject = postcss.list.split(positive, combinators, false).at(-1) ?? "";
      const track = hasClass(subject, trackNames);
      const item = hasClass(positive, itemNames)
        || (hasClass(positive, trackNames) && (selected.test(positive) || /^(?:button\b|\[role=["']?tab\b)/.test(subject)));
      const indicator = /::?after\b/.test(subject);
      const protectedRule = track || (item && (indicator || selected.test(positive)));
      if (protectedRule && (properties.length || indicator)) {
        violations.push(file + ":" + rule.source?.start?.line + " " + selector
          + " (" + (indicator ? "::after" : properties.join(", ")) + ")");
      }
    }
  });
  return violations;
}

describe("横向页面导航外观", () => {
  it("由显式页面轨道统一定义透明面、主文字和品牌选中线", () => {
    const rules = postcss.parse(readFileSync(CHROME, "utf8")).nodes.filter((node) => node.type === "rule");
    const track = rules.find((rule) => rule.nodes.some((node) =>
      node.type === "decl" && node.prop === "--horizontal-tab-indicator"));
    const active = rules.find((rule) => rule.selector.includes('[role="tab"][aria-selected="true"]') && !rule.selector.includes("::after"));
    const indicator = rules.find((rule) => rule.selector.includes("::after") && rule.selector.includes('[aria-selected="true"]'));
    const declarations = (rule?: Rule) => Object.fromEntries((rule?.nodes ?? [])
      .filter((node) => node.type === "decl").map((node) => [node.prop, node.value]));

    expect(track?.selector).toBe('.ui-horizontal-tabs:not([aria-orientation="vertical"], [data-tab-appearance="segmented"])');
    expect(declarations(track)).toMatchObject({
      background: "transparent",
      border: "0",
      "box-shadow": "none",
      "--horizontal-tab-indicator-color": "var(--color-brand)",
      "--horizontal-tab-indicator": "2px solid var(--horizontal-tab-indicator-color)",
    });
    expect(active?.selector.startsWith(".ui-horizontal-tabs")).toBe(true);
    expect(declarations(active)).toMatchObject({
      background: "transparent",
      "border-color": "transparent",
      "box-shadow": "none",
      color: "var(--color-text-primary)",
      "font-weight": "var(--font-weight-semibold)",
    });
    const baseline = rules.find(rule => rule.selector.startsWith(".ui-horizontal-tabs") && rule.selector.endsWith("::before"));
    expect(baseline?.selector).toContain('[aria-orientation="vertical"]');
    expect(baseline?.selector).toContain('[data-tab-appearance="segmented"]');
    expect(baseline?.selector).toBe(track?.selector + "::before");
    expect(declarations(baseline)).toMatchObject({
      "border-block-end": "1px solid var(--color-border-default)",
      "inset-inline": "0",
      "inset-block-end": "var(--horizontal-tab-baseline-inset, 0px)",
      "pointer-events": "none",
    });
    expect(indicator?.selector).toContain('[data-tab-appearance="segmented"]');
    expect(indicator?.selector).toContain('[aria-orientation="vertical"]');
    expect(declarations(indicator)).toMatchObject({
      "border-block-end": "var(--horizontal-tab-indicator)",
      "inset-block-end": "0",
      "pointer-events": "none",
    });
  });

  it("能区分真实导航覆盖、纯布局、分段和侧栏独立规则", () => {
    const file = "src/demo.css";
    expect(navigationConflicts(
      ".wb-project-dev .ws-tabs .section-nav-item.is-active { background: white; box-shadow: 1px 1px black; }" +
      ".ui-horizontal-tabs { border: 1px solid black; }" +
      ".fw-source-switch > button[aria-selected=true]::after { content: ''; }" +
      ".ui-horizontal-tabs { & > [aria-current=page] { color: red; } }", file,
    )).toHaveLength(4);
    expect(navigationConflicts(
      ".ui-horizontal-tabs > button { padding: 1px; }" +
      ".vault-tabs[data-tab-appearance=segmented] > button.active { background: pink; }" +
      "[role=tablist] .filter-pill[aria-selected=true] { background: pink; }" +
      ".section-nav[data-orientation=vertical] .section-nav-item.is-active { background: white; }", file,
    )).toEqual([]);
  });

  it("业务 CSS 不改写页面导航的轨道和选中外观", () => {
    const names = [...trackNames, ...itemNames];
    const conflicts = sources.filter((file) => file.endsWith(".css") && !SHARED.has(file)).flatMap((file) => {
      const css = readFileSync(file, "utf8");
      return names.some((name) => css.includes("." + name)) ? navigationConflicts(css, file) : [];
    });
    expect(conflicts).toEqual([]);
  });
});


describe("页面导航与分段选择的静态边界", () => {
  const tokens = (rule: Rule) => Object.fromEntries(
    rule.nodes.filter((node) => node.type === "decl").map((node) => [node.prop, node.value]),
  );
  const rulesIn = (path: string) =>
    postcss.parse(readFileSync(path, "utf8")).nodes.filter((node) => node.type === "rule");

  it("页面和内容页签共享透明选中面、全宽底线与独立键盘焦点轮廓", () => {
    const rules = rulesIn(CHROME);
    const active = rules.find((rule) =>
      rule.selector.includes('[role="tab"][aria-selected="true"]') && !rule.selector.includes("::after"));
    const line = rules.find((rule) => rule.selector.includes('[aria-selected="true"]') && rule.selector.includes("::after"));
    const focus = rules.find((rule) => rule.selector.startsWith(".ui-horizontal-tabs") && rule.selector.includes(":focus-visible"));
    expect(active).toBeDefined();
    expect(line).toBeDefined();
    expect(focus).toBeDefined();
    for (const state of ['[role="tab"][aria-selected="true"]', '[aria-current="page"]']) {
      expect(active!.selector).toContain(state);
      expect(line!.selector).toContain(state);
    }
    expect(tokens(line!)).toMatchObject({
      "inset-inline": "0", "border-block-end": "var(--horizontal-tab-indicator)",
    });
    expect(tokens(focus!)).toMatchObject({
      outline: "2px solid var(--color-border-focus)", "outline-offset": "-2px", "box-shadow": "none",
    });
    expect(focus!.selector).toContain('[role="tab"]');
    expect(focus!.selector).toContain("[data-nav-item]");
    expect(tokens(focus!)).not.toHaveProperty("background");
    expect(tokens(focus!)).not.toHaveProperty("border-block-end");
  });

  it("分段有测量前选中面和测量后的 accent 块，不借用页面底线", () => {
    const sectional = rulesIn("src/components/ui/section-navigation.css");
    const strip = rulesIn("src/components/ui/tab-strip.css");
    const fallback = sectional.find((rule) =>
      rule.selector.includes('[data-tab-appearance="segmented"]:not([data-tab-pill="ready"])'));
    const accent = strip.find((rule) => rule.selector === '.ui-tab-pill[data-variant="accent"]');
    const underline = strip.find((rule) => rule.selector === '.ui-tab-pill[data-variant="underline"]');
    expect(fallback).toBeDefined();
    expect(accent).toBeDefined();
    expect(underline).toBeDefined();
    expect(tokens(fallback!)).toMatchObject({ background: "var(--color-brand-subtle)" });
    expect(tokens(accent!)).toMatchObject({ background: "var(--accent-soft)" });
    expect(tokens(accent!)).not.toHaveProperty("border-block-end");
    expect(tokens(underline!)).toMatchObject({ "border-block-end": "var(--horizontal-tab-indicator)" });
    expect(sectional.filter((rule) =>
      rule.selector.includes('[data-tab-appearance="segmented"]') && rule.selector.includes("::after"))).toEqual([]);
  });
});
