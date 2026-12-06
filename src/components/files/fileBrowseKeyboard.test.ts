/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { registerOverlay, resetOverlayStack } from "../../lib/overlayStack";
import { fileBrowseStepForKey } from "./fileBrowseKeyboard";

afterEach(() => {
  resetOverlayStack();
  document.body.replaceChildren();
});

function dispatchKey(target: EventTarget, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("文件浏览方向键", () => {
  it("仅判断方向，不提前消费事件或占用 Escape/翻页键", () => {
    const root = document.createElement("div");
    const right = dispatchKey(root);
    expect(fileBrowseStepForKey(right, root)).toBe(1);
    expect(right.defaultPrevented).toBe(false);
    expect(fileBrowseStepForKey(dispatchKey(root, { key: "ArrowLeft" }), root)).toBe(-1);
    for (const key of ["Escape", "PageDown", "Home", " "]) {
      expect(fileBrowseStepForKey(dispatchKey(root, { key }), root)).toBeNull();
    }
  });

  it.each(["altKey", "ctrlKey", "metaKey", "shiftKey", "isComposing"])("不处理 %s 修饰或输入法候选按键", (property) => {
    const root = document.createElement("div");
    expect(fileBrowseStepForKey(dispatchKey(root, { [property]: true }), root)).toBeNull();
  });

  it("不处理已消费的事件与旧版输入法 229", () => {
    const root = document.createElement("div");
    const prevented = dispatchKey(root);
    prevented.preventDefault();
    expect(fileBrowseStepForKey(prevented, root)).toBeNull();
    expect(fileBrowseStepForKey(dispatchKey(root, { keyCode: 229 }), root)).toBeNull();
  });

  it.each([
    '<input type="range">', '<textarea></textarea>', '<select><option>一</option></select>',
    '<video></video>', '<audio></audio>', '<div contenteditable="true"><svg></svg></div>',
    '<div contenteditable="plaintext-only"><span></span></div>',
    '<div role="slider"><span></span></div>', '<div role="tablist"><button></button></div>',
    '<div role="textbox"><span></span></div>', '<div role="menu"><button></button></div>',
    '<div data-keyboard-owned><canvas></canvas></div>',
    '<div data-file-browse-keys="content"><button></button></div>',
  ])("保留内容与控件的按键：%s", (markup) => {
    const root = document.createElement("div");
    root.innerHTML = markup;
    expect(fileBrowseStepForKey(dispatchKey(root.firstElementChild!.lastElementChild ?? root.firstElementChild!), root)).toBeNull();
  });

  it("只响应自己的最上层窗口，确认框和内部菜单阻止穿透", () => {
    const dialog = document.createElement("div");
    const content = document.createElement("div");
    const menu = document.createElement("div");
    dialog.append(content, menu);
    document.body.append(dialog);
    registerOverlay({ kind: "dialog", root: dialog, onEscape: vi.fn() });
    expect(fileBrowseStepForKey(dispatchKey(content), content)).toBe(1);
    const release = registerOverlay({ kind: "menu", root: menu, onEscape: vi.fn() });
    expect(fileBrowseStepForKey(dispatchKey(menu), content)).toBeNull();
    release();
    registerOverlay({ kind: "dialog", root: document.createElement("div"), onEscape: vi.fn() });
    expect(fileBrowseStepForKey(dispatchKey(content), content)).toBeNull();
  });
});
