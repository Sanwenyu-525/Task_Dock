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

  it("舒适档 700px、宽屏档 900px，不随窗口无限扩张", () => {
    expect(root).toContain("--msx-body-max: 700px");
    const wide = declarationBlock(editorCss, '\n.novel-msx-root[data-reading-width="wide"] {');
    expect(wide).toContain("--msx-body-max: 900px");
    const textarea = declarationBlock(editorCss, "\n.novel-msx-root .manuscript-textarea {");
    expect(textarea).toContain("max-width: var(--msx-body-max)");
  });
});

describe("MS-LAYOUT-02：上下分区仍保留可读的正文高度", () => {
  it("容器 ≤720px 时正文最小高度 300px，而不是压到 96px", () => {
    const index = manuscriptCss.indexOf("@container manuscript-workbench (max-width: 720px)");
    expect(index).toBeGreaterThanOrEqual(0);
    const block = manuscriptCss.slice(index, index + 2400);
    expect(block).toMatch(/\.manuscript-textarea\s*\{\s*min-height:\s*300px;/);
    expect(block).not.toContain("min-height: 96px");
  });
});
