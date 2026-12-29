//! 正文编辑器布局契约：阅读宽度档位 + 窄容器最小可读高度。
//!
//! jsdom 不做真实布局；这里守住「正文列有上限」「窄容器不再压到三行」两条
//! 结构约束。真实 1920/1440/1280/1024 与明暗主题结果见
//! `tmp/acceptance/novel-nav-20261130/after/`。

import { describe, expect, it } from "vitest";
import editorCss from "../../manuscriptEditor.css?raw";
import panelTsx from "../../NovelManuscriptPanel.tsx?raw";
import manuscriptCss from "./manuscript.css?raw";
import selectionActionsTsx from "./ManuscriptSelectionActions.tsx?raw";
import navigationActionsTsx from "./ManuscriptChapterNavigation.tsx?raw";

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

  it("舒适档 736px（约 46 汉字/行）、宽屏档 928px（约 58 汉字/行），不随窗口无限扩张", () => {
    expect(root).toContain("--msx-body-max: 736px");
    expect(root).toContain("--msx-body-wide: 928px");
    const wide = declarationBlock(editorCss, '\n.novel-msx-root[data-reading-width="wide"] {');
    expect(wide).toContain("--msx-body-max: var(--msx-body-wide)");
    const column = declarationBlock(
      editorCss,
      "\n.novel-msx-root :is(.manuscript-doc-head, .manuscript-textarea-stack, .novel-msx-footer, .ws-notice) {",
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

describe("MS-LAYOUT-01D：正文工作台铺满可用宽", () => {
  it("不再用 1280px 限宽居中，正文卡随三栏铺满可用宽", () => {
    const focusRoot = declarationBlock(editorCss, "\n.wb-project-focus-novel .manuscript-root {");
    expect(focusRoot).toContain("width: 100%;");
    expect(focusRoot).toContain("max-width: none;");
    expect(focusRoot).toContain("margin-inline: 0;");
    expect(manuscriptCss).not.toMatch(/\.manuscript-root\s*\{[^}]*max-width:\s*\d+px/s);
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

describe("MS-LAYOUT-01B：正文页 WorkspaceSplit 分隔条与灰缝同宽", () => {
  it("网格第二列与拖拽条本体同为 --msx-gap，不溢出压住正文", () => {
    const grid = declarationBlock(
      manuscriptCss,
      "\n.manuscript-root .workspace-split:not(.is-single) {",
    );
    expect(grid).toContain("var(--msx-dir-w) var(--msx-gap) minmax(0, 1fr)");
    const resizer = declarationBlock(
      manuscriptCss,
      "\n.manuscript-root .workspace-split__resizer {",
    );
    expect(resizer).toContain("width: var(--msx-gap)");
    expect(resizer).toContain("min-width: var(--msx-gap)");
  });
});

describe("MS-LAYOUT-01C：正文页窄容器目录改为覆盖抽屉，正文占满整高", () => {
  it("820px 以下正文页单列满高，目录浮出为 320px 抽屉并带遮罩，分隔条隐藏", () => {
    expect(manuscriptCss).toContain("@container workspace-split (max-width: 820px)");
    const start = manuscriptCss.indexOf("@container workspace-split (max-width: 820px)");
    const drawer = manuscriptCss.slice(start, start + 1600);
    expect(drawer).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(drawer).toContain("grid-template-rows: minmax(0, 1fr)");
    expect(drawer).toContain("position: absolute");
    expect(drawer).toContain("width: min(320px, calc(100% - 48px))");
    expect(drawer).toContain("z-index: var(--z-drawer)");
    expect(drawer).toContain("box-shadow: var(--wing-panel-shadow)");
    expect(drawer).toContain(".workspace-split__resizer");
    expect(drawer).toContain(".manuscript-root:not(.is-tree-collapsed) .workspace-split::after");
    expect(drawer).toContain("background: color-mix(in srgb, var(--dialog-scrim) 62%, transparent)");
    expect(drawer).not.toContain("42%");
    expect(panelTsx).toContain("DIRECTORY_DRAWER_BREAKPOINT = 820");
    expect(panelTsx).toContain("narrowDirectory && !treeCollapsed && !immersiveMode");
    expect(panelTsx).toContain('data-directory-layout={narrowDirectory ? "drawer" : "docked"}');
    expect(panelTsx).toContain("setNarrowDirectory(measured <= DIRECTORY_DRAWER_BREAKPOINT)");
    expect(panelTsx).toContain("closeDirectoryDrawer");
    // 窄档默认收起目录，把整高让给正文；真实宽度由根容器实测，不新增独立 observer。
    expect(panelTsx).toMatch(/previousNarrowDirectory\.current === narrowDirectory/);
  });
});

describe("MS-LAYOUT-02：资料布局唯一事实源为 React 的 E ≤ 820.5", () => {
  it("CSS 按布局标记覆盖右侧，不重复以原始 W 判档", () => {
    expect(panelTsx).toContain("INSPECTOR_DRAWER_BREAKPOINT = 820.5");
    // 目录折叠不再留下 48px 竖轨，有效宽度即 frame 宽度，预算函数不再接收折叠态。
    expect(panelTsx).not.toContain("MANUSCRIPT_TREE_RAIL_WIDTH");
    expect(panelTsx).toContain("function inspectorMaxForFrame(frameWidth: number | null): number | null");
    expect(panelTsx).toContain('data-inspector-layout={narrowLayout ? "drawer" : "docked"}');
    expect(manuscriptCss).not.toContain("@container manuscript-workbench (max-width: 820.5px)");
    const selector = '.novel-msx-root .manuscript-workbench-frame[data-inspector-layout="drawer"]';
    const drawer = declarationBlock(manuscriptCss, selector + " .manuscript-inspector {");
    expect(drawer).toContain("position: absolute;");
    expect(drawer).toContain("var(--msx-drawer-top, 0px) 0 var(--msx-drawer-bottom, 0px) auto");
    expect(drawer).toMatch(/width:\s*min\(320px,\s*92%\)/);
    expect(drawer).toContain("max-height: none");
    expect(drawer).toContain("z-index: var(--z-drawer)");
    const drawerEditor = declarationBlock(manuscriptCss, selector + " .manuscript-editor {");
    expect(drawerEditor).toContain("--msx-pad-x: var(--space-3)");
    expect(drawerEditor).toContain("padding: 0 var(--msx-pad-x) var(--space-2)");
    expect(manuscriptCss).toContain(".manuscript-inspector-scrim {");
    expect(panelTsx).not.toContain("manuscript-inspector-drawer-head");
    expect(manuscriptCss).not.toContain("@container manuscript-workbench (max-width: 560px)");
    expect(manuscriptCss).not.toContain("@container manuscript-workbench (min-width: 561px)");
    expect(manuscriptCss).not.toMatch(/\.manuscript-inspector\s*\{[^}]*width:\s*min\(560px/s);
  });
});

it("目录折叠不留竖轨：展开按钮排在正文顶栏最左侧（卷章位置之前），窄档正文回到唯一网格列", () => {
  expect(editorCss).not.toContain(".manuscript-tree-rail");
  expect(panelTsx).not.toContain("manuscript-tree-rail");
  expect(editorCss).toContain("@container workspace-split (max-width: 620px)");
  // 档位三栏网格落在 editor.css：目录列宽 = 档位变量，间隙 = 灰缝。
  expect(editorCss).toContain("grid-template-columns: var(--msx-dir-w) var(--msx-gap) minmax(0, 1fr)");
  const narrow = manuscriptCss.slice(manuscriptCss.lastIndexOf("@container workspace-split (max-width: 820px)"));
  expect(narrow).toMatch(/is-tree-collapsed[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  expect(narrow).toMatch(/is-tree-collapsed[^}]*\.workspace-split__main[^}]*grid-column:\s*1;\s*grid-row:\s*1;/);
  // 「目录」折叠/展开是正文卡顶栏最左侧的第一个控件（卷/章位置之前）；
  // 章节工具收敛进 role="toolbar" 分组，「本章查找」在工具分组内。
  expect(panelTsx).toMatch(
    /<header className="manuscript-editor-head">\s*\{directoryToggleButton\}\s*<div className="manuscript-editor-position">/,
  );
  expect(panelTsx).toMatch(
    /<div className="novel-msx-head-right">\s*<div className="novel-msx-tools" role="toolbar" aria-label="章节工具">\s*\{chapterReady && chapter && \(\s*<button[^>]*aria-label="本章查找"[\s\S]*?<\/button>\s*\)\}\s*\{chapterReady && chapter && \(\s*<ManuscriptSelectionActions/,
  );
  expect(panelTsx).toContain('role="toolbar" aria-label="章节工具"');
  const toggleStart = panelTsx.indexOf("const directoryToggleButton");
  const toggleMarkup = panelTsx.slice(toggleStart, panelTsx.indexOf("</button>", toggleStart));
  expect(toggleMarkup).toContain('className="ws-btn manuscript-directory-toggle"');
  expect(toggleMarkup).toContain('aria-label={treeCollapsed ? "展开卷章目录" : "收起卷章目录"}');
  expect(toggleMarkup).toContain("目录");
  // 没有章节顶栏（未选章 / 读取中）时按钮固定在编辑区左上角作为面板级把手，
  // 不再借用居中的 736px 正文列，避免折叠后无入口或按钮悬空。
  expect(panelTsx).toContain('className="manuscript-directory-dock"');
  expect(editorCss).toContain(".novel-msx-root .manuscript-directory-dock {");
  expect(editorCss).toContain("position: absolute;");
  expect(editorCss).not.toContain("manuscript-editor-head--directory-only");
});

it("正文是白色圆角卡片：1px 描边 + 16px 圆角 + 柔投影，与两侧栏留 12px 灰缝", () => {
  const editor = declarationBlock(editorCss, ".novel-msx-root .manuscript-editor {");
  expect(editor).toContain("border: 1px solid var(--border-subtle);");
  expect(editor).toContain("border-radius: var(--msx-card-radius);");
  expect(editor).toContain("background: var(--msx-canvas);");
  expect(editor).toContain("box-shadow: var(--msx-card-shadow);");
  expect(editor).toContain("margin: 0;");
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

describe("MS-LAYOUT-03：顶栏一行承载位置、保存状态、导航、资料开关与工具", () => {
  it("顶栏不拆两行：位置与工具同排，工具簇靠右且不整簇换行", () => {
    // 编辑器本身不做查询容器：加 container-type 会改变它在 workbench 里的
    // flex 基准尺寸。
    const editor = declarationBlock(editorCss, ".novel-msx-root .manuscript-editor {");
    expect(editor).not.toContain("container");

    const head = declarationBlock(editorCss, ".novel-msx-root .manuscript-editor-head {");
    expect(head).toContain("flex-direction: row;");
    expect(head).toContain("flex-wrap: nowrap;");
    // 不再有按 1480px 把顶栏压成两行的容器查询或视口断点。
    expect(editorCss).not.toMatch(/@container[^{]*max-width:\s*1480px/);
    expect(editorCss).not.toMatch(/@media[^{]*max-width:\s*1480px/);

    const cluster = declarationBlock(editorCss, "\n.novel-msx-head-right {");
    expect(cluster).toContain("justify-content: flex-end;");
    expect(cluster).toContain("flex-wrap: nowrap;");
    expect(cluster).toContain("margin-inline-start: auto;");
  });

  it("层级 位置与工具 → 章名 → 正文：章名是页面最大字号，纯章号不升为主标题", () => {
    // 章名（唯一 h2）为页面最大字号，primary 文本。
    const title = declarationBlock(editorCss, ".novel-msx-root .manuscript-editor-title {");
    // The integrated prototype uses 26px (24px page-title + 2px spacing token).
    expect(title).toContain("font-size: calc(var(--font-size-page-title) + var(--space-0-5));");
    expect(title).toContain("line-height: 1.32;");
    expect(title).toContain("font-weight: 650;");
    expect(title).toContain("color: var(--text-primary);");
    // 章序保持 tertiary；纯章号的 h2 也落到同一层级。
    const ordinal = declarationBlock(editorCss, ".novel-msx-root .manuscript-editor-title.manuscript-editor-title--ordinal {");
    expect(ordinal).toContain("font-size: var(--msx-row-font);");
    expect(ordinal).toContain("font-weight: 400;");
    expect(ordinal).toContain("color: var(--text-tertiary);");
  });
});

describe("MS-TOOL：章节工具统一图标钮，宽档展开文字", () => {
  it("SelectionActions 与 CrossModuleActions 的工具按钮挂公共类、带 data-tip、无原生 title", () => {
    const selectionTools = selectionActionsTsx.match(/className="ws-btn novel-msx-tool"/g) ?? [];
    const navigationTools = navigationActionsTsx.match(/className="ws-btn novel-msx-tool"/g) ?? [];
    expect(selectionTools.length).toBe(3);
    expect(selectionActionsTsx).toContain('aria-controls="manuscript-chapter-context"');
    expect(selectionActionsTsx).not.toContain("<ManuscriptAnnotations");
    expect(navigationTools.length).toBe(3);
    expect(selectionActionsTsx).not.toMatch(/\btitle=/);
    expect(navigationActionsTsx).not.toMatch(/\btitle=/);
    // 工具文本统一包进 label 层；图标 lucide 组件保留 aria-hidden。
    expect(selectionActionsTsx).toContain('className="novel-msx-tool-label"');
    expect(navigationActionsTsx).toContain('className="novel-msx-tool-label"');
  });

  it("默认 28×28 纯图标、label 隐藏；工作区 ≥1840px 展开图标 + 文字", () => {
    const tool = declarationBlock(editorCss, ".novel-msx-root .novel-msx-tool {");
    expect(tool).toContain("width: var(--msx-tool-height);");
    expect(tool).toContain("height: var(--msx-tool-height);");
    // 按原型 .tool：去掉 ws-btn 的按钮边框与底色，悬停才出现浅底。
    expect(tool).toContain("border: 0;");
    expect(tool).toContain("background: transparent;");
    const toolHover = declarationBlock(editorCss, ".novel-msx-root .novel-msx-tool:hover:not(:disabled) {");
    expect(toolHover).toContain("background: var(--surface-hover);");
    const label = declarationBlock(editorCss, ".novel-msx-root .novel-msx-tool-label {");
    expect(label).toContain("display: none;");
    const wideStart = editorCss.indexOf("@container manuscript-root (min-width: 1840px)");
    expect(wideStart).toBeGreaterThanOrEqual(0);
    const wide = editorCss.slice(wideStart, wideStart + 400);
    expect(wide).toContain(".novel-msx-tool-label");
    expect(wide).toContain("display: inline;");
  });

  it("两组工具都收敛进顶栏 role=toolbar 章节工具分组", () => {
    expect(panelTsx).toContain('<div className="novel-msx-tools" role="toolbar" aria-label="章节工具">');
    expect(panelTsx).toContain("<ManuscriptSelectionActions");
    expect(panelTsx).toContain("<ManuscriptCrossModuleActions");
  });
});