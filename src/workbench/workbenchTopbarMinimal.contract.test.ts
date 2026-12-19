//! 工作台顶栏外观契约（docs/ui-themes/26 §14 选型：D 极简透明）。
//!
//! 顶栏是 WorkbenchShell 内联结构而非独立公共组件，这里守卫：
//! 1) 有效沉浸态时顶栏挂上 `wb-topbar--minimal` 类；
//! 2) workbench.css 提供对应的「透明底 + 无底线 + 无背板控件 + 强调色文字新建」规则。

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import workbenchCss from "./workbench.css?raw";

const here = dirname(fileURLToPath(import.meta.url));
const shellSource = readFileSync(join(here, "WorkbenchShell.tsx"), "utf8");

function blockOf(css: string, selector: string): string {
  const index = css.indexOf(selector);
  expect(index, `缺少选择器 ${selector}`).toBeGreaterThanOrEqual(0);
  const start = css.indexOf("{", index);
  const end = css.indexOf("}", start);
  return css.slice(start + 1, end);
}

describe("工作台顶栏 D 极简透明外观契约", () => {
  it("有效沉浸态时给 header.wb-topbar 追加 wb-topbar--minimal", () => {
    expect(shellSource).toContain("wb-topbar ui-drag-surface ui-drag-session");
    expect(shellSource).toContain('effectiveImmersive ? " wb-topbar--minimal" : ""');
    // 类仍挂在 header 上，原有拖动语义与测试选择器 header.wb-topbar 不被破坏。
    const headerAt = shellSource.indexOf("className={`wb-topbar ui-drag-surface ui-drag-session");
    const headerEnd = shellSource.indexOf(">", headerAt);
    expect(shellSource.slice(headerAt, headerEnd)).toContain("wb-topbar--minimal");
    expect(shellSource.slice(headerAt, headerEnd)).toContain("data-tauri-drag-region");
  });

  it("workbench.css：透明底、无底线、控件去背板、新建为强调色文字按钮", () => {
    const topbar = blockOf(workbenchCss, ".wb-topbar.wb-topbar--minimal {");
    expect(topbar).toContain("background: transparent");
    expect(topbar).toContain("border-bottom-color: transparent");

    const select = blockOf(workbenchCss, ".wb-topbar--minimal .wb-topbar-context > .ui-select-trigger {");
    expect(select).toContain("background: transparent");
    expect(select).toContain("box-shadow: none");

    const search = blockOf(workbenchCss, ".wb-topbar--minimal .wb-search-field {");
    expect(search).toContain("border-color: transparent");
    expect(search).toContain("background: transparent");

    const create = blockOf(workbenchCss, ".wb-topbar--minimal .wb-create-btn {");
    expect(create).toContain("background: transparent");
    expect(create).toContain("color: var(--accent)");
    expect(create).toContain("box-shadow: none");
  });
});