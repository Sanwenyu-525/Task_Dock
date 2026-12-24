//! 风格库注册表契约：四套风格稳定、文案键双端齐备、Token 均为现有定义；
//! 仅「纸墨索引」的配色写在 CSS 的 palette 标记块内，块外不得出现硬编码配色。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { zhCN } from "../../locales/zh-CN";
import { enUS } from "../../locales/en-US";
import { STYLE_FAMILY_IDS, STYLE_LIBRARY, getStyleFamily } from "./styleLibrary";

const TOKENS_CSS = resolve(process.cwd(), "src/styles-tokens.css");
const THEMES_CSS = resolve(process.cwd(), "src/styles-themes.css");
const STYLE_LIBRARY_CSS = resolve(
  process.cwd(),
  "src/components/component-library/styles/style-library.css",
);

const tokenCss = `${readFileSync(TOKENS_CSS, "utf8")}\n${readFileSync(THEMES_CSS, "utf8")}`;
const styleCss = readFileSync(STYLE_LIBRARY_CSS, "utf8");

/** 取出某个风格的 palette 标记块（含注释行），用于单独核对配色变量。 */
function paletteBlock(css: string, id: string): string {
  const pattern = new RegExp(`/\\* palette:${id}:start \\*/[\\s\\S]*?/\\* palette:${id}:end \\*/`);
  return css.match(pattern)?.[0] ?? "";
}

/** 去掉全部 palette 标记块后的 CSS：块外仍必须只引用 Token、不出现 hex。 */
function cssWithoutPaletteBlocks(css: string): string {
  return css.replace(/\/\* palette:[\w-]+:start \*\/[\s\S]*?\/\* palette:[\w-]+:end \*\//g, "");
}

describe("styleLibrary registry", () => {
  it("登记四套风格，id 顺序稳定且唯一", () => {
    expect(STYLE_FAMILY_IDS).toEqual(["editorial", "aurora", "terminal", "paper-index"]);
    expect(STYLE_LIBRARY.map((family) => family.id)).toEqual([...STYLE_FAMILY_IDS]);
    expect(new Set(STYLE_LIBRARY.map((family) => family.id)).size).toBe(4);
  });

  it("每套风格的名称、定位与规则标签在中英文目录都非空", () => {
    for (const family of STYLE_LIBRARY) {
      for (const key of [family.nameKey, family.summaryKey, ...family.ruleKeys]) {
        expect(zhCN[key], `zh ${key}`).toBeTruthy();
        expect(enUS[key], `en ${key}`).toBeTruthy();
      }
    }
  });

  it("引用的 Token 均为现有定义（或已登记的 palette 变量），注册表不带硬编码 hex", () => {
    const registrySource = readFileSync(resolve(__dirname, "styleLibrary.ts"), "utf8");
    expect(/#[0-9a-fA-F]{3,8}\b/.test(registrySource)).toBe(false);

    const paletteTokens = new Set(
      STYLE_LIBRARY.flatMap((family) => family.palette?.map((swatch) => swatch.token) ?? []),
    );
    for (const family of STYLE_LIBRARY) {
      for (const token of family.tokens) {
        expect(token.startsWith("--"), token).toBe(true);
        if (paletteTokens.has(token)) {
          const block = paletteBlock(styleCss, family.id);
          expect(block, `${token} 未在 palette:${family.id} 标记块内定义`).toContain(`${token}:`);
        } else {
          expect(tokenCss, `${token} 未在 tokens/themes 层定义`).toContain(token);
        }
      }
    }
  });

  it("只有纸墨索引自带配色，色板槽位不重复，且其余风格不登记 palette", () => {
    const withPalette = STYLE_LIBRARY.filter((family) => family.palette?.length);
    expect(withPalette.map((family) => family.id)).toEqual(["paper-index"]);
    const slots = withPalette[0].palette!.map((swatch) => swatch.slot);
    expect(new Set(slots).size).toBe(slots.length);
    for (const token of withPalette[0].palette!.map((swatch) => swatch.token)) {
      expect(withPalette[0].tokens).toContain(token);
    }
  });

  it("getStyleFamily 按 id 取值，未知 id 返回 undefined", () => {
    expect(getStyleFamily("aurora")?.id).toBe("aurora");
    expect(getStyleFamily("paper-index")?.id).toBe("paper-index");
    expect(getStyleFamily("missing")).toBeUndefined();
  });

  it("风格库样式：palette 块外只引用现有 Token、无硬编码 hex；每个 palette 块都声明了对应风格的变量", () => {
    const outside = cssWithoutPaletteBlocks(styleCss);
    expect(/#[0-9a-fA-F]{3,8}\b/.test(outside)).toBe(false);

    const usedVars = [...styleCss.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]);
    // 仅 `--sl-*` 命名空间允许写在 palette 标记块内，且必须在块内声明后才能被 var() 引用。
    const declaredInPaletteBlocks = new Set(
      STYLE_LIBRARY.flatMap((family) => [
        ...paletteBlock(styleCss, family.id).matchAll(/(--sl-[\w-]+)\s*:/g),
      ]).map((match) => match[1]),
    );
    for (const token of new Set(usedVars)) {
      if (declaredInPaletteBlocks.has(token)) continue;
      expect(token.startsWith("--sl-"), `${token} 不在 palette 标记块声明的 --sl- 命名空间内`).toBe(
        false,
      );
      expect(tokenCss, `${token} 未在 tokens/themes 层定义`).toContain(token);
    }

    for (const family of STYLE_LIBRARY) {
      const tokens = family.palette?.map((swatch) => swatch.token) ?? [];
      if (tokens.length === 0) continue;
      const block = paletteBlock(styleCss, family.id);
      expect(block, `缺少 palette:${family.id} 标记块`).not.toBe("");
      for (const token of tokens) {
        expect(block, `${token} 未在 palette:${family.id} 标记块内声明`).toContain(`${token}:`);
      }
    }
  });
});
