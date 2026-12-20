//! @vitest-environment jsdom
//! 浏览器保留快捷键（宿主 keydown 路径）纯函数测试：与 Rust `shortcuts::map_shortcut` 规则对齐。

import { describe, expect, it } from "vitest";
import {
  domEventToShortcut,
  isEditableTarget,
  tabCycleIndex,
  zoomFactorForShortcut,
} from "./browserShortcuts";

function keyEvent(
  key: string,
  init: Partial<KeyboardEvent> & { target?: EventTarget | null } = {},
): KeyboardEvent {
  const { target = null, ...rest } = init;
  return {
    key,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    target,
    ...rest,
  } as unknown as KeyboardEvent;
}

describe("domEventToShortcut", () => {
  it("Ctrl 类快捷键映射到对应动作", () => {
    expect(domEventToShortcut(keyEvent("t", { ctrlKey: true }))).toEqual({ action: "new-tab" });
    expect(domEventToShortcut(keyEvent("t", { ctrlKey: true, shiftKey: true }))).toEqual({
      action: "reopen-tab",
    });
    expect(domEventToShortcut(keyEvent("W", { ctrlKey: true }))).toEqual({ action: "close-tab" });
    expect(domEventToShortcut(keyEvent("l", { ctrlKey: true }))).toEqual({ action: "focus-address" });
    expect(domEventToShortcut(keyEvent("r", { ctrlKey: true }))).toEqual({ action: "reload" });
    expect(domEventToShortcut(keyEvent("Tab", { ctrlKey: true }))).toEqual({ action: "next-tab" });
    expect(domEventToShortcut(keyEvent("Tab", { ctrlKey: true, shiftKey: true }))).toEqual({
      action: "prev-tab",
    });
    expect(domEventToShortcut(keyEvent("I", { ctrlKey: true, shiftKey: true }))).toEqual({
      action: "open-devtools",
    });
  });

  it("Ctrl+数字切换标签：1–8 为对应序号，9 固定为最后一个（index 8）", () => {
    expect(domEventToShortcut(keyEvent("1", { ctrlKey: true }))).toEqual({
      action: "select-tab",
      index: 0,
    });
    expect(domEventToShortcut(keyEvent("8", { ctrlKey: true }))).toEqual({
      action: "select-tab",
      index: 7,
    });
    expect(domEventToShortcut(keyEvent("9", { ctrlKey: true }))).toEqual({
      action: "select-tab",
      index: 8,
    });
  });

  it("缩放：Ctrl+= / Ctrl++ 放大，Ctrl+- 缩小，Ctrl+0 重置", () => {
    expect(domEventToShortcut(keyEvent("=", { ctrlKey: true }))).toEqual({ action: "zoom-in" });
    expect(domEventToShortcut(keyEvent("+", { ctrlKey: true, shiftKey: true }))).toEqual({
      action: "zoom-in",
    });
    expect(domEventToShortcut(keyEvent("-", { ctrlKey: true }))).toEqual({ action: "zoom-out" });
    expect(domEventToShortcut(keyEvent("0", { ctrlKey: true }))).toEqual({ action: "zoom-reset" });
  });

  it("Alt 类与功能键：Alt+←/→/D、F5、F12、Esc", () => {
    expect(domEventToShortcut(keyEvent("ArrowLeft", { altKey: true }))).toEqual({ action: "back" });
    expect(domEventToShortcut(keyEvent("ArrowRight", { altKey: true }))).toEqual({
      action: "forward",
    });
    expect(domEventToShortcut(keyEvent("d", { altKey: true }))).toEqual({
      action: "focus-address",
    });
    expect(domEventToShortcut(keyEvent("F5"))).toEqual({ action: "reload" });
    expect(domEventToShortcut(keyEvent("F12"))).toEqual({ action: "open-devtools" });
    expect(domEventToShortcut(keyEvent("Escape"))).toEqual({ action: "stop" });
  });

  it("未定义组合、多余修饰键与输入法组合不命中", () => {
    expect(domEventToShortcut(keyEvent("t", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(
      domEventToShortcut(keyEvent("t", { ctrlKey: true, shiftKey: true, altKey: true })),
    ).toBeNull();
    expect(
      domEventToShortcut(keyEvent("T", { ctrlKey: true, shiftKey: true, metaKey: true })),
    ).toBeNull();
    expect(domEventToShortcut(keyEvent("1", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("-", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("k", { ctrlKey: true, metaKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("t", { ctrlKey: true, isComposing: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("t"))).toBeNull();
    expect(domEventToShortcut(keyEvent("d", { ctrlKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("ArrowLeft", { altKey: true, shiftKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("a", { ctrlKey: true }))).toBeNull();
  });

  it("页面内查找快捷键：Ctrl+F、Ctrl+G / Ctrl+Shift+G、F3 / Shift+F3", () => {
    expect(domEventToShortcut(keyEvent("f", { ctrlKey: true }))).toEqual({ action: "find" });
    expect(domEventToShortcut(keyEvent("g", { ctrlKey: true }))).toEqual({ action: "find-next" });
    expect(domEventToShortcut(keyEvent("g", { ctrlKey: true, shiftKey: true }))).toEqual({
      action: "find-prev",
    });
    expect(domEventToShortcut(keyEvent("F3"))).toEqual({ action: "find-next" });
    expect(domEventToShortcut(keyEvent("F3", { shiftKey: true }))).toEqual({ action: "find-prev" });
    // 多余修饰键 / 未定义组合不接管
    expect(domEventToShortcut(keyEvent("f", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("f", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("g", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("F3", { altKey: true }))).toBeNull();
    expect(domEventToShortcut(keyEvent("F3", { ctrlKey: true }))).toBeNull();
  });

  it("可编辑控件内放行查找家族（Ctrl+F / Ctrl+G / F3），地址栏与查找框里也能用", () => {
    const input = document.createElement("input");
    expect(domEventToShortcut(keyEvent("f", { ctrlKey: true, target: input }))).toEqual({
      action: "find",
    });
    expect(domEventToShortcut(keyEvent("g", { ctrlKey: true, target: input }))).toEqual({
      action: "find-next",
    });
    expect(
      domEventToShortcut(keyEvent("g", { ctrlKey: true, shiftKey: true, target: input })),
    ).toEqual({ action: "find-prev" });
    expect(domEventToShortcut(keyEvent("F3", { target: input }))).toEqual({ action: "find-next" });
    expect(domEventToShortcut(keyEvent("F3", { shiftKey: true, target: input }))).toEqual({
      action: "find-prev",
    });
  });

  it("可编辑控件内只放行 Ctrl+T/W/L/R、Ctrl+Shift+T、查找家族、Ctrl+数字与缩放，其余留给输入框", () => {
    const input = document.createElement("input");
    const field = keyEvent("Tab", { ctrlKey: true, target: input });
    expect(domEventToShortcut(field)).toBeNull();
    expect(domEventToShortcut(keyEvent("Escape", { target: input }))).toBeNull();
    expect(domEventToShortcut(keyEvent("F5", { target: input }))).toBeNull();
    expect(domEventToShortcut(keyEvent("ArrowLeft", { altKey: true, target: input }))).toBeNull();
    expect(domEventToShortcut(keyEvent("t", { ctrlKey: true, target: input }))).toEqual({
      action: "new-tab",
    });
    expect(
      domEventToShortcut(keyEvent("t", { ctrlKey: true, shiftKey: true, target: input })),
    ).toEqual({ action: "reopen-tab" });
    expect(domEventToShortcut(keyEvent("w", { ctrlKey: true, target: input }))).toEqual({
      action: "close-tab",
    });
    expect(domEventToShortcut(keyEvent("l", { ctrlKey: true, target: input }))).toEqual({
      action: "focus-address",
    });
    expect(domEventToShortcut(keyEvent("2", { ctrlKey: true, target: input }))).toEqual({
      action: "select-tab",
      index: 1,
    });
    expect(domEventToShortcut(keyEvent("=", { ctrlKey: true, target: input }))).toEqual({
      action: "zoom-in",
    });
  });
});

describe("isEditableTarget", () => {
  it("文本框/搜索框/多行文本/下拉/contenteditable 视为可编辑，按钮与复选不视为可编辑", () => {
    const text = document.createElement("input");
    expect(isEditableTarget(text)).toBe(true);
    const search = document.createElement("input");
    search.type = "search";
    expect(isEditableTarget(search)).toBe(true);
    expect(isEditableTarget(document.createElement("textarea"))).toBe(true);
    expect(isEditableTarget(document.createElement("select"))).toBe(true);
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    expect(isEditableTarget(editable)).toBe(true);
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    expect(isEditableTarget(checkbox)).toBe(false);
    expect(isEditableTarget(document.createElement("button"))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe("快捷键辅助计算", () => {
  it("缩放动作按 0.1 步进，重置回 1", () => {
    expect(zoomFactorForShortcut(1, "zoom-in")).toBeCloseTo(1.1);
    expect(zoomFactorForShortcut(1.1, "zoom-in")).toBeCloseTo(1.2);
    expect(zoomFactorForShortcut(1, "zoom-out")).toBeCloseTo(0.9);
    expect(zoomFactorForShortcut(1.7, "zoom-reset")).toBe(1);
    expect(zoomFactorForShortcut(Number.NaN, "zoom-in")).toBeCloseTo(1.1);
  });

  it("标签循环序：首尾回绕，空列表返回 -1", () => {
    expect(tabCycleIndex(0, 3, 1)).toBe(1);
    expect(tabCycleIndex(2, 3, 1)).toBe(0);
    expect(tabCycleIndex(0, 3, -1)).toBe(2);
    expect(tabCycleIndex(1, 3, -1)).toBe(0);
    expect(tabCycleIndex(0, 0, 1)).toBe(-1);
  });
});