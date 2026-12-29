//! DateTimeCapsulePicker 窄窗宽度守卫（2026-12-26）。
//!
//! `.ui-dtcap` 的 `width: min(316px, calc(100vw - 24px))` 没有扣掉 `.ui-popover`
//! 外壳的 4px 内边距 + 1px 边框：320px 视口里面板内容宽比外壳可用内容宽多 2px，
//! 右缘溢出弹层。用 `max-width: 100%` 把面板收进外壳内容盒，避免再次溢出。

import { describe, expect, it } from "vitest";

import capsuleCss from "./dateTimeCapsulePicker.css?raw";

describe("DateTimeCapsulePicker 窄窗宽度守卫", () => {
  it(".ui-dtcap 宽度不超过弹层外壳内容盒", () => {
    const clean = capsuleCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = /\.ui-dtcap\s*\{([^}]*)\}/.exec(clean);
    expect(rule).toBeTruthy();
    const body = rule![1];
    expect(body).toMatch(/width:\s*min\(316px,\s*calc\(100vw - 24px\)\)/);
    expect(body).toContain("max-width: 100%");
  });
});