//! 窗口入口样式契约守卫（2026-11-21）。
//!
//! Design System v1.0 之后每个 Tauri WebView 入口各自组装 CSS 层。缺一层
//! 不会在构建期报错，只会让该窗口的 Token 取值与主窗分叉（例如微件窗口
//! 曾缺 styles-tokens.css，旧语义名的取值停留在 flat 层旧值）。本测试把
//! 六个入口的加载矩阵与顺序锁死；新增窗口时在此登记。
//!
//! 矩阵（✓ = 必须 import）：
//! | 入口           | base | themes | flat | tokens | ui | components | pages | 专用样式 |
//! | 主窗           |  ✓   |   ✓    |  ✓   |   ✓    | ✓  |     ✓      |   ✓   | workbench/global-search/resource/resizer |
//! | 工作台         |  ✓   |   ✓    |  ✓   |   ✓    | ✓  |     ✓      |   ✓   | workspace/workbench/global-search/resource/resizer |
//! | 捕获           |  –   |   ✓    |  ✓   |   ✓    | ✓  |     –      |   –   | styles-capture |
//! | 通知           |  –   |   ✓    |  ✓   |   ✓    | ✓  |     –      |   –   | styles-notifications |
//! | 投屏工具栏     |  –   |   ✓    |  ✓   |   ✓    | ✓  |     –      |   –   | projection-controls |
//! | 桌面微件       |  –   |   ✓    |  ✓   |   ✓    | ✓  |     –      |   –   | widgets 6 个功能 CSS + widgets-desktop |
//!
//! 小窗口不加载 base/components/pages 是有意保留：透明 WebView 只要 Token
//! 与控件基元，不需要页面骨架；专用样式自带所需视觉。主题与颜色语义
//! （themes × flat × tokens 三层）必须全窗口一致。
//!
//! 2026-11-29 补强：入口检查改用「真实静态 import 解析」——先剥离注释，
//! 再只认 `import "./x.css"` 语句，不再用 `toContain` 字符串匹配（注释掉的
//! import 曾能骗过旧断言）。桌面微件的 6 个功能 CSS 与 widgets-desktop.css
//! 的存在、顺序全部登记。

import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";

const repo = process.cwd();
const read = (path: string): string => readFileSync(posix.join(repo, path), "utf8");

/** 入口里必须出现的 CSS（仓库相对路径，posix 分隔符）。 */
const CSS = {
  base: "src/styles.css",
  themes: "src/styles-themes.css",
  flat: "src/styles-flat.css",
  tokens: "src/styles-tokens.css",
  ui: "src/styles-ui.css",
  resource: "src/styles-resource.css",
  components: "src/styles-components.css",
  pages: "src/styles-pages.css",
  resizer: "src/styles-resizer.css",
  capture: "src/capture/styles-capture.css",
  notifications: "src/notifications/styles-notifications.css",
  projection: "src/components/mobile/virtual-display/projection-controls/projection-controls.css",
  widgetShell: "src/components/widgets/widgets-shell.css",
  widgetCard: "src/components/widgets/widgets-card.css",
  widgetElements: "src/components/widgets/widgets-elements.css",
  widgetContent: "src/components/widgets/widgets-content.css",
  widgetLibrary: "src/components/widgets/widgets-library.css",
  widgetConfig: "src/components/widgets/widgets-config.css",
  widgetDesktop: "src/widgets/widgets-desktop.css",
} as const;

const WIDGET_PART_CSS = [
  CSS.widgetShell,
  CSS.widgetCard,
  CSS.widgetElements,
  CSS.widgetContent,
  CSS.widgetLibrary,
  CSS.widgetConfig,
];

interface EntrySpec {
  name: string;
  file: string;
  /** 必须静态导入的 CSS（解析后的仓库相对路径）。 */
  required: string[];
  /** 顺序约束：前者必须先于后者（按解析后的 import 顺序比较）。 */
  order: Array<[string, string]>;
}

const DESKTOP_CORE = [CSS.base, CSS.themes, CSS.flat, CSS.tokens, CSS.ui];
const DESKTOP_TAIL = [CSS.resource, CSS.components, CSS.pages, CSS.resizer];
const DESKTOP_ORDER: Array<[string, string]> = [
  [CSS.base, CSS.themes],
  [CSS.themes, CSS.flat],
  [CSS.flat, CSS.tokens],
  [CSS.tokens, CSS.ui],
  [CSS.ui, CSS.resource],
  [CSS.resource, CSS.components],
  [CSS.components, CSS.pages],
  [CSS.pages, CSS.resizer],
];

const SMALL_WINDOW_CORE = [CSS.themes, CSS.flat, CSS.tokens, CSS.ui];
const SMALL_WINDOW_ORDER: Array<[string, string]> = [
  [CSS.themes, CSS.flat],
  [CSS.flat, CSS.tokens],
  [CSS.tokens, CSS.ui],
];

const ENTRIES: EntrySpec[] = [
  {
    name: "主窗口",
    file: "src/main.tsx",
    required: [...DESKTOP_CORE, ...DESKTOP_TAIL],
    order: DESKTOP_ORDER,
  },
  {
    name: "统一工作台",
    file: "src/workspace/workspaceEntry.tsx",
    required: [...DESKTOP_CORE, ...DESKTOP_TAIL],
    order: DESKTOP_ORDER,
  },
  {
    name: "快速捕获",
    file: "src/capture/main.tsx",
    required: [...SMALL_WINDOW_CORE, CSS.capture],
    order: SMALL_WINDOW_ORDER,
  },
  {
    name: "通知",
    file: "src/notifications/main.tsx",
    required: [...SMALL_WINDOW_CORE, CSS.notifications],
    order: SMALL_WINDOW_ORDER,
  },
  {
    name: "投屏工具栏",
    file: "src/toolbar/main.tsx",
    required: [...SMALL_WINDOW_CORE, CSS.projection],
    order: SMALL_WINDOW_ORDER,
  },
  {
    name: "桌面微件",
    file: "src/widgets/main.tsx",
    required: [...SMALL_WINDOW_CORE, ...WIDGET_PART_CSS, CSS.widgetDesktop],
    order: [
      ...SMALL_WINDOW_ORDER,
      [CSS.ui, CSS.widgetShell],
      [CSS.widgetShell, CSS.widgetCard],
      [CSS.widgetCard, CSS.widgetElements],
      [CSS.widgetElements, CSS.widgetContent],
      [CSS.widgetContent, CSS.widgetLibrary],
      [CSS.widgetLibrary, CSS.widgetConfig],
      [CSS.widgetConfig, CSS.widgetDesktop],
    ],
  },
];

const STYLES_UI_PARTS = [
  "primitives.css",
  "overlay.css",
  "dropdown.css",
  "form-controls.css",
  "dialog.css",
  "date-picker.css",
  "chrome.css",
  "accessibility.css",
];

/**
 * 剥离 `//` 与 `/* *\/` 注释，保留字符串内容。
 * 只需处理入口 TS/TSX 的常见写法；注释掉的 import 不得计入契约。
 */
function stripComments(source: string): string {
  let out = "";
  let index = 0;
  let quote: string | null = null;
  while (index < source.length) {
    const ch = source[index];
    const next = source[index + 1];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        index += 2;
        continue;
      }
      if (ch === quote) quote = null;
      index += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      index += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index += 2;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

/** 只解析副作用式静态 import：`import "./x.css";`。动态 import 不在契约范围。 */
const SIDE_EFFECT_CSS_IMPORT = /(?:^|[;\n])\s*import\s*["']([^"']+\.css)["']/g;

/** 返回入口实际静态导入的 CSS（仓库相对路径，按源码顺序）。 */
function parseCssImports(entryFile: string, source: string): string[] {
  const dir = posix.dirname(entryFile);
  return Array.from(stripComments(source).matchAll(SIDE_EFFECT_CSS_IMPORT), (match) => {
    const specifier = match[1];
    return specifier.startsWith(".") ? posix.normalize(posix.join(dir, specifier)) : specifier;
  });
}

describe("窗口入口样式契约", () => {
  it("styles-ui.css 只按功能域聚合 8 个文件且顺序固定", () => {
    const aggregate = read(CSS.ui);
    const imports = Array.from(
      aggregate.matchAll(/@import\s+"\.\/styles-ui\/([^"]+)";/g),
      (match) => match[1],
    );

    expect(imports).toEqual(STYLES_UI_PARTS);
    expect(aggregate, "聚合入口不得直接写规则").not.toContain("{");
    for (const part of STYLES_UI_PARTS) {
      expect(read(`src/styles-ui/${part}`).length, `${part} 不得为空`).toBeGreaterThan(0);
    }
  });

  for (const entry of ENTRIES) {
    it(`${entry.name}（${entry.file}）加载完整 Token 层且顺序正确`, () => {
      const imported = parseCssImports(entry.file, read(entry.file));
      for (const css of entry.required) {
        expect(imported, `${entry.name} 未加载 ${css}`).toContain(css);
        expect(existsSync(posix.join(repo, css)), `${css} 文件不存在`).toBe(true);
      }
      for (const [before, after] of entry.order) {
        const beforeIndex = imported.indexOf(before);
        const afterIndex = imported.indexOf(after);
        expect(beforeIndex, `${entry.name}：未导入 ${before}`).toBeGreaterThanOrEqual(0);
        expect(afterIndex, `${entry.name}：未导入 ${after}`).toBeGreaterThanOrEqual(0);
        expect(beforeIndex, `${entry.name}：${before} 必须先于 ${after} 加载`).toBeLessThan(afterIndex);
      }
    });
  }

  it("桌面微件专用样式恰好是 6 个功能文件 + 桌面壳，且顺序固定", () => {
    const imported = parseCssImports("src/widgets/main.tsx", read("src/widgets/main.tsx"));
    const widgetCss = imported.filter((css) => css.startsWith("src/components/widgets/"));

    expect(widgetCss).toEqual(WIDGET_PART_CSS);
    expect(imported[imported.length - 1], "widgets-desktop.css 必须是最后一个样式导入").toBe(
      CSS.widgetDesktop,
    );
  });
});

describe("静态 import 解析器", () => {
  it("注释掉的 import 不计入契约", () => {
    const source = `
      // import "../styles-tokens.css";
      /* import "../styles-ui.css"; */
      import "../styles-themes.css";
    `;
    expect(parseCssImports("src/capture/main.tsx", source)).toEqual(["src/styles-themes.css"]);
  });

  it("相对路径按入口目录解析，非 CSS 与动态 import 被忽略", () => {
    const source = `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import "./styles.css";
      import "../styles-themes.css";
      const app = () => import("./lazy");
    `;
    expect(parseCssImports("src/widgets/main.tsx", source)).toEqual([
      "src/widgets/styles.css",
      "src/styles-themes.css",
    ]);
  });
});
