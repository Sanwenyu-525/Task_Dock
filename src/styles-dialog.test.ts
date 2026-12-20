//! 弹窗视觉规范守卫（2026-11-22）。
//!
//! 背景：「应用工作区模板」确认弹窗读成悬浮的 3D 实体，实测两点根因——
//! 1) `--dialog-shadow` 同时带 `0 0 0 1px` 外环与 60px/28px 级环境阴影，
//!    外环与组件自身的 1px border 同心，浅色下那条环比遮罩还亮（白色边框）；
//! 2) 面板是 `tabIndex=-1` 的焦点容器，全局 `:focus-visible` 会在 border 之外
//!    再画 2px 品牌色描边，键盘打开时叠成第三层同心边。
//!
//! 本测试锁住规范，避免后续「顺手加回一层阴影/光环」：
//! - 阴影只服务层级：两层、低透明度、模糊 ≤ 24px，不带外环、不带 inset；
//! - 描边由 --dialog-border + 1px border 承担，圆角走 --radius-dialog（10–12px）；
//! - .ui-dialog 与旧族 .modal 共用同一套 --dialog-* Token；
//! - 面板自身不画焦点环；
//! - 大弹窗宽度写在面板上，不能写在遮罩上（否则遮罩只盖住窗口一部分）。

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import tokensCss from "./styles-tokens.css?raw";
import { stylesUiCss as uiCss } from "./styles-ui-source";
import themesCss from "./styles-themes.css?raw";
import { appStylesCss as baseCss } from "./test/stylesCssSource";
import { readCssSource } from "./test/readCssSource";

const filesCss = readCssSource("src/components/files/files.css");
import fileBrowseCss from "./components/files/file-browse-controls.css?raw";

const repo = process.cwd();
const read = (path: string): string => readFileSync(join(repo, path), "utf8");
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** 取某选择器规则体（精确匹配，同 styles-pages.test 的惯例）。 */
function ruleBody(css: string, selector: string): string {
  const src = stripComments(css);
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = src.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  expect(m, `缺少规则：${selector}`).not.toBeNull();
  return m![1];
}

/** 取某个 Token 在 tokens 层的全部声明（浅色基线 + 深色覆盖）。 */
function tokenDeclarations(css: string, token: string): string[] {
  const src = stripComments(css);
  const re = new RegExp(`\\n\\s*${token}:\\s*([^;]+);`, "g");
  return [...src.matchAll(re)].map((m) => m[1].replace(/\s+/g, " ").trim());
}

/** 阴影声明里最大的模糊半径（px）。 */
function maxBlur(shadow: string): number {
  const blurs = [...shadow.matchAll(/(?:^|,)\s*([-\d.]+)px\s+([-\d.]+)px\s+([-\d.]+)px/g)].map((m) =>
    Number(m[3]),
  );
  return blurs.length ? Math.max(...blurs) : 0;
}

describe("弹窗阴影 Token：只表达层级，不制造 3D 悬浮", () => {
  const shadows = tokenDeclarations(tokensCss, "--dialog-shadow");

  it("浅色与深色都声明了阴影（两套主题各自取值）", () => {
    expect(shadows.length).toBeGreaterThanOrEqual(2);
  });

  it("不带 `0 0 0 1px` 外环——描边只由 border 承担，避免双层壳", () => {
    for (const s of shadows) expect(s, s).not.toContain("0 0 0 1px");
  });

  it("不带 inset 内阴影", () => {
    for (const s of shadows) expect(s, s).not.toContain("inset");
  });

  it("模糊半径 ≤ 24px（不再出现 30–60px 环境光晕）", () => {
    for (const s of shadows) expect(maxBlur(s), s).toBeLessThanOrEqual(24);
  });

  it("透明度克制：每层 alpha ≤ 0.4", () => {
    for (const s of shadows) {
      for (const m of s.matchAll(/rgba\([^)]*?,\s*(0?\.\d+|1|0)\s*\)/g)) {
        expect(Number(m[1]), s).toBeLessThanOrEqual(0.4);
      }
    }
  });
});

describe("弹窗遮罩与阴影是两件事", () => {
  const scrims = tokenDeclarations(tokensCss, "--dialog-scrim");

  it("遮罩仍存在且为半透明深色（不被删除、不被换成模糊）", () => {
    expect(scrims.length).toBeGreaterThanOrEqual(2);
    for (const s of scrims) expect(s, s).toMatch(/^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0?\.\d+\s*\)$/);
  });

  it("遮罩不叠加背景模糊", () => {
    const mask = ruleBody(uiCss, ".ui-dialog-mask");
    expect(mask).not.toContain("backdrop-filter");
    expect(mask).not.toContain("box-shadow");
  });
});

describe("统一组件：.ui-dialog 与旧族 .modal 共用同一套 Token", () => {
  it(".ui-dialog 使用 --dialog-* / --radius-dialog", () => {
    const body = ruleBody(uiCss, ".ui-dialog");
    expect(body).toContain("box-shadow: var(--dialog-shadow)");
    expect(body).toContain("border: 1px solid var(--dialog-border");
    expect(body).toContain("border-radius: var(--radius-dialog)");
    expect(body).toContain("background: var(--dialog-face)");
    // 不允许再用菜单语义或卡片圆角兜底出第二套取值
    expect(body).not.toContain("--shadow-overlay");
    expect(body).not.toContain("linear-gradient");
  });

  it(".modal（AppPicker / WorkspaceLauncher）同样走 --dialog-*", () => {
    const body = ruleBody(baseCss, ".modal");
    expect(body).toContain("box-shadow: var(--dialog-shadow)");
    expect(body).toContain("border: 1px solid var(--dialog-border");
    expect(body).toContain("border-radius: var(--radius-dialog");
    expect(body).toContain("background: var(--dialog-face)");
  });

  it("主题层不再给 .modal 另写一层阴影（重复阴影的来源）", () => {
    const src = stripComments(themesCss);
    expect(src).not.toMatch(/\.modal\s*\{[^}]*box-shadow/);
  });

  it("弹窗圆角落在 10–12px 区间", () => {
    const radius = tokenDeclarations(tokensCss, "--radius-dialog");
    expect(radius.length).toBeGreaterThanOrEqual(1);
    for (const r of radius) {
      const px = Number(r.replace("px", ""));
      expect(px).toBeGreaterThanOrEqual(10);
      expect(px).toBeLessThanOrEqual(12);
    }
  });
});

describe("焦点环：面板是焦点容器，不再画第三层同心边", () => {
  it("全局 :focus-visible 的策略里显式排除了弹窗面板", () => {
    const src = stripComments(baseCss).replace(/\s+/g, " ");
    expect(src).toContain(".ui-dialog:focus-visible, .modal:focus-visible { outline: none; }");
  });
});

describe("大型弹窗：尺寸落在实际面板上，遮罩铺满窗口", () => {
  it("预览局部布局保持固定计数宽度、可收缩舞台与渲染器滚动，窄窗不隐藏文件目录", () => {
    expect(ruleBody(filesCss, ".fw-preview-file-index")).toContain("width: 16ch");
    expect(ruleBody(filesCss, ".fw-preview-panel .ui-dialog-head")).toContain("min-height: calc(var(--space-8) * 2)");
    for (const selector of [".fw-preview-stage", ".fw-preview-panel .ui-dialog-body"]) {
      const rule = ruleBody(filesCss, selector);
      expect(rule).toContain("min-height: 0");
      expect(rule).not.toContain("overflow: hidden");
    }
    expect(ruleBody(fileBrowseCss, ".fw-file-browse-stage")).toContain("--fw-file-browse-rail-size: calc(var(--space-8) + var(--space-2))");
    expect(stripComments(fileBrowseCss)).toMatch(/@media \(max-width: 900px\)\s*\{\s*\.fw-file-browse-stage\s*\{[^}]*--fw-file-browse-rail-size: var\(--space-8\)/);
    expect(stripComments(filesCss)).not.toMatch(/\.fw-preview-panel \.ui-dialog-head \.fw-file-head-dir\s*\{[^}]*display: none/);
    expect(ruleBody(filesCss, ".ui-dialog.fw-preview-panel.fw-preview-layout-compact")).toMatch(/(?:^|\n)\s*height:/);
  });

  it("快速预览专用样式作用域是 .ui-dialog.fw-preview-panel，遮罩不带宽度", () => {
    const src = stripComments(filesCss);
    expect(src).toContain(".ui-dialog.fw-preview-panel {");
    expect(src).toMatch(/\.ui-dialog\.fw-preview-panel\s*\{[^}]*width:/);
    // 旧作用域已移除：不给遮罩写尺寸，也不再依赖「遮罩 → 面板」的后代选择器。
    expect(src).not.toContain(".fw-preview-dialog .ui-dialog");
    expect(src).not.toMatch(/\.fw-preview-dialog\s*\{[^}]*width:/);
  });
});

describe("设计系统文档与实现一致", () => {
  it("§12 弹窗条目引用 --dialog-shadow，不再让 --elev-3 与代码分叉", () => {
    const doc = read("docs/ui-themes/14-enterprise-design-system.md");
    expect(doc).toContain("--dialog-shadow");
  });
});
