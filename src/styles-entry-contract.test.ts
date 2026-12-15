//! 各入口拥有不同的骨架与专用样式。漏掉或移动一层，WebView 开发态会出现颜色或布局差异。
import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const shared = "src/windowControlStyles";
const themes = "src/styles-themes.css";
const flat = "src/styles-flat.css";
const desktopStart = ["src/styles.css", shared, "src/styles-resource.css"];
const desktopEnd = [
  "src/workbench/workbench.css",
  "src/components/global-search/global-search.css",
  "src/styles-components.css",
  "src/styles-pages.css",
  "src/styles-resizer.css",
];

const entries: Record<string, string[]> = {
  "src/main.tsx": [...desktopStart, ...desktopEnd],
  "src/workspace/workspaceEntry.tsx": [...desktopStart, "src/workspace/workspace.css", ...desktopEnd],
  "src/capture/main.tsx": [shared, "src/capture/styles-capture.css"],
  "src/notifications/main.tsx": [shared, "src/notifications/styles-notifications.css"],
  "src/toolbar/main.tsx": [shared, "src/components/mobile/virtual-display/projection-controls/projection-controls.css"],
  "src/widgets/main.tsx": [
    shared,
    "src/components/widgets/widgets-shell.css",
    "src/components/widgets/widgets-card.css",
    "src/components/widgets/widgets-elements.css",
    "src/components/widgets/widgets-content.css",
    "src/components/widgets/widgets-library.css",
    "src/components/widgets/widgets-config.css",
    "src/widgets/widgets-desktop.css",
  ],
  "src/context-menu/main.tsx": [themes, flat, "src/context-menu/styles-context-menu.css"],
  // 提示气泡复用全局 `.ui-tooltip`（overlay.css）：气泡皮肤只允许一处定义。
  "src/tab-hint/main.tsx": [
    themes,
    flat,
    "src/styles-tokens.css",
    "src/styles-ui/overlay.css",
    "src/tab-hint/styles-tab-hint.css",
  ],
  "src/components/component-library/previewHarness.tsx": ["src/styles.css", shared, "src/styles-components.css"],
};

function statements(file: string) {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest).statements;
}

function sideEffectImports(file: string, nodes: readonly ts.Statement[]): string[] {
  return nodes.flatMap((node) => {
    if (!ts.isImportDeclaration(node) || node.importClause || !ts.isStringLiteral(node.moduleSpecifier)) return [];
    const specifier = node.moduleSpecifier.text;
    return [specifier.startsWith(".") ? posix.join(posix.dirname(file), specifier) : specifier];
  });
}

describe("窗口入口样式契约", () => {
  it("共享入口只按主题、扁平预设、语义 Token、控件结构的顺序加载 CSS", () => {
    const file = shared + ".ts";
    const nodes = statements(file);
    const imported = sideEffectImports(file, nodes);
    expect(imported).toEqual([themes, flat, "src/styles-tokens.css", "src/styles-ui.css"]);
    expect(nodes.length).toBe(imported.length);
    for (const css of imported) expect(existsSync(css), css).toBe(true);
  });

  it.each(Object.entries(entries))("%s 按顺序加载公共层与本窗口的专用样式", (file, expected) => {
    const styles = sideEffectImports(file, statements(file)).filter((path) => path === shared || path.endsWith(".css"));
    expect(styles).toEqual(expected);
    for (const css of styles.filter((path) => path !== shared)) expect(existsSync(css), css).toBe(true);
  });

  it("styles-ui.css 只按功能域聚合八个非空样式文件", () => {
    const parts = ["primitives", "overlay", "dropdown", "form-controls", "dialog", "date-picker", "chrome", "accessibility"];
    const aggregate = readFileSync("src/styles-ui.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").trim();
    expect(aggregate.split(/\r?\n/).map((line) => line.trim())).toEqual(
      parts.map((part) => `@import "./styles-ui/${part}.css";`),
    );
    for (const part of parts) expect(readFileSync(`src/styles-ui/${part}.css`, "utf8").trim(), part).not.toBe("");
  });
});
