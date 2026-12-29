//! 桌面壳全局元素重置作用域守卫（2026-12-26）。
//!
//! 背景：`vite.config.ts` 关闭了 `cssCodeSplit`，`desktop-shell.css` 会和主窗/工作台
//! 共用同一份打包 CSS。本文件里未分层的裸 `button` / `input` / `svg` 元素重置优先级
//! 高于所有 `@layer`，生产包里会把主窗 `.ui-select-trigger` 等组件样式的 padding、
//! border、font 整组压掉（dev 按入口加载时不引入本文件，所以看不出来）。
//! 这里锁住：元素重置必须限定到 `body.ds-window-body`，并用 `:where()` 保持与原
//! 裸元素选择器相同的低特异性，避免反过来压过 `.ds-*` 类规则。

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseCssRules, splitSelectorList } from "../../scripts/entryCssScope.mjs";
import desktopShellCss from "./desktop-shell.css?raw";

interface SelectorEntry {
  selector: string;
  declarations: string[];
}

const selectorEntries: SelectorEntry[] = parseCssRules(desktopShellCss).flatMap((rule) =>
  splitSelectorList(rule.selector).map((selector) => ({
    selector,
    declarations: rule.declarations.map(([prop]: [string, string]) => prop),
  })),
);

describe("桌面壳全局元素重置作用域（共享打包 CSS）", () => {
  it("不存在未限定作用域的裸 button / input / svg 元素选择器", () => {
    const unscoped = selectorEntries
      .map((entry) => entry.selector)
      .filter((selector) => /^(button|input|svg)(?![\w-])/.test(selector));
    expect(unscoped).toEqual([]);
  });

  it("元素重置限定在 :where(body.ds-window-body) 下，不抬高选择器特异性", () => {
    const directScoped = selectorEntries
      .map((entry) => entry.selector)
      .filter((selector) => /^body\.ds-window-body\s+(button|input|svg)/.test(selector));
    expect(directScoped).toEqual([]);

    const buttonReset = selectorEntries.find(
      (entry) => entry.selector === ":where(body.ds-window-body) button",
    );
    expect(buttonReset).toBeTruthy();
    expect(buttonReset!.declarations).toEqual(
      expect.arrayContaining(["font", "color", "background", "border", "padding", "cursor"]),
    );

    expect(
      selectorEntries.some((entry) => entry.selector === ":where(body.ds-window-body) button:disabled"),
    ).toBe(true);
    expect(
      selectorEntries.some(
        (entry) => entry.selector === ":where(body.ds-window-body) button:focus-visible",
      ),
    ).toBe(true);
    expect(
      selectorEntries.some(
        (entry) => entry.selector === ":where(body.ds-window-body) input:focus-visible",
      ),
    ).toBe(true);
    expect(
      selectorEntries.some((entry) => entry.selector === ":where(body.ds-window-body) svg"),
    ).toBe(true);
  });

  it("所有 desktop-shell 入口的 body 都带 ds-window-body 类（作用域能命中）", () => {
    const files = readdirSync(".").filter((name) => /^desktop-shell-.*\.html$/.test(name));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const html = readFileSync(file, "utf8");
      expect(html, `${file} 的 body 缺少 ds-window-body`).toMatch(
        /<body[^>]*class="[^"]*\bds-window-body\b/,
      );
    }
  });
});