//! 任务编辑器数值步进输入布局契约（2026-12-17）。
//!
//! 事故：编辑任务页「提前提醒（分钟）」的 NumberInput 被撑成整行宽的空白长条——
//! `.field` 是纵向 flex 且默认 `align-items: stretch`，`.ui-number` 作为 flex 子项
//! 被拉到整行宽，步进按钮与数值挤在最左侧，右侧整片空白。
//! 契约：任务编辑器 `.field` 内的 `.ui-number` 收缩为内容宽度并靠左对齐。

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../../styles-themes.css", import.meta.url), "utf8");

/** 取出某个选择器的规则块正文（按完整选择器 + " {" 定位，取到第一个 "}"）。 */
function rule(selector: string): string {
  const start = css.indexOf(selector + " {");
  if (start < 0) throw new Error("找不到规则：" + selector);
  return css.slice(start, css.indexOf("}", start));
}

describe("任务编辑器步进数值输入", () => {
  it(".field 内的 .ui-number 不随纵向 flex 拉伸", () => {
    const body = rule(".task-editor-body .field > .ui-number");
    expect(body).toContain("align-self: flex-start");
    expect(body).toContain("max-width: 100%");
  });
});