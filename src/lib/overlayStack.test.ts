/**
 * @vitest-environment jsdom
 */
//! 弹层栈 Escape 优先级测试。
//!
//! 验收点（用户要求）：
//! - 一次 Escape 只执行**一个**最高优先级的关闭动作；
//! - 优先级与 z 序一致：确认框 → 下拉菜单 → 子弹层 → 模态 → 临时抽屉 → 主窗口；
//! - 栈里还有任何一层时，主窗口不会被隐藏（不会被顺手藏进托盘）；
//! - 同类嵌套时，DOM 上更内层的那个优先（不看注册顺序）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import {
  hasAutoHideBlockingOverlay,
  registerOverlay,
  resetOverlayStack,
  setWindowEscapeHandler,
  topOverlay,
} from "./overlayStack";

function pressEscape() {
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
}

describe("弹层栈 Escape 优先级", () => {
  beforeEach(() => {
    resetOverlayStack();
  });

  afterEach(() => {
    resetOverlayStack();
    setWindowEscapeHandler(null);
  });

  it("栈里有层时：Escape 只关这一层，主窗口不被隐藏", () => {
    const hide = vi.fn();
    const close = vi.fn();
    setWindowEscapeHandler(hide);
    registerOverlay({ kind: "menu", onEscape: close });

    pressEscape();

    expect(close).toHaveBeenCalledTimes(1);
    expect(hide).not.toHaveBeenCalled();
  });

  it("栈空时：Escape 交给窗口级动作（隐藏到托盘）", () => {
    const hide = vi.fn();
    setWindowEscapeHandler(hide);

    pressEscape();

    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("优先级链与 z 序一致：确认框 → 菜单 → 子弹层 → 模态 → 临时抽屉", () => {
    const calls: string[] = [];
    setWindowEscapeHandler(() => calls.push("window"));
    registerOverlay({ kind: "drawer", onEscape: () => calls.push("drawer") });
    registerOverlay({ kind: "modal", onEscape: () => calls.push("modal") });
    registerOverlay({ kind: "sublayer", onEscape: () => calls.push("sublayer") });
    registerOverlay({ kind: "menu", onEscape: () => calls.push("menu") });
    registerOverlay({ kind: "dialog", onEscape: () => calls.push("dialog") });

    pressEscape();
    expect(calls).toEqual(["dialog"]);

    pressEscape();
    expect(calls).toEqual(["dialog", "menu"]);

    pressEscape();
    expect(calls).toEqual(["dialog", "menu", "sublayer"]);

    pressEscape();
    expect(calls).toEqual(["dialog", "menu", "sublayer", "modal"]);

    pressEscape();
    expect(calls).toEqual(["dialog", "menu", "sublayer", "modal", "drawer"]);

    pressEscape();
    expect(calls).toEqual(["dialog", "menu", "sublayer", "modal", "drawer", "window"]);
  });

  it("一次 Escape 只关闭一层：连续按不会连关", () => {
    const outer = vi.fn();
    const inner = vi.fn();
    registerOverlay({ kind: "drawer", onEscape: outer });
    registerOverlay({ kind: "dialog", onEscape: inner });

    pressEscape();

    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it("同类嵌套：DOM 更内层的优先（React effect 是子先于父执行的，注册顺序相反）", () => {
    const outerEl = document.createElement("div");
    const innerEl = document.createElement("div");
    outerEl.appendChild(innerEl);
    document.body.appendChild(outerEl);

    const calls: string[] = [];
    // 内层先注册、外层后注册——与 React 的 effect 执行顺序一致
    registerOverlay({ kind: "dialog", onEscape: () => calls.push("inner"), root: innerEl });
    registerOverlay({ kind: "dialog", onEscape: () => calls.push("outer"), root: outerEl });

    expect(topOverlay()?.onEscape).toBeDefined();

    pressEscape();

    expect(calls).toEqual(["inner"]);
  });

  it("对话框内的菜单是子层：种类优先级低于 dialog，Escape 仍先关菜单", () => {
    const mask = document.createElement("div");
    const host = document.createElement("div");
    mask.appendChild(host);
    document.body.appendChild(mask);

    const calls: string[] = [];
    registerOverlay({ kind: "dialog", onEscape: () => calls.push("dialog"), root: mask });
    registerOverlay({ kind: "menu", onEscape: () => calls.push("menu"), root: host });

    expect(topOverlay()?.kind).toBe("menu");
    pressEscape();
    expect(calls).toEqual(["menu"]);
  });

  it("对话框内的菜单不会穿透独立确认框：Escape 仍先关确认框", () => {
    const mask = document.createElement("div");
    const host = document.createElement("div");
    const confirmMask = document.createElement("div");
    mask.appendChild(host);
    document.body.append(mask, confirmMask);

    const calls: string[] = [];
    registerOverlay({ kind: "menu", onEscape: () => calls.push("menu"), root: host });
    registerOverlay({ kind: "dialog", onEscape: () => calls.push("dialog"), root: mask });
    registerOverlay({ kind: "dialog", onEscape: () => calls.push("confirm"), root: confirmMask });

    expect(topOverlay()?.root).toBe(confirmMask);
    pressEscape();
    expect(calls).toEqual(["confirm"]);
  });

  it("顶层对话框内的菜单仍先于下层对话框收到 Escape", () => {
    const lower = document.createElement("div");
    const upper = document.createElement("div");
    const menu = document.createElement("div");
    upper.appendChild(menu);
    document.body.append(lower, upper);

    const calls: string[] = [];
    registerOverlay({ kind: "dialog", root: lower, onEscape: () => calls.push("lower") });
    registerOverlay({ kind: "dialog", root: upper, onEscape: () => calls.push("upper") });
    registerOverlay({ kind: "menu", root: menu, onEscape: () => calls.push("menu") });

    pressEscape();
    pressEscape();
    pressEscape();
    expect(calls).toEqual(["menu", "upper", "lower"]);
  });

  it("模态里的下拉弹层在模态之上：Escape 先关弹层，不关模态", () => {
    const calls: string[] = [];
    // 任务编辑器（modal）先注册，日期选择器（menu）后展开
    registerOverlay({ kind: "modal", onEscape: () => calls.push("editor") });
    registerOverlay({ kind: "menu", onEscape: () => calls.push("date-picker") });

    pressEscape();
    expect(calls).toEqual(["date-picker"]);

    pressEscape();
    expect(calls).toEqual(["date-picker", "editor"]);
  });

  it("模态垫在抽屉之上：抽屉里打开的模态不会被抽屉抢先关闭", () => {
    const calls: string[] = [];
    registerOverlay({ kind: "drawer", onEscape: () => calls.push("drawer") });
    registerOverlay({ kind: "modal", onEscape: () => calls.push("modal") });

    pressEscape();
    expect(calls).toEqual(["modal"]);
  });

  it("同类同级（兄弟）：最后注册的那个优先", () => {
    const calls: string[] = [];
    registerOverlay({ kind: "menu", onEscape: () => calls.push("first") });
    registerOverlay({ kind: "menu", onEscape: () => calls.push("second") });

    pressEscape();

    expect(calls).toEqual(["second"]);
  });

  it("关闭后该层出栈：下一次 Escape 命中下一层", () => {
    const calls: string[] = [];
    const release = registerOverlay({ kind: "dialog", onEscape: () => calls.push("dialog") });
    registerOverlay({ kind: "drawer", onEscape: () => calls.push("drawer") });

    release();
    pressEscape();

    expect(calls).toEqual(["drawer"]);
  });
});

describe("胶囊自动收起与弹层判定", () => {
  beforeEach(() => {
    resetOverlayStack();
  });

  afterEach(() => {
    resetOverlayStack();
    setWindowEscapeHandler(null);
  });

  it("胶囊自己的 Escape 层（blocksAutoHide=false）不阻止自动收起", () => {
    registerOverlay({ kind: "drawer", onEscape: () => {}, blocksAutoHide: false });
    expect(topOverlay()).toBeDefined(); // Esc 仍然归它
    expect(hasAutoHideBlockingOverlay()).toBe(false); // 但不阻止自动收起
  });

  it("菜单 / 对话框 / 模态阻止自动收起（默认行为不变）", () => {
    registerOverlay({ kind: "drawer", onEscape: () => {}, blocksAutoHide: false });
    for (const kind of ["menu", "dialog", "modal", "sublayer"] as const) {
      registerOverlay({ kind, onEscape: () => {} });
      expect(hasAutoHideBlockingOverlay()).toBe(true);
    }
  });

  it("胶囊层与其他层同时在场：仍按其他层阻止自动收起", () => {
    registerOverlay({ kind: "drawer", onEscape: () => {}, blocksAutoHide: false });
    const release = registerOverlay({ kind: "dialog", onEscape: () => {} });
    expect(hasAutoHideBlockingOverlay()).toBe(true);
    release();
    expect(hasAutoHideBlockingOverlay()).toBe(false);
  });
});

describe("全局 Escape 与 IME 组合边界", () => {
  let host: HTMLDivElement;
  let input: HTMLInputElement;

  beforeEach(() => {
    resetOverlayStack();
    host = document.createElement("div");
    input = document.createElement("input");
    host.appendChild(input);
    document.body.appendChild(host);
    input.focus();
  });

  afterEach(() => {
    resetOverlayStack();
    setWindowEscapeHandler(null);
    document.body.replaceChildren();
  });

  //! 全局监听在 window capture 阶段，早于输入框冒泡；这组用例固定「捕获 → 冒泡」的真实顺序，
  //! 防止后续改动把 IME 守卫挪到冒泡、或让全局分发抢先消费 Escape。

  it("无弹层：组合中 Escape 不隐藏主窗，组合结束后独立 Escape 才隐藏", () => {
    const hide = vi.fn();
    const inputKeydown = vi.fn();
    setWindowEscapeHandler(hide);
    input.addEventListener("keydown", inputKeydown);

    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(hide).not.toHaveBeenCalled();
    // 全局守卫直接返回，不消费事件，输入框自己的 keydown 仍能收到
    expect(inputKeydown).toHaveBeenCalledTimes(1);

    // Safari 顺序：compositionend 先到，keydown 只剩 keyCode 229
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    expect(hide).not.toHaveBeenCalled();
    expect(inputKeydown).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(input, { key: "Escape" });
    expect(hide).toHaveBeenCalledTimes(1);
    expect(inputKeydown).toHaveBeenCalledTimes(3);
  });

  it("全局搜索弹层：组合中 Escape 不关弹层、不隐藏窗口；独立 Escape 才逐层关闭", () => {
    const hide = vi.fn();
    const close = vi.fn();
    setWindowEscapeHandler(hide);
    let release!: () => void;
    release = registerOverlay({
      kind: "dialog",
      root: host,
      onEscape: () => {
        close();
        release();
      },
    });

    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    expect(close).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
    expect(hide).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("日期选择器（菜单）在模态内：组合中 Escape 两层都不关，独立 Escape 只关菜单", () => {
    const hide = vi.fn();
    const closePicker = vi.fn();
    const closeModal = vi.fn();
    setWindowEscapeHandler(hide);
    const modalRoot = document.createElement("div");
    const pickerRoot = document.createElement("div");
    pickerRoot.appendChild(input);
    modalRoot.appendChild(pickerRoot);
    document.body.appendChild(modalRoot);

    let releasePicker!: () => void;
    releasePicker = registerOverlay({
      kind: "menu",
      root: pickerRoot,
      onEscape: () => {
        closePicker();
        releasePicker();
      },
    });
    let releaseModal!: () => void;
    releaseModal = registerOverlay({
      kind: "modal",
      root: modalRoot,
      onEscape: () => {
        closeModal();
        releaseModal();
      },
    });

    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(closePicker).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(closePicker).toHaveBeenCalledTimes(1);
    expect(closeModal).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(closeModal).toHaveBeenCalledTimes(1);
    expect(hide).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("正常 Escape 由全局捕获消费：输入框冒泡不再收到（一次只关一层）", () => {
    const close = vi.fn();
    const seen = vi.fn();
    registerOverlay({ kind: "menu", root: host, onEscape: close });
    input.addEventListener("keydown", seen);

    fireEvent.keyDown(input, { key: "Escape" });

    expect(close).toHaveBeenCalledTimes(1);
    expect(seen).not.toHaveBeenCalled();
  });
});
