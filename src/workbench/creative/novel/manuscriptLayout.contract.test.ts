//! 正文编辑器布局契约：阅读宽度档位 + 窄容器最小可读高度。
//!
//! jsdom 不做真实布局；这里守住「正文列有上限」「窄容器不再压到三行」两条
//! 结构约束。真实 1920/1440/1280/1024 与明暗主题结果见
//! `tmp/acceptance/novel-nav-20261130/after/`。

import { describe, expect, it } from "vitest";
import editorCss from "../../manuscriptEditor.css?raw";
import panelTsx from "../../NovelManuscriptPanel.tsx?raw";
import manuscriptCss from "./manuscript.css?raw";

function declarationBlock(css: string, selector: string): string {
  const index = css.indexOf(selector);
  expect(index, `缺少选择器 ${selector}`).toBeGreaterThanOrEqual(0);
  const start = css.indexOf("{", index);
  const end = css.indexOf("}", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return css.slice(start + 1, end);
}

describe("MS-LAYOUT-01：正文阅读宽度有上限且两档一致", () => {
  const root = declarationBlock(editorCss, "\n.novel-msx-root {");

  it("舒适档 840px、宽屏档占满中间可用宽度，不随窗口无限扩张", () => {
    expect(root).toContain("--msx-body-max: 840px");
    const wide = declarationBlock(editorCss, '\n.novel-msx-root[data-reading-width="wide"] {');
    expect(wide).toContain("--msx-body-max: 100%");
    const column = declarationBlock(
      editorCss,
      "\n.novel-msx-root :is(.manuscript-editor-head, .manuscript-textarea-stack, .novel-msx-footer) {",
    );
    expect(column).toContain("width: 100%;");
    expect(column).toContain("max-width: var(--msx-body-max)");
    expect(column).toContain("margin-inline: auto;");
    expect(editorCss).not.toContain("var(--msx-body-max) +");
    const stack = declarationBlock(editorCss, "\n.novel-msx-root .manuscript-textarea-stack {");
    expect(stack).toContain("flex: 1 1 0;");
    expect(stack).toContain("min-height: 0;");
    expect(panelTsx).toMatch(/className="manuscript-textarea-stack"[\s\S]*?<textarea[\s\S]*?ref=\{textareaRef\}/);
  });
});

describe("MS-LAYOUT-01A：稿纸不继承全局输入框边线", () => {
  it("透明稿纸在聚焦时也不加描边、阴影或左侧竖线", () => {
    const sharedPaper = declarationBlock(editorCss, "\n.novel-msx-root :is(.manuscript-textarea, .manuscript-mention-backdrop) {");
    expect(sharedPaper).toContain("border: 0;");
    expect(sharedPaper).toContain("background: transparent;");
    expect(sharedPaper).toContain("box-shadow: none;");
    expect(sharedPaper).toContain("white-space: pre-wrap;");
    const textarea = declarationBlock(editorCss, "\n.novel-msx-root .manuscript-textarea {");
    expect(textarea).toContain("overflow-anchor: none;");
    const backdrop = declarationBlock(editorCss, "\n.novel-msx-root .manuscript-mention-backdrop {");
    expect(backdrop).toContain("pointer-events: none;");
    const focused = declarationBlock(editorCss, "\n.novel-msx-root .manuscript-textarea:focus-visible {");
    expect(focused).toContain("box-shadow: none;");
    expect(focused).toContain("outline: none;");
    expect(editorCss).not.toContain(".manuscript-editor:has(> .manuscript-textarea:focus-visible)");
    expect(editorCss).not.toMatch(/caret-color:\s*transparent/);
  });
});

describe("MS-LAYOUT-01B：正文页 WorkspaceSplit 分隔条实际 6px", () => {
  it("网格第二列与拖拽条本体同为 6px，不溢出压住正文", () => {
    const grid = declarationBlock(
      manuscriptCss,
      "\n.manuscript-root .workspace-split:not(.is-single) {",
    );
    expect(grid).toContain("var(--workspace-split-sidebar) 6px minmax(0, 1fr)");
    const resizer = declarationBlock(
      manuscriptCss,
      "\n.manuscript-root .workspace-split__resizer {",
    );
    expect(resizer).toContain("width: 6px");
    expect(resizer).toContain("min-width: 6px");
  });
});

describe("MS-LAYOUT-01C：正文页窄容器目录上/正文下，不挤压", () => {
  it("820px 以下正文页先切单列，目录占 42%，正文拿到剩余高度", () => {
    expect(manuscriptCss).toContain("@container workspace-split (max-width: 820px)");
    const stack = manuscriptCss.slice(
      manuscriptCss.indexOf("@container workspace-split (max-width: 820px)"),
      manuscriptCss.indexOf("@container workspace-split (max-width: 820px)") + 1200,
    );
    expect(stack).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(stack).toContain("grid-template-rows: minmax(0, 42%) minmax(0, 1fr)");
    expect(stack).toContain("grid-row: 2");
    expect(stack).toContain(".workspace-split__resizer");
  });
});

describe("MS-LAYOUT-02：资料布局唯一事实源为 React 的 E ≤ 820.5", () => {
  it("CSS 按布局标记覆盖右侧，不重复以原始 W 判档", () => {
    expect(panelTsx).toContain("INSPECTOR_DRAWER_BREAKPOINT = 820.5");
    expect(panelTsx).toContain("MANUSCRIPT_TREE_RAIL_WIDTH = 48");
    expect(panelTsx).toContain('data-inspector-layout={narrowLayout ? "drawer" : "docked"}');
    expect(manuscriptCss).not.toContain("@container manuscript-workbench (max-width: 820.5px)");
    const selector = '.novel-msx-root .manuscript-workbench-frame[data-inspector-layout="drawer"]';
    const drawer = declarationBlock(manuscriptCss, selector + " .manuscript-inspector {");
    expect(drawer).toContain("position: absolute;");
    expect(drawer).toContain("var(--msx-drawer-top, 0px) 0 var(--msx-drawer-bottom, 0px) auto");
    expect(drawer).toMatch(/width:\s*min\(320px,\s*92%\)/);
    expect(drawer).toContain("max-height: none");
    expect(drawer).toContain("z-index: var(--z-drawer)");
    expect(manuscriptCss).toContain(".manuscript-inspector-scrim {");
    expect(panelTsx).not.toContain("manuscript-inspector-drawer-head");
    expect(manuscriptCss).not.toContain("@container manuscript-workbench (max-width: 560px)");
    expect(manuscriptCss).not.toContain("@container manuscript-workbench (min-width: 561px)");
    expect(manuscriptCss).not.toMatch(/\.manuscript-inspector\s*\{[^}]*width:\s*min\(560px/s);
  });
});

it("目录折叠有 48px 水平字轨，窄档正文回到唯一网格列", () => {
  const rail = declarationBlock(editorCss, ".novel-msx-root .manuscript-tree-rail {");
  const button = declarationBlock(editorCss, ".novel-msx-root .manuscript-tree-rail-btn {");
  expect(rail).toContain("width: 48px");
  expect(button).toContain("width: 40px");
  expect(button).toContain("min-height: 44px");
  expect(button).not.toContain("writing-mode");
  expect(editorCss).toContain("@container workspace-split (max-width: 620px)");
  expect(editorCss).not.toMatch(/grid-(template|column|row)/);
  const narrow = manuscriptCss.slice(manuscriptCss.lastIndexOf("@container workspace-split (max-width: 820px)"));
  expect(narrow).toMatch(/is-tree-collapsed[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  expect(narrow).toMatch(/is-tree-collapsed[^}]*\.workspace-split__main[^}]*grid-column:\s*1;\s*grid-row:\s*1;/);
});

it("正文面板不画围合边框与圆角，纸张灰连续铺满中间栏，也不增加阴影", () => {
  const editor = declarationBlock(editorCss, ".novel-msx-root .manuscript-editor {");
  expect(editor).toContain("border: 0;");
  expect(editor).toContain("border-radius: 0;");
  expect(editor).toContain("background: var(--msx-paper-bg)");
  expect(editor).toContain("box-shadow: none");
  // 分界只由两条 ui-resizer 细线承担；面板不得再自带边框。
  expect(editor).not.toContain("border: 1px");
});

describe("MS-LAYOUT-02A：遮罩与抽屉共用退出生命周期", () => {
  const drawerSelector = '.novel-msx-root .manuscript-workbench-frame[data-inspector-layout="drawer"]';

  it("同一 hidden 标记驱动相同 160ms 离散 display 过渡，遮罩不再单独卸载/播放 keyframes", () => {
    const scrim = declarationBlock(manuscriptCss, "\n.manuscript-inspector-scrim {");
    const drawer = declarationBlock(manuscriptCss, drawerSelector + " .manuscript-inspector {");
    expect(scrim).toContain("transition: opacity 160ms ease-out, display 160ms allow-discrete;");
    expect(drawer).toContain("transition: opacity 160ms ease-out, translate 160ms ease-out, display 160ms allow-discrete;");
    const scrimHidden = declarationBlock(manuscriptCss, "\n.manuscript-inspector-scrim[hidden] {");
    expect(scrimHidden).toContain("opacity: 0;");
    expect(scrimHidden).toContain("pointer-events: none;");
    expect(manuscriptCss).toContain("@starting-style {");
    expect(manuscriptCss).toContain(".manuscript-inspector-scrim:not([hidden])");
    expect(manuscriptCss).not.toContain("manuscript-inspector-scrim-in");
    expect(manuscriptCss).not.toContain("@keyframes manuscript-inspector-scrim");
    expect(panelTsx).toContain("hidden={!drawerActive}");
    expect(panelTsx).toContain("hidden={!inspectorOpen || (narrowLayout && chapterLoading)}");
  });

  it("宽档不渲染遮罩；窄档遮罩与抽屉同属一个布局标记", () => {
    expect(panelTsx).toContain("{narrowLayout && selectedId && (");
    expect(panelTsx).toContain('data-inspector-layout={narrowLayout ? "drawer" : "docked"}');
    expect(panelTsx).toContain('className="manuscript-inspector-scrim"');
    expect(panelTsx).toContain('aria-hidden="true"');
  });

  it("Reduced Motion 同时取消遮罩与抽屉过渡，不保留单独遮罩动画", () => {
    const reduced = manuscriptCss.slice(manuscriptCss.indexOf("@media (prefers-reduced-motion: reduce) {"));
    expect(reduced).toContain(".manuscript-inspector-scrim {\n    transition: none;");
    expect(reduced).toContain(".manuscript-workbench-frame[data-inspector-layout=\"drawer\"] .manuscript-inspector {\n    transition: none;");
    expect(manuscriptCss).not.toContain("animation: manuscript-inspector-scrim");
  });
});

describe("MS-LAYOUT-03：顶栏按页面容器降级为位置行 + 工具行", () => {
  it("窄档顶栏改为两行：位置行取满整行，工具簇整行左起排", () => {
    // 编辑器本身不做查询容器：加 container-type 会改变它在 workbench 里的
    // flex 基准尺寸，宽档顶栏会被连带挤成两行。
    const editor = declarationBlock(editorCss, ".novel-msx-root .manuscript-editor {");
    expect(editor).not.toContain("container");

    const narrowStart = editorCss.indexOf("@container ui-page (max-width: 1480px) {");
    expect(narrowStart).toBeGreaterThanOrEqual(0);
    const narrow = editorCss.slice(narrowStart, narrowStart + 760);
    expect(narrow).toContain(".manuscript-editor-head {");
    expect(narrow).toContain("flex-direction: column;");
    expect(narrow).toContain(".novel-msx-breadcrumb {");
    expect(narrow).toContain("inline-size: 100%;");
    expect(narrow).toContain(".novel-msx-head-right {");
    expect(narrow).toContain("justify-content: flex-start;");
    expect(narrow).toContain("margin-inline-start: 0;");
  });

  it("宽档保留「位置与工具同排」的原样，工具簇仍靠右且可整簇换行", () => {
    const cluster = declarationBlock(editorCss, "\n.novel-msx-head-right {");
    expect(cluster).toContain("justify-content: flex-end;");
    expect(cluster).toContain("flex-wrap: wrap;");
    expect(cluster).toContain("margin-inline-start: auto;");
    // 降级只由容器查询承担，不引入视口断点。
    expect(editorCss).not.toMatch(/@media[^{]*max-width:\s*1480px/);
  });
});