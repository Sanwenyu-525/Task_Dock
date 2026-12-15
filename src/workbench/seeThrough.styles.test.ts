// @vitest-environment jsdom
//! 透视的样式契约守卫（2026-12-15 三审）。
//!
//! 二审的核心约束：**面透、字不透**。
//! - 透视规则里不允许出现 `opacity`（那会把文字一起压淡，正是初版被否的原因）；
//! - 只允许改「面」的 alpha：`--surface-*` / `--color-bg-*` / `--card-face` / `--rail-bg`；
//! - 不允许碰圆角/边框（Win32 区域裁剪与 CSS 弧必须同源），也不允许加
//!   `backdrop-filter`（模糊会把下层糊掉，与「看清下层」相反）；
//! - 深浅主题各有一套 tint，缺省值要与设置默认档 medium 对齐。
//!
//! 这些约束靠人眼容易漏，所以在样式层写成断言。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { SEE_THROUGH_LEVELS } from "./useWorkbenchSeeThrough";

const css = readFileSync(resolve(process.cwd(), "src/workbench/workbench.css"), "utf8");

/** 取出某个完整选择器的首个声明体。 */
function declarationsOf(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `workbench.css 里找不到规则：${selector}`).toBeGreaterThanOrEqual(0);
  const bodyStart = css.indexOf("{", start) + 1;
  const bodyEnd = css.indexOf("}", bodyStart);
  return css.slice(bodyStart, bodyEnd);
}

describe("透视样式契约", () => {
  it("不压整层 opacity：文字/图标必须保持不透明", () => {
    const seeThroughBlocks = [
      declarationsOf('html[data-see-through="true"]'),
      declarationsOf('html[data-see-through="true"][data-theme="dark"]'),
      declarationsOf('html[data-see-through="true"] .wb-root'),
    ];
    for (const body of seeThroughBlocks) {
      expect(body).not.toMatch(/(^|[^-\w])opacity\s*:/);
      expect(body).not.toContain("filter:");
    }
    // 整份样式表里也不能给 .wb-root 挂 opacity（透视为关时更不该有）。
    expect(css).not.toContain("html[data-see-through=\"true\"] .wb-root {\n  opacity");
  });

  it("只改「面」的 alpha，且每处都用同一 tint 变量", () => {
    const body = declarationsOf('html[data-see-through="true"] .wb-root');
    expect(body).toContain("--surface-base: rgb(var(--wb-see-through-tint) / var(--wb-see-through-app))");
    expect(body).toContain(
      "--card-face: rgb(var(--wb-see-through-tint) / var(--wb-see-through-card))",
    );
    expect(body).toContain(
      "--color-bg-surface: rgb(var(--wb-see-through-tint) / var(--wb-see-through-card))",
    );
    expect(body).toContain("--rail-bg: transparent");

    // 不允许出现写死的颜色（透视必须跟随深浅主题 tint）。
    expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(body).not.toContain("backdrop-filter");
    expect(body).not.toContain("border-radius");
  });

  it("卡片面永远比窗口底实：对比度来自这层差", () => {
    const body = declarationsOf('html[data-see-through="true"] .wb-root');
    // 窗口底与卡片面分别引用 app / card 变量，档位表里保证 card > app。
    expect(body).toContain("var(--wb-see-through-app)");
    expect(body).toContain("var(--wb-see-through-card)");
    expect(body).toContain("calc(var(--wb-see-through-card) - 0.08)");
  });

  it("兜底档（无原生磨砂）比模糊档更实，缺省值对齐 medium", () => {
    const base = declarationsOf('html[data-see-through="true"]');
    // 兜底基线 = medium 且没有原生模糊：面必须更实，否则后台文字会压上来。
    expect(base).toContain("--wb-see-through-app: 0.42");
    expect(base).toContain("--wb-see-through-card: 0.94");
    expect(base).toContain("--wb-see-through-tint: 255 255 255");

    const blur = declarationsOf('html[data-see-through="true"][data-see-through-blur="true"]');
    expect(blur).toContain("--wb-see-through-app: 0.28");
    expect(blur).toContain("--wb-see-through-card: 0.89");

    // 三档在两种模式下都要「卡片面更实」。
    for (const level of ["soft", "deep"]) {
      expect(
        declarationsOf(`html[data-see-through="true"][data-see-through-level="${level}"]`),
      ).toContain("--wb-see-through-card:");
      expect(
        declarationsOf(
          `html[data-see-through="true"][data-see-through-blur="true"][data-see-through-level="${level}"]`,
        ),
      ).toContain("--wb-see-through-card:");
    }

    const dark = declarationsOf('html[data-see-through="true"][data-theme="dark"]');
    expect(dark).toContain("--wb-see-through-tint: 18 26 42");
  });

  it("CSS 的模糊档数值与 TS 档位表一致（两处不能各写各的）", () => {
    const blurBlocks: Record<string, string> = {
      soft: declarationsOf(
        'html[data-see-through="true"][data-see-through-blur="true"][data-see-through-level="soft"]',
      ),
      medium: declarationsOf(
        'html[data-see-through="true"][data-see-through-blur="true"]',
      ),
      deep: declarationsOf(
        'html[data-see-through="true"][data-see-through-blur="true"][data-see-through-level="deep"]',
      ),
    };
    for (const level of SEE_THROUGH_LEVELS) {
      const block = blurBlocks[level.id];
      expect(block, `${level.id} 缺少模糊档规则`).toBeTruthy();
      expect(block).toContain(`--wb-see-through-app: ${level.app}`);
      expect(block).toContain(`--wb-see-through-card: ${level.card}`);
    }
  });

  it("直接落在透明底上的文字有光晕，工作区有一层薄底", () => {
    const base = declarationsOf('html[data-see-through="true"]');
    expect(base).toContain("--wb-see-through-halo");

    const dark = declarationsOf('html[data-see-through="true"][data-theme="dark"]');
    expect(dark).toContain("--wb-see-through-halo");

    const cssBody = css.slice(css.indexOf('html[data-see-through="true"] .wb-content'));
    expect(cssBody).toContain("text-shadow: 0 1px 2px var(--wb-see-through-halo)");
    expect(cssBody).toContain("html[data-see-through=\"true\"] .wb-workarea {");
    // 工作区薄底必须比卡片面透（否则等于把卡片铺满整个工作区）。
    expect(cssBody).toContain("calc(var(--wb-see-through-app) + 0.14)");
  });

  it("档位示意点是不透明度可见的圆点（菜单里能看出三档差别）", () => {
    const body = declarationsOf(".see-through-swatch");
    expect(body).toContain("border-radius: 50%");
    expect(body).toContain("background: currentColor");
  });
});