//! 工作台任务页「日期分段 + 工具组」网格契约（2026-12-15）。
//!
//! 事故：第六个分段「长期待办」加入后，它自动排进第 2 行第 3 列——而那格原本
//! 是留给 `.tasks-actions` 工具组的（旧规则按 5 个分段设计）。两者矩形几乎完全
//! 重合（实测 tab `363,362,76,24` 与 actions `365,364,76,24`），真实点击落点被
//! 「查看帮助」「暂停提醒调度」拦截，「长期待办」四字也在 76px 里被省略号截断。
//!
//! 本契约锁住修复后的事实：分段区占左两列、工具组独占右列，两者不共享网格单元，
//! 分段数量再增减也不会压到工具组。

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./tasks-workspace.css", import.meta.url), "utf8");

/** 取出某个选择器的规则块正文（按完整选择器 + " {" 定位，取到第一个 "}"）。 */
function rule(selector: string): string {
  const start = css.indexOf(selector + " {");
  if (start < 0) throw new Error("找不到规则：" + selector);
  return css.slice(start, css.indexOf("}", start));
}

const VIEWS = ".tasks-panel.tasks-workspace-layout .tasks-views";
const ACTIONS = ".tasks-panel.tasks-workspace-layout .tasks-viewbar > .tasks-actions";

describe("工作台任务页分段网格", () => {
  it("分段区占左两列，工具组独占第三列", () => {
    expect(rule(VIEWS)).toContain("grid-column: 1 / 3");
    expect(rule(ACTIONS)).toContain("grid-column: 3");
  });

  it("分段网格只有两列：第六段不可能与工具组落在同一格", () => {
    const tracks = rule(VIEWS).match(/grid-template-columns:\s*([^;]+);/)?.[1] ?? "";
    expect(tracks.match(/minmax\(0,\s*1fr\)/g)).toHaveLength(2);
  });

  it("工具组不再占用分段行内的格位（防回退到 grid-row: 2）", () => {
    expect(rule(ACTIONS)).not.toMatch(/grid-row:\s*2\s*;/);
    expect(rule(ACTIONS)).toContain("grid-row: 1 / -1");
  });
});