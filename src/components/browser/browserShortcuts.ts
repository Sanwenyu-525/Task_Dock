//! 浏览器保留快捷键：宿主页面 `keydown` → 语义动作的纯映射。
//!
//! 焦点在原生子 WebView 时由 WebView2 `AcceleratorKeyPressed` 拦截并由 Rust `shortcuts.rs`
//! 走同一套动作（经 `browser://shortcut-requested` 转发）；两条路径最终都交给
//! `browserStore.handleShortcut` 分发。

import type { BrowserShortcutAction } from "../../lib/browser";

export interface ShortcutRequest {
  action: BrowserShortcutAction;
  /** 仅 `select-tab` 携带：0 起始标签序号（Ctrl+1 → 0 … Ctrl+9 → 8）。 */
  index?: number;
}

export const SHORTCUT_ZOOM_STEP = 0.1;

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** 事件目标是否是可编辑控件（输入框、文本域、下拉、contenteditable）。 */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el || typeof el.closest !== "function") return false;
  if (el.closest("textarea, select")) return true;
  if (el.closest("[contenteditable]:not([contenteditable='false'])")) return true;
  const input = el.closest("input");
  if (!input) return false;
  const type = (input.getAttribute("type") ?? "text").toLowerCase();
  return !NON_TEXT_INPUT_TYPES.has(type);
}

function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}

/**
 * 宿主页面 `keydown` → 浏览器动作；未命中返回 `null`（不拦截）。
 *
 * 规则与 Rust `shortcuts::map_shortcut` 对齐：Ctrl 类（T/W/L/R/F/G、Shift+T、Tab、1–9、=/-/0、Shift+I、Shift+G）、
 * Alt 类（←/→/D）、单键（F3、F5、F12、Esc；Shift+F3 上一个）。输入法组合中不处理；多余修饰键不命中。
 * 可编辑控件内只放行 Ctrl+T/W/L/R、Ctrl+Shift+T、查找家族（Ctrl+F/G/F3）、Ctrl+数字切换与缩放，其余键留给输入框本身。
 */
export function domEventToShortcut(event: KeyboardEvent): ShortcutRequest | null {
  if (event.isComposing || event.metaKey) return null;
  const ctrl = event.ctrlKey;
  const shift = event.shiftKey;
  const alt = event.altKey;
  const key = normalizeKey(event.key);
  const editable = isEditableTarget(event.target);

  if (ctrl && !alt) {
    if (key === "Tab") {
      if (editable) return null;
      return { action: shift ? "prev-tab" : "next-tab" };
    }
    if (key === "t" && shift) return { action: "reopen-tab" };
    if (key === "t" && !shift) return { action: "new-tab" };
    if (key === "w" && !shift) return { action: "close-tab" };
    if (key === "l" && !shift) return { action: "focus-address" };
    if (key === "r" && !shift) return { action: "reload" };
    if (key === "f" && !shift) return { action: "find" };
    if (key === "g") return { action: shift ? "find-prev" : "find-next" };
    if (key === "i" && shift) {
      if (editable) return null;
      return { action: "open-devtools" };
    }
    if (!shift && /^[1-8]$/.test(key)) return { action: "select-tab", index: Number(key) - 1 };
    if (key === "9" && !shift) return { action: "select-tab", index: 8 };
    if (key === "=" || key === "+") return { action: "zoom-in" };
    if (key === "-" && !shift) return { action: "zoom-out" };
    if (key === "0" && !shift) return { action: "zoom-reset" };
    return null;
  }

  if (alt && !ctrl && !shift) {
    if (editable) return null;
    if (key === "ArrowLeft") return { action: "back" };
    if (key === "ArrowRight") return { action: "forward" };
    if (key === "d") return { action: "focus-address" };
    return null;
  }

  if (!ctrl && !alt && key === "F3") {
    return { action: shift ? "find-prev" : "find-next" };
  }

  if (!ctrl && !shift && !alt) {
    if (editable) return null;
    if (key === "F5") return { action: "reload" };
    if (key === "F12") return { action: "open-devtools" };
    if (key === "Escape") return { action: "stop" };
  }
  return null;
}

/** 按缩放动作计算目标缩放因子（最终由 store 的 `normalizeZoom` 限幅并取两位小数）。 */
export function zoomFactorForShortcut(
  current: number,
  action: "zoom-in" | "zoom-out" | "zoom-reset",
): number {
  if (action === "zoom-reset") return 1;
  const base = Number.isFinite(current) ? current : 1;
  return action === "zoom-in" ? base + SHORTCUT_ZOOM_STEP : base - SHORTCUT_ZOOM_STEP;
}

/** 按标签栏顺序循环移动 `delta`（+1 下一个 / -1 上一个）；空列表返回 -1。 */
export function tabCycleIndex(currentIndex: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  return (currentIndex + delta + total) % total;
}