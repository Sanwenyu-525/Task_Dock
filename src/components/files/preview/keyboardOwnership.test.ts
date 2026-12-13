/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { registerOverlay, resetOverlayStack } from "../../../lib/overlayStack";
import { ownsContentKey, previewOwnsOverlay } from "./keyboardOwnership";

afterEach(() => {
  resetOverlayStack();
  document.body.replaceChildren();
});

describe("预览键盘归属", () => {
  it.each(["input", "textarea", "select", "audio", "video"])("保留 %s 的原生键盘行为", (tag) => {
    expect(ownsContentKey(document.createElement(tag))).toBe(true);
  });

  it.each(["slider", "combobox", "listbox", "option", "menu", "menuitem", "textbox", "spinbutton", "tablist"])("保留 role=%s 控件内部目标的键盘行为", (role) => {
    const control = document.createElement("div");
    control.setAttribute("role", role);
    const child = document.createElement("span");
    control.append(child);
    expect(ownsContentKey(child)).toBe(true);
  });

  it("contenteditable 祖先内的 SVG 子节点也拥有按键", () => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    const child = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    editor.append(child);
    expect(ownsContentKey(child)).toBe(true);
  });

  it("显式键盘归属标记保留后代按键；普通内容与 contenteditable=false 不占用", () => {
    const control = document.createElement("div");
    control.setAttribute("data-keyboard-owned", "");
    const child = document.createElement("span");
    control.append(child);
    expect(ownsContentKey(child)).toBe(true);
    control.removeAttribute("data-keyboard-owned");
    control.setAttribute("contenteditable", "false");
    expect(ownsContentKey(child)).toBe(false);
    expect(ownsContentKey(null)).toBe(false);
  });

  it("无弹层时允许检查器；自己的 Dialog 允许；确认框/内部菜单阻止底层", () => {
    const dialog = document.createElement("div");
    const preview = document.createElement("div");
    const menu = document.createElement("div");
    dialog.append(preview, menu);
    document.body.append(dialog);
    expect(previewOwnsOverlay(preview)).toBe(true);
    registerOverlay({ kind: "modal", root: dialog, onEscape: vi.fn() });
    expect(previewOwnsOverlay(preview)).toBe(true);
    const closeMenu = registerOverlay({ kind: "menu", root: menu, onEscape: vi.fn() });
    expect(previewOwnsOverlay(preview)).toBe(false);
    closeMenu();
    const confirmation = document.createElement("div");
    document.body.append(confirmation);
    registerOverlay({ kind: "dialog", root: confirmation, onEscape: vi.fn() });
    expect(previewOwnsOverlay(preview)).toBe(false);
    expect(previewOwnsOverlay(null)).toBe(false);
  });
});
