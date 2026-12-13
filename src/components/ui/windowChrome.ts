import type { MouseEvent } from "react";

/** 模态期间鼠标可操作窗口，Tab 与输入焦点仍留在当前弹窗。 */
export function preserveModalFocus(event: MouseEvent<HTMLElement>) {
  if (event.button === 0 && getComputedStyle(event.currentTarget).getPropertyValue("--z-window-chrome")) {
    event.preventDefault();
  }
}
