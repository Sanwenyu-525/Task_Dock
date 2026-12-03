//! 正文编辑器布局契约：阅读宽度档位 + 窄容器最小可读高度。
//!
//! jsdom 不做真实布局；这里守住「正文列有上限」「窄容器不再压到三行」两条
//! 结构约束。真实 1920/1440/1280/1024 与明暗主题结果见
//! `tmp/acceptance/novel-nav-20261130/after/`。

import { describe, expect, it } from "vitest";
import editorCss from "../../manuscriptEditor.css?raw";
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
    const textarea = declarationBlock(editorCss, "\n.novel-msx-root .manuscript-textarea {");
    expect(textarea).toContain("max-width: var(--msx-body-max)");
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

describe("MS-LAYOUT-02：≤820px 统一覆盖式资料抽屉", () => {
  // 2026-12-03 起 820px 以下不再做上下分区，也不再保留 560px 第二套规则；
  // workbench 保持横向，editor 占满，inspector absolute 覆盖右侧且独立滚动。
  it("820px 以下 inspector 绝对定位、宽度 320/92%，560 与 561 旧断点已移除", () => {
    const index = manuscriptCss.indexOf("@container manuscript-workbench (max-width: 820.5px)");
    expect(index).toBeGreaterThanOrEqual(0);
    const block = manuscriptCss.slice(index, index + 2600);
    expect(block).toMatch(
      /\.novel-msx-root .manuscript-workbench-frame .manuscript-inspector:not\(\[hidden\]\)\s*\{[^}]*position:\s*absolute;/s,
    );
    expect(block).toMatch(/width:\s*min\(320px,\s*92%\)/);
    expect(block).toMatch(/max-height:\s*none/);
    expect(block).toMatch(/\.manuscript-inspector-drawer-head\s*\{[^}]*display:\s*flex;/s);
    expect(manuscriptCss).not.toContain("@container manuscript-workbench (max-width: 560px)");
    expect(manuscriptCss).not.toContain("@container manuscript-workbench (min-width: 561px)");
    expect(manuscriptCss).not.toMatch(/\.manuscript-inspector\s*\{[^}]*width:\s*min\(560px/s);
  });
});
