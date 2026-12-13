//! 预览键盘归属判定的唯一实现（2026-12-05）。
//!
//! 文件级导航（`QuickPreviewDialog` 的 ← →）与内容级导航（PDF 的 PageUp/PageDown）
//! 必须遵守同一套「谁拥有按键」规则，否则一个控件在弹窗里被抢键、在 PDF 里不抢。
//! 这里只做判定，不注册任何全局键盘管理器。

import { topOverlay } from "../../../lib/overlayStack";

/**
 * 事件目标是否属于自带键盘语义的控件：输入/媒体/下拉/列表/滑块等。
 * 命中时预览不得消费方向键或翻页键。
 */
export function ownsContentKey(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.isContentEditable) return true;
  // SVG 等后代没有 isContentEditable，仍需保留所在编辑器的按键。
  if (el.closest("[contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']")) return true;
  return Boolean(
    el.closest(
      "video, audio, [role='slider'], [role='combobox'], [role='listbox'], [role='option'], " +
        "[role='menu'], [role='menuitem'], [role='textbox'], [role='spinbutton'], [role='tablist'], " +
        "[data-keyboard-owned]",
    ),
  );
}

/**
 * 预览内容是否为最上层活动区域：顶层是预览自己的 Dialog（或其内部弹层）时才响应；
 * 确认框/其他模态盖在上面时不穿透。右侧面板形态没有登记弹层，正常响应。
 */
export function previewOwnsOverlay(anchor: HTMLElement | null): boolean {
  const top = topOverlay();
  if (!top) return true;
  return Boolean(anchor && top.root && top.root.contains(anchor));
}
