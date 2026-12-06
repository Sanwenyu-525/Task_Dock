//! 预览和编辑共用的文件级方向键判定；不注册监听器，也不改变内容编辑状态。

import { topOverlay } from "../../lib/overlayStack";

export type FileBrowseStep = -1 | 1;

/** 输入、媒体或自带方向键的复合控件拥有其后代事件。 */
export function ownsContentKey(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.closest !== "function") return false;
  if (element.isContentEditable) return true;
  return Boolean(element.closest(
    "input, textarea, select, video, audio, " +
      "[contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only'], " +
      "[role='slider'], [role='combobox'], [role='listbox'], [role='option'], " +
      "[role='menu'], [role='menuitem'], [role='textbox'], [role='spinbutton'], [role='tablist'], " +
      "[data-keyboard-owned], [data-file-browse-keys='content']",
  ));
}

/** root 应为内容锚点；确认框或内部菜单盖在上面时不能穿透切文件。 */
export function fileBrowseOwnsOverlay(root: HTMLElement | null): boolean {
  const top = topOverlay();
  return !top || Boolean(root && top.root?.contains(root));
}

/** 仅给出可尝试的方向；调用方通过端点/异步保护后才 preventDefault 并切换。 */
export function fileBrowseStepForKey(event: KeyboardEvent, root: HTMLElement | null): FileBrowseStep | null {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : null;
  if (direction === null || ownsContentKey(event.target) || !fileBrowseOwnsOverlay(root)) return null;
  return direction;
}
